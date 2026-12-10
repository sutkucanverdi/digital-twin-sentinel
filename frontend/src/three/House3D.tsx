import { CameraControls, Html } from "@react-three/drei";
import { Canvas, useFrame, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { ICONS, isActive, summary, ZONE_COLOR } from "../devices";
import { humidityColor, powerColor, residualColor, temperatureColor } from "../format";
import type { DeviceSpec, House, RoomLive, RoomSpec, Selection, Snapshot, WorkMode, ZoneFilter, ZoneId } from "../types";
import { Flows } from "./Flows";
import { PERF_ENABLED, PerfProbe } from "./PerfProbe";
import { Car, FurnitureFloor, Person } from "./Furniture";
import { FLOOR_HEIGHT, WALL_HEIGHT, WALL_T, wallsForFloor, type WallSeg } from "./geometry";
import { deviceFloor, devicePosition } from "./placement";

export type FloorView = "ground" | "upper" | "exploded";
export type Overlay = "model" | "temperature" | "humidity" | "power" | "residual";
export interface Layers { devices: boolean; flows: boolean; labels: boolean }

type V3 = [number, number, number];
/** Animated offset of each floor (shared with the flow renderer). */
export type FloorOffsets = { current: V3[] };

const HIDDEN_Y = 18;
// "Both floors": the upper floor floats beside the ground floor, like an exploded axonometric.
const FLOOR_TARGETS: Record<FloorView, V3[]> = {
  ground: [[0, 0, 0], [0, HIDDEN_Y, 0]],
  upper: [[0, 0, 0], [0, FLOOR_HEIGHT, 0]],
  exploded: [[0, 0, 0], [0, FLOOR_HEIGHT + 1.5, -14]],
};

const MATERIAL: Record<string, string> = {
  garage: "#a3a8ad", study: "#c39a6b", bedroom2: "#c39a6b", bedroom3: "#c39a6b", master: "#b98d5f",
  living: "#efe9dd", kitchen: "#efe9dd", hall: "#efe9dd", landing: "#efe9dd",
  bathroom: "#d3dde2", ensuite: "#d3dde2", wc: "#d3dde2", gym: "#59616c",
};

const PEOPLE_COLORS = ["#2563eb", "#db2777", "#16a34a", "#f59e0b"];

/** Device kinds that stay visible as pins in Smart Home mode even while idle. */
const KEY_PIN_KINDS = new Set([
  "lock", "garage_door", "camera", "coffee_maker", "ev_charger",
  "smoke", "leak", "router", "hub",
]);

// Reusable colours for zero-allocation mode-tone lerping.
const BG_DAY_HOME = new THREE.Color("#1a2436");
const BG_NIGHT_HOME = new THREE.Color("#0b1120");
const BG_DAY_LAB = new THREE.Color("#111927");
const BG_NIGHT_LAB = new THREE.Color("#070c17");
const BG_NETWORK = new THREE.Color("#060c18");
const SUN_DAY = new THREE.Color("#fff4e0");
const SUN_NIGHT = new THREE.Color("#9db4ff");
const SUN_NET = new THREE.Color("#93c5fd");
const AMBIENT_HOME = new THREE.Color("#ffffff");
const AMBIENT_NET = new THREE.Color("#94b8e8");
const HEMI_SKY_HOME = new THREE.Color("#dbeafe");
const HEMI_SKY_NET = new THREE.Color("#60a5fa");
const HEMI_GND_HOME = new THREE.Color("#3f3a33");
const HEMI_GND_NET = new THREE.Color("#0f172a");
const WALL_BP_EMISSIVE = new THREE.Color("#1e3a5f");
const BP_FLOOR_BASE = new THREE.Color("#121c2e");

const _tmpColor = new THREE.Color();
const _tmpBp = new THREE.Color();
const _tmpLab = new THREE.Color();

interface BaseTone {
  color: THREE.Color;
  emissive: THREE.Color;
  emissiveIntensity: number;
  opacity: number;
  transparent: boolean;
  depthWrite: boolean;
}

/** Smoothly desaturates and dims architectural meshes according to mode weights. */
function applyToneToGroup(root: THREE.Object3D | null, net: number, lab: number) {
  if (!root) return;
  root.traverse((obj) => {
    if (obj.userData?.toneSkip) return;
    if (!(obj instanceof THREE.Mesh)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    const isWall = obj.userData?.toneKind === "wall";

    for (const mat of mats) {
      if (!(mat instanceof THREE.MeshStandardMaterial)) continue;
      if (mat.userData?.toneSkip) continue;

      let base = mat.userData.baseTone as BaseTone | undefined;
      if (!base) {
        base = {
          color: mat.color.clone(),
          emissive: mat.emissive.clone(),
          emissiveIntensity: mat.emissiveIntensity,
          opacity: mat.opacity,
          transparent: mat.transparent,
          depthWrite: mat.depthWrite,
        };
        mat.userData.baseTone = base;
      }

      // Compute desaturated cool blueprint shade from luminance.
      const lum = base.color.r * 0.299 + base.color.g * 0.587 + base.color.b * 0.114;
      _tmpBp.setRGB(lum * 0.34 + 0.04, lum * 0.44 + 0.07, lum * 0.58 + 0.12);
      _tmpLab.copy(base.color).multiplyScalar(0.84);

      _tmpColor.copy(base.color).lerp(_tmpLab, lab).lerp(_tmpBp, net);
      mat.color.copy(_tmpColor);

      if (isWall) {
        mat.emissive.copy(base.emissive).lerp(WALL_BP_EMISSIVE, net);
        mat.emissiveIntensity = THREE.MathUtils.lerp(base.emissiveIntensity, 0.24, net);
        const wantTransparent = base.transparent || net > 0.01;
        if (mat.transparent !== wantTransparent) {
          mat.transparent = wantTransparent;
          mat.needsUpdate = true;
        }
        mat.opacity = THREE.MathUtils.lerp(base.opacity, 0.36, net);
        mat.depthWrite = base.transparent ? base.depthWrite : net < 0.05;
      } else if (base.transparent) {
        mat.opacity = THREE.MathUtils.lerp(base.opacity, base.opacity * 0.72, net);
      } else {
        const wantTransparent = net > 0.02;
        if (mat.transparent !== wantTransparent) {
          mat.transparent = wantTransparent;
          mat.needsUpdate = true;
        }
        mat.opacity = THREE.MathUtils.lerp(1, 0.76, net);
        mat.depthWrite = true;
      }
    }
  });
}

/** "hsl(215 65% 42%)" (CSS4) → a THREE colour. */
function cssColor(s: string): THREE.Color {
  const m = s.match(/hsl\(([\d.]+)\s+([\d.]+)%\s+([\d.]+)%\)/);
  return m ? new THREE.Color().setHSL(+m[1] / 360, +m[2] / 100, +m[3] / 100) : new THREE.Color(s);
}

function overlayColor(o: Overlay, rid: string, live?: RoomLive): THREE.Color {
  if (o === "model" || !live) return new THREE.Color(MATERIAL[rid] ?? "#ddd");
  if (o === "temperature") return cssColor(temperatureColor(live.temperature));
  if (o === "humidity") return cssColor(humidityColor(live.humidity));
  if (o === "power") return cssColor(powerColor(live.power_w));
  return cssColor(residualColor(live.q_dist_w));
}

interface Props {
  house: House;
  snapshot: Snapshot | null;
  selected: Selection | null;
  onSelect: (s: Selection | null) => void;
  view: FloorView;
  overlay: Overlay;
  layers: Layers;
  focusKey: number;
  zoneFilter?: ZoneFilter;
  mode?: WorkMode;
  allPins?: boolean;
}

export function House3D(props: Props) {
  return (
    <Canvas shadows camera={{ position: [25, 21, 27], fov: 38, near: 0.5, far: 300 }} dpr={[1, 2]}
      onPointerMissed={() => props.onSelect(null)}>
      <Scene {...props} />
      {PERF_ENABLED && <PerfProbe />}
    </Canvas>
  );
}

function Scene({
  house,
  snapshot,
  selected,
  onSelect,
  view,
  overlay,
  layers,
  focusKey,
  zoneFilter = "all",
  mode = "home",
  allPins = false,
}: Props) {
  const offsets = useRef<V3[]>(FLOOR_TARGETS[view].map((v) => [...v] as V3));
  const groups = [useRef<THREE.Group>(null), useRef<THREE.Group>(null)];
  const archRefs = [useRef<THREE.Group>(null), useRef<THREE.Group>(null)];
  const plinthRef = useRef<THREE.Group>(null);
  const controls = useRef<CameraControls>(null);
  const [upperVisible, setUpperVisible] = useState(view !== "ground");

  const bgRef = useRef<THREE.Color>(null);
  const fogRef = useRef<THREE.Fog>(null);
  const ambientRef = useRef<THREE.AmbientLight>(null);
  const sun = useRef<THREE.DirectionalLight>(null);
  const hemi = useRef<THREE.HemisphereLight>(null);

  // Smoothly interpolated mode weights (~0.6 s transition).
  const toneRef = useRef({ net: mode === "network" ? 1 : 0, lab: mode === "lab" ? 1 : 0 });
  const lastToneApplied = useRef({ net: -1, lab: -1 });
  const bgTarget = useMemo(() => new THREE.Color(), []);
  const sunTarget = useMemo(() => new THREE.Color(), []);

  const ts = snapshot?.ts ?? null;
  const irradiance = snapshot?.outdoor.irradiance ?? 0;

  // Smoothly move the floors, sun, and mode tone.
  useFrame((_, dt) => {
    const target = FLOOR_TARGETS[view];
    const k = 1 - Math.exp(-dt * 4);
    target.forEach((t, i) => {
      const o = offsets.current[i];
      for (let a = 0; a < 3; a++) o[a] += (t[a] - o[a]) * k;
      groups[i].current?.position.set(o[0], o[1], o[2]);
    });
    const vis = offsets.current[1][1] < HIDDEN_Y - 1;
    if (vis !== upperVisible) setUpperVisible(vis);

    // Smoothly lerp scene tone weights over ~0.6 s.
    const tk = 1 - Math.exp(-dt * 5.5);
    const tNet = mode === "network" ? 1 : 0;
    const tLab = mode === "lab" ? 1 : 0;
    toneRef.current.net += (tNet - toneRef.current.net) * tk;
    toneRef.current.lab += (tLab - toneRef.current.lab) * tk;
    if (Math.abs(toneRef.current.net - tNet) < 0.001) toneRef.current.net = tNet;
    if (Math.abs(toneRef.current.lab - tLab) < 0.001) toneRef.current.lab = tLab;

    const { net, lab } = toneRef.current;

    // Background & fog lerp.
    const isDay = irradiance > 50;
    bgTarget
      .copy(isDay ? BG_DAY_HOME : BG_NIGHT_HOME)
      .lerp(isDay ? BG_DAY_LAB : BG_NIGHT_LAB, lab)
      .lerp(BG_NETWORK, net);
    if (bgRef.current) bgRef.current.lerp(bgTarget, tk);
    if (fogRef.current) fogRef.current.color.lerp(bgTarget, tk);

    // Ambient & hemisphere lighting.
    if (ambientRef.current) {
      const ambTarget = THREE.MathUtils.lerp(THREE.MathUtils.lerp(0.35, 0.27, lab), 0.24, net);
      ambientRef.current.intensity = THREE.MathUtils.lerp(ambientRef.current.intensity, ambTarget, tk);
      ambientRef.current.color.copy(AMBIENT_HOME).lerp(AMBIENT_NET, net);
    }

    const day = Math.min(1, irradiance / 300);
    if (hemi.current) {
      const hemiBase = 0.45 + day * 0.6;
      const hemiTarget = THREE.MathUtils.lerp(THREE.MathUtils.lerp(hemiBase, hemiBase * 0.76, lab), 0.44, net);
      hemi.current.intensity = THREE.MathUtils.lerp(hemi.current.intensity, hemiTarget, tk);
      hemi.current.color.copy(HEMI_SKY_HOME).lerp(HEMI_SKY_NET, net);
      hemi.current.groundColor.copy(HEMI_GND_HOME).lerp(HEMI_GND_NET, net);
    }

    // The sun follows the simulated clock, dimmed in lab/network modes.
    if (sun.current) {
      if (ts != null) {
        const hour = ((ts / 3600) % 24 + 24) % 24;
        const a = ((hour - 6) / 12) * Math.PI; // 0 at 06:00, π at 18:00
        const up = Math.max(Math.sin(a), 0.05);
        sun.current.position.set(9 + Math.cos(a) * 25, 4 + up * 26, 5 + 18);
        sun.current.target.updateMatrixWorld();
      }
      const sunBase = ts != null ? 0.35 + day * 2.4 : 1.5;
      const sunIntTarget = THREE.MathUtils.lerp(THREE.MathUtils.lerp(sunBase, sunBase * 0.72, lab), 0.55, net);
      sun.current.intensity = THREE.MathUtils.lerp(sun.current.intensity, sunIntTarget, tk);
      sunTarget.copy(day > 0.1 || ts == null ? SUN_DAY : SUN_NIGHT).lerp(SUN_NET, net);
      sun.current.color.lerp(sunTarget, tk);
    }

    // Apply architectural material tone only when mode weights change.
    if (
      Math.abs(net - lastToneApplied.current.net) > 0.001 ||
      Math.abs(lab - lastToneApplied.current.lab) > 0.001
    ) {
      lastToneApplied.current.net = net;
      lastToneApplied.current.lab = lab;
      applyToneToGroup(plinthRef.current, net, lab);
      applyToneToGroup(archRefs[0].current, net, lab);
      applyToneToGroup(archRefs[1].current, net, lab);
    }
  });

  // Fly the camera to whatever was selected (or back to the overview).
  useEffect(() => {
    const c = controls.current;
    if (!c) return;
    const off = (f: number) => FLOOR_TARGETS[view][f];
    let target: V3 | null = null;
    if (selected?.type === "room") {
      const r = house.rooms.find((x) => x.id === selected.id);
      if (r) { const o = off(r.floor); target = [r.x + r.w / 2 + o[0], o[1] + 0.8, r.y + r.h / 2 + o[2]]; }
    } else if (selected?.type === "device") {
      const d = house.devices.find((x) => x.id === selected.id);
      if (d) {
        const p = devicePosition(d, house), o = off(deviceFloor(d, house));
        target = [p[0] + o[0], p[1] + o[1], p[2] + o[2]];
      }
    }
    if (target && target[1] < HIDDEN_Y - 2) {
      void c.setLookAt(target[0] + 7, target[1] + 9, target[2] + 10, ...target, true);
    } else if (view === "exploded") {
      void c.setLookAt(30, 30, 30, 8, 1.5, -2, true);
    } else {
      void c.setLookAt(25, 21, 27, 9, 0.8, 5.5, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusKey]);

  // When zoneFilter changes to "blocked" in network mode, frame the router/firewall.
  const prevFocusMeta = useRef<{ zoneFilter: ZoneFilter; mode: WorkMode }>({ zoneFilter, mode });
  useEffect(() => {
    const prev = prevFocusMeta.current;
    prevFocusMeta.current = { zoneFilter, mode };
    if (mode !== "network" || zoneFilter !== "blocked") return;
    if (prev.zoneFilter === "blocked" && prev.mode === "network") return;
    const c = controls.current;
    const router = house.devices.find((d) => d.id === "router");
    if (!c || !router) return;
    const p = devicePosition(router, house);
    const o = FLOOR_TARGETS[view][deviceFloor(router, house)];
    const tx = p[0] + o[0];
    const ty = p[1] + o[1];
    const tz = p[2] + o[2];
    void c.setLookAt(tx + 9, ty + 8.5, tz + 10.5, tx + 1.2, ty, tz, true);
  }, [zoneFilter, mode, house, view]);

  const devicesOn = snapshot?.devices ?? {};
  // pins and labels of the ground floor would show through the upper floor
  const showFloor = (f: number) => (f === 0 ? view !== "upper" : upperVisible);
  const blink = Math.floor((ts ?? 0) / 60) % 2 === 0;
  const effectiveZoneFilter: ZoneFilter = mode === "network" ? zoneFilter : "all";

  // Devices with active alerts or security threats.
  const alertDevices = useMemo(() => {
    const set = new Set<string>();
    for (const a of snapshot?.alerts ?? []) {
      if (a.resolved_at == null && a.device) set.add(a.device);
    }
    for (const t of snapshot?.security?.active ?? []) {
      if (t.resolved_at == null && t.device) set.add(t.device);
    }
    return set;
  }, [snapshot?.alerts, snapshot?.security?.active]);

  // Devices involved in active cyber attacks (shown in lab mode).
  const attackDevices = useMemo(() => {
    const set = new Set<string>();
    for (const kind of snapshot?.faults?.network ?? []) {
      const dev = house.attacks[kind]?.device;
      if (dev) set.add(dev);
    }
    return set;
  }, [snapshot?.faults?.network, house.attacks]);

  // Devices involved in currently denied flows (highlighted under "Blocked only").
  const deniedDevices = useMemo(() => {
    const set = new Set<string>();
    for (const f of snapshot?.network?.flows ?? []) {
      if (f.action === "deny") {
        set.add(f.src);
        set.add(f.dst);
      }
    }
    return set;
  }, [snapshot?.network?.flows]);

  // Dominant VLAN zone per room for subtle floor tinting in network mode.
  const roomZones = useMemo(() => {
    const map: Record<string, ZoneId> = {};
    for (const r of house.rooms) {
      const devs = house.devices.filter((d) => d.room === r.id && d.kind !== "light");
      if (!devs.length) continue;
      if (effectiveZoneFilter !== "all" && effectiveZoneFilter !== "blocked") {
        if (devs.some((d) => d.zone === effectiveZoneFilter)) {
          map[r.id] = effectiveZoneFilter;
          continue;
        }
      }
      const counts = new Map<ZoneId, number>();
      for (const d of devs) {
        const w = d.zone === "infra" ? 0.5 : 1;
        counts.set(d.zone, (counts.get(d.zone) ?? 0) + w);
      }
      let best: ZoneId | undefined;
      let bestN = -1;
      for (const [z, n] of counts) {
        if (n > bestN) { best = z; bestN = n; }
      }
      if (best) map[r.id] = best;
    }
    return map;
  }, [house, effectiveZoneFilter]);

  const shouldShowPin = (d: DeviceSpec) => {
    if (d.kind === "light") return false;
    if (d.kind === "phone" && devicesOn[d.id]?.home === false) return false;
    if (mode === "network" || allPins) return true;
    const isSel = selected?.type === "device" && selected.id === d.id;
    if (isSel || alertDevices.has(d.id) || isActive(d, devicesOn[d.id]) || KEY_PIN_KINDS.has(d.kind)) {
      return true;
    }
    if (mode === "lab" && attackDevices.has(d.id)) return true;
    return false;
  };

  return (
    <>
      <color ref={bgRef} attach="background" args={[irradiance > 50 ? "#1a2436" : "#0b1120"]} />
      <fog ref={fogRef} attach="fog" args={[irradiance > 50 ? "#1a2436" : "#0b1120", 60, 140]} />
      <ambientLight ref={ambientRef} intensity={0.35} />
      <hemisphereLight ref={hemi} args={["#dbeafe", "#3f3a33", 0.6]} />
      <directionalLight ref={sun} position={[0, 30, 20]} intensity={1.5} castShadow
        shadow-mapSize={[2048, 2048]} shadow-bias={-0.0004}
        shadow-camera-left={-18} shadow-camera-right={18} shadow-camera-top={18} shadow-camera-bottom={-18}
        shadow-camera-near={1} shadow-camera-far={90} target-position={[9, 0, 5]} />
      <CameraControls ref={controls} makeDefault minDistance={5} maxDistance={70} maxPolarAngle={Math.PI * 0.46}
        smoothTime={0.6} />

      <group ref={plinthRef}>
        <Plinth />
      </group>

      {[0, 1].map((floor) => (
        <group key={floor} ref={groups[floor]} visible={floor === 0 || upperVisible}>
          <group ref={archRefs[floor]}>
            <FloorModel
              floor={floor}
              house={house}
              snapshot={snapshot}
              overlay={overlay}
              selected={selected}
              onSelect={onSelect}
              blink={blink}
              labels={layers.labels && showFloor(floor)}
              dimmed={floor === 0 && view === "upper"}
              mode={mode}
              toneRef={toneRef}
              roomZones={roomZones}
              zoneFilter={effectiveZoneFilter}
            />
          </group>
          {layers.devices && showFloor(floor) && house.devices
            .filter((d) => deviceFloor(d, house) === floor && shouldShowPin(d))
            .map((d) => {
              const isSel = selected?.type === "device" && selected.id === d.id;
              const blockedHit = mode === "network" && effectiveZoneFilter === "blocked" && deniedDevices.has(d.id);
              const pinDimmed = mode === "network" && !isSel && (
                effectiveZoneFilter === "blocked"
                  ? !blockedHit && d.id !== "router"
                  : effectiveZoneFilter !== "all" && d.zone !== effectiveZoneFilter
              );
              return (
                <DevicePin
                  key={d.id}
                  spec={d}
                  house={house}
                  snapshot={snapshot}
                  selected={isSel}
                  dimmed={pinDimmed}
                  blockedHighlight={blockedHit}
                  onSelect={onSelect}
                />
              );
            })}
        </group>
      ))}

      {layers.flows && snapshot && (
        <Flows
          house={house}
          flows={snapshot.network.flows}
          offsets={offsets}
          upperVisible={upperVisible}
          threats={new Set((snapshot.security?.active ?? []).map((a) => a.device ?? ""))}
          zoneFilter={effectiveZoneFilter}
          selected={selected}
        />
      )}
    </>
  );
}

function Plinth() {
  return (
    <>
      <mesh position={[9, -0.27, 6.5]} receiveShadow>
        <boxGeometry args={[25, 0.3, 26]} />
        <meshStandardMaterial color="#cfcac0" roughness={0.9} />
      </mesh>
      <mesh position={[9, -0.5, 6.5]}>
        <boxGeometry args={[25.6, 0.3, 26.6]} />
        <meshStandardMaterial color="#6b4a2f" roughness={0.8} />
      </mesh>
    </>
  );
}

function FloorModel({
  floor,
  house,
  snapshot,
  overlay,
  selected,
  onSelect,
  blink,
  labels,
  dimmed,
  mode,
  toneRef,
  roomZones,
  zoneFilter,
}: {
  floor: number;
  house: House;
  snapshot: Snapshot | null;
  overlay: Overlay;
  selected: Selection | null;
  onSelect: (s: Selection | null) => void;
  blink: boolean;
  labels: boolean;
  dimmed: boolean;
  mode: WorkMode;
  toneRef: { current: { net: number; lab: number } };
  roomZones: Record<string, ZoneId>;
  zoneFilter: ZoneFilter;
}) {
  const rooms = house.rooms.filter((r) => r.floor === floor);
  const extras = house.extras.filter((e) => e.floor === floor);
  const walls = useMemo(() => wallsForFloor(rooms, extras), [house]); // eslint-disable-line react-hooks/exhaustive-deps
  const devices = snapshot?.devices ?? {};
  const doorOpen = Boolean(devices.garage_door?.open);
  const carHome = devices.ev_charger ? Boolean(devices.ev_charger.car_home) : true;
  const locked = devices.lock ? Boolean(devices.lock.locked) : true;

  return (
    <group>
      {rooms.map((r) => (
        <RoomFloor
          key={r.id}
          room={r}
          live={snapshot?.rooms[r.id]}
          overlay={overlay}
          floor={floor}
          selected={selected?.type === "room" && selected.id === r.id}
          onSelect={onSelect}
          dimmed={dimmed}
          mode={mode}
          zone={roomZones[r.id]}
          zoneMatch={zoneFilter !== "all" && zoneFilter !== "blocked" && roomZones[r.id] === zoneFilter}
        />
      ))}
      {walls.map((w, i) => <Wall key={i} w={w} />)}
      {floor === 1 && <Railings />}
      <FurnitureFloor floor={floor} blink={blink} />
      {rooms.map((r) => (
        <RoomLife
          key={r.id}
          room={r}
          live={snapshot?.rooms[r.id]}
          lightOn={Boolean(devices[`lights_${r.id}`]?.on)}
          walls={walls}
          toneRef={toneRef}
        />
      ))}
      {floor === 0 && (
        <>
          <GarageDoor open={doorOpen} />
          <FrontDoor locked={locked} />
          <MovingCar home={carHome} />
        </>
      )}
      {labels && rooms.map((r) => (
        <RoomTag key={r.id} room={r} live={snapshot?.rooms[r.id]} onSelect={onSelect}
          selected={selected?.type === "room" && selected.id === r.id} />
      ))}
    </group>
  );
}

function RoomFloor({
  room,
  live,
  overlay,
  floor,
  selected,
  onSelect,
  dimmed,
  mode,
  zone,
  zoneMatch,
}: {
  room: RoomSpec;
  live?: RoomLive;
  overlay: Overlay;
  floor: number;
  selected: boolean;
  onSelect: (s: Selection | null) => void;
  dimmed: boolean;
  mode: WorkMode;
  zone?: ZoneId;
  zoneMatch: boolean;
}) {
  const mat = useRef<THREE.MeshStandardMaterial>(null);
  const [hover, setHover] = useState(false);

  const targetColor = useMemo(() => {
    if (mode === "network") {
      const c = BP_FLOOR_BASE.clone();
      if (zone) c.lerp(new THREE.Color(ZONE_COLOR[zone]), zoneMatch ? 0.28 : 0.13);
      return c;
    }
    const base = overlayColor(overlay, room.id, live);
    if (mode === "lab") base.multiplyScalar(0.84);
    return base;
  }, [mode, overlay, room.id, live, zone, zoneMatch]);

  const status = live?.status ?? "ok";
  const thick = floor === 0 ? 0.1 : 0.22;
  useFrame(({ clock }, dt) => {
    if (!mat.current) return;
    const k = 1 - Math.exp(-dt * 5.5);
    mat.current.color.lerp(targetColor, k);
    const pulse = status === "ok" ? 0 : 0.35 + 0.35 * Math.sin(clock.elapsedTime * 4);
    mat.current.emissive.set(status === "alert" ? "#ef4444" : status === "warning" ? "#f59e0b" : selected ? "#38bdf8" : "#ffffff");
    mat.current.emissiveIntensity = status !== "ok" ? pulse : selected ? 0.35 : hover ? 0.12 : dimmed ? 0 : 0;
  });
  const click = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    onSelect({ type: "room", id: room.id });
  };
  return (
    <mesh position={[room.x + room.w / 2, -thick / 2, room.y + room.h / 2]} receiveShadow onClick={click}
      userData={{ toneSkip: true }}
      onPointerOver={(e) => { e.stopPropagation(); setHover(true); document.body.style.cursor = "pointer"; }}
      onPointerOut={() => { setHover(false); document.body.style.cursor = ""; }}>
      <boxGeometry args={[room.w, thick, room.h]} />
      <meshStandardMaterial ref={mat} roughness={0.85} />
    </mesh>
  );
}

function Wall({ w }: { w: WallSeg }) {
  const len = Math.hypot(w.x2 - w.x1, w.z2 - w.z1);
  const horizontal = Math.abs(w.z2 - w.z1) < 1e-6;
  const cx = (w.x1 + w.x2) / 2, cz = (w.z1 + w.z2) / 2;
  const size = (h: number): [number, number, number] => horizontal ? [len + WALL_T, h, WALL_T] : [WALL_T, h, len + WALL_T];
  if (w.kind === "interior") {
    return (
      <mesh position={[cx, WALL_HEIGHT / 2, cz]} castShadow receiveShadow userData={{ toneKind: "wall" }}>
        <boxGeometry args={size(WALL_HEIGHT)} />
        <meshStandardMaterial color="#f4f1ea" roughness={0.9} />
      </mesh>
    );
  }
  const glass = (y0: number, h: number, key: string, clear: boolean) => (
    <mesh key={key} position={[cx, y0 + h / 2, cz]}>
      <boxGeometry args={size(h)} />
      <meshStandardMaterial color={clear ? "#a8d8ff" : "#f8fafc"} transparent opacity={clear ? 0.18 : 0.34}
        roughness={0.1} metalness={0.1} depthWrite={false} />
    </mesh>
  );
  const trim = (y: number, key: string) => (
    <mesh key={key} position={[cx, y, cz]} castShadow>
      <boxGeometry args={size(0.05)} />
      <meshStandardMaterial color={w.kind === "window" ? "#3f3f46" : "#e5e7eb"} />
    </mesh>
  );
  if (w.kind === "window") {
    return (
      <>
        {glass(0, 0.85, "below", false)}
        {glass(0.85, 1.45, "pane", true)}
        {glass(2.3, WALL_HEIGHT - 2.3, "above", false)}
        {trim(0.85, "sill")}
        {trim(2.3, "head")}
        {trim(WALL_HEIGHT, "top")}
      </>
    );
  }
  return <>{glass(0, WALL_HEIGHT, "wall", false)}{trim(WALL_HEIGHT, "top")}</>;
}

/** Glass railing around the roof terrace, as in a scale model. */
function Railings() {
  const rails: [number, number, number, number][] = [[0, 0, 6, 0], [0, 0, 0, 7], [0, 7, 6, 7]];
  return (
    <>
      {rails.map(([x1, z1, x2, z2], i) => {
        const len = Math.hypot(x2 - x1, z2 - z1);
        const h = Math.abs(z2 - z1) < 1e-6;
        const pos: [number, number, number] = [(x1 + x2) / 2, 0.55, (z1 + z2) / 2];
        const posts = Math.round(len / 1.0);
        return (
          <group key={i}>
            <mesh position={pos}>
              <boxGeometry args={h ? [len, 1.1, 0.03] : [0.03, 1.1, len]} />
              <meshStandardMaterial color="#bfe3ff" transparent opacity={0.22} depthWrite={false} />
            </mesh>
            <mesh position={[pos[0], 1.1, pos[2]]} castShadow>
              <boxGeometry args={h ? [len, 0.04, 0.06] : [0.06, 0.04, len]} />
              <meshStandardMaterial color="#a8a29e" metalness={0.6} roughness={0.3} />
            </mesh>
            {Array.from({ length: posts + 1 }, (_, k) => {
              const t = k / posts;
              return (
                <mesh key={k} position={[x1 + (x2 - x1) * t, 0.55, z1 + (z2 - z1) * t]} castShadow>
                  <boxGeometry args={[0.04, 1.1, 0.04]} />
                  <meshStandardMaterial color="#a8a29e" metalness={0.6} roughness={0.3} />
                </mesh>
              );
            })}
          </group>
        );
      })}
    </>
  );
}

/** Radiator glow, room light and the people in it. */
function RoomLife({
  room,
  live,
  lightOn,
  walls,
  toneRef,
}: {
  room: RoomSpec;
  live?: RoomLive;
  lightOn: boolean;
  walls: WallSeg[];
  toneRef: { current: { net: number; lab: number } };
}) {
  const rad = useRef<THREE.MeshStandardMaterial>(null);
  const light = useRef<THREE.PointLight>(null);
  const valve = live?.valve ?? 0;
  const win = walls.find((w) => w.kind === "window" && w.rooms[0] === room.id);
  const cx = room.x + room.w / 2, cz = room.y + room.h / 2;
  useFrame((_, dt) => {
    const k = 1 - Math.exp(-dt * 3);
    if (rad.current) rad.current.emissiveIntensity += ((valve / 100) * 1.8 - rad.current.emissiveIntensity) * k;
    if (light.current) {
      const dimMul = 1 - toneRef.current.net * 0.75 - toneRef.current.lab * 0.25;
      const targetInt = lightOn ? 6 * dimMul : 0;
      light.current.intensity += (targetInt - light.current.intensity) * k;
    }
  });
  let radiator = null;
  if (win && room.radiator_w > 0) {
    const horizontal = Math.abs(win.z2 - win.z1) < 1e-6;
    const len = Math.min(1.4, Math.hypot(win.x2 - win.x1, win.z2 - win.z1));
    const wx = (win.x1 + win.x2) / 2, wz = (win.z1 + win.z2) / 2;
    const inset = 0.16;
    const px = horizontal ? wx : wx + Math.sign(cx - wx) * inset;
    const pz = horizontal ? wz + Math.sign(cz - wz) * inset : wz;
    radiator = (
      <mesh position={[px, 0.45, pz]} castShadow userData={{ toneSkip: true }}>
        <boxGeometry args={horizontal ? [len, 0.55, 0.08] : [0.08, 0.55, len]} />
        <meshStandardMaterial ref={rad} color="#f1f5f9" emissive="#ff7a1a" emissiveIntensity={0} />
      </mesh>
    );
  }
  const people = Math.min(live?.people ?? 0, 4);
  const spots = [[-0.6, 0.4], [0.5, -0.5], [0.6, 0.6], [-0.5, -0.6]];
  return (
    <>
      {radiator}
      <pointLight ref={light} position={[cx, 2.35, cz]} color="#ffd08a" intensity={0} distance={Math.max(room.w, room.h) * 1.4} decay={1.6} />
      {lightOn && (
        <mesh position={[cx, 2.45, cz]} userData={{ toneSkip: true }}>
          <sphereGeometry args={[0.12, 12, 8]} />
          <meshStandardMaterial color="#fff3c4" emissive="#ffd08a" emissiveIntensity={2} />
        </mesh>
      )}
      {Array.from({ length: people }, (_, i) => (
        <Person key={i} x={cx + spots[i][0] * Math.min(1, room.w / 3)} z={cz + spots[i][1] * Math.min(1, room.h / 3)}
          color={PEOPLE_COLORS[i]} />
      ))}
    </>
  );
}

function GarageDoor({ open }: { open: boolean }) {
  const ref = useRef<THREE.Mesh>(null);
  useFrame((_, dt) => {
    const m = ref.current;
    if (!m) return;
    const k = 1 - Math.exp(-dt * 2.5);
    const target = open ? 0.12 : 1;
    m.scale.y += (target - m.scale.y) * k;
    m.position.y = 2.4 - (2.4 * m.scale.y) / 2;
  });
  return (
    <mesh ref={ref} position={[3, 1.2, 0]} castShadow>
      <boxGeometry args={[4, 2.4, 0.08]} />
      <meshStandardMaterial color="#d6d3d1" roughness={0.6} />
    </mesh>
  );
}

function FrontDoor({ locked }: { locked: boolean }) {
  return (
    <>
      <mesh position={[11.7, 1.05, 0]} castShadow>
        <boxGeometry args={[1.3, 2.1, 0.08]} />
        <meshStandardMaterial color="#5b3a24" roughness={0.6} />
      </mesh>
      <mesh position={[12.2, 1.05, -0.06]} userData={{ toneSkip: true }}>
        <boxGeometry args={[0.08, 0.14, 0.04]} />
        <meshStandardMaterial color={locked ? "#22c55e" : "#f59e0b"} emissive={locked ? "#22c55e" : "#f59e0b"} emissiveIntensity={1.5} />
      </mesh>
    </>
  );
}

function MovingCar({ home }: { home: boolean }) {
  const ref = useRef<THREE.Group>(null);
  useFrame((_, dt) => {
    const g = ref.current;
    if (!g) return;
    const target = home ? 3.6 : -9;
    g.position.z += Math.sign(target - g.position.z) * Math.min(Math.abs(target - g.position.z), dt * 3);
    g.visible = g.position.z > -6;
  });
  return <group ref={ref} position={[0, 0, home ? 3.6 : -9]}><Car x={3} z={0} /></group>;
}

function RoomTag({ room, live, onSelect, selected }: { room: RoomSpec; live?: RoomLive; onSelect: (s: Selection) => void; selected: boolean }) {
  return (
    <Html position={[room.x + room.w / 2, WALL_HEIGHT + 0.45, room.y + room.h / 2]} center distanceFactor={16} zIndexRange={[10, 0]}>
      <button className={`room-tag ${live?.status ?? "ok"} ${selected ? "selected" : ""}`} onClick={(e) => { e.stopPropagation(); onSelect({ type: "room", id: room.id }); }}>
        <span className="name">{room.name}</span>
        {live && (
          <span className="vals">
            <b>{live.temperature.toFixed(1)}°</b>
            {live.heating && <span title="radiator on">♨</span>}
            {live.people > 0 && <span title="people">{"👤".repeat(Math.min(live.people, 4))}</span>}
          </span>
        )}
      </button>
    </Html>
  );
}

/** An expanding red ring under a device the intrusion detector has flagged. */
function ThreatRing() {
  const ref = useRef<THREE.Mesh>(null);
  const mat = useRef<THREE.MeshBasicMaterial>(null);
  useFrame(({ clock }) => {
    const u = (clock.elapsedTime * 0.8) % 1;
    ref.current?.scale.setScalar(0.4 + u * 2.2);
    if (mat.current) mat.current.opacity = 0.75 * (1 - u);
  });
  return (
    <mesh ref={ref} rotation={[-Math.PI / 2, 0, 0]}>
      <ringGeometry args={[0.32, 0.4, 40]} />
      <meshBasicMaterial ref={mat} color="#ef4444" transparent side={THREE.DoubleSide} depthWrite={false} toneMapped={false} />
    </mesh>
  );
}

function DevicePin({
  spec,
  house,
  snapshot,
  selected,
  dimmed = false,
  blockedHighlight = false,
  onSelect,
}: {
  spec: DeviceSpec;
  house: House;
  snapshot: Snapshot | null;
  selected: boolean;
  dimmed?: boolean;
  blockedHighlight?: boolean;
  onSelect: (s: Selection) => void;
}) {
  const st = snapshot?.devices[spec.id];
  const p = devicePosition(spec, house);
  const active = isActive(spec, st);
  const threat = snapshot?.security?.active.some((a) => a.device === spec.id) ?? false;
  const alertColor = threat || blockedHighlight ? "#ef4444" : ZONE_COLOR[spec.zone];
  const emissiveIntensity = dimmed ? 0.2 : threat ? 3 : blockedHighlight ? 2.6 : active ? 2.2 : 0.6;

  return (
    <group position={p}>
      <mesh>
        <sphereGeometry args={[selected ? 0.13 : blockedHighlight ? 0.115 : 0.09, 14, 10]} />
        <meshStandardMaterial
          key={dimmed ? "dim" : "lit"}
          color={alertColor}
          emissive={alertColor}
          emissiveIntensity={emissiveIntensity}
          transparent={dimmed}
          opacity={dimmed ? 0.3 : 1}
        />
      </mesh>
      {threat && <ThreatRing />}
      <Html position={[0, 0.42, 0]} center distanceFactor={13} zIndexRange={[20, 11]}>
        <button
          className={`pin ${active ? "active" : ""} ${selected ? "selected" : ""} ${st?.online === false ? "offline" : ""} ${threat ? "threat" : ""} ${dimmed ? "dimmed" : ""} ${blockedHighlight ? "blocked-hit" : ""}`}
          style={{ borderColor: blockedHighlight ? "#ef4444" : ZONE_COLOR[spec.zone] }}
          title={`${spec.name}: ${summary(spec, st)}`}
          onClick={(e) => { e.stopPropagation(); onSelect({ type: "device", id: spec.id }); }}
        >
          {ICONS[spec.kind] ?? "•"}
        </button>
      </Html>
    </group>
  );
}
