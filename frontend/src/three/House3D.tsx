import { CameraControls, Html } from "@react-three/drei";
import { Canvas, useFrame, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { ICONS, isActive, summary, ZONE_COLOR } from "../devices";
import { humidityColor, powerColor, residualColor, temperatureColor } from "../format";
import type { DeviceSpec, House, RoomLive, RoomSpec, Snapshot, Selection, ZoneFilter } from "../types";
import { Flows } from "./Flows";
import { Car, FurnitureFloor, Person } from "./Furniture";
import { deviceFloor, devicePosition } from "./placement";
import { FLOOR_HEIGHT, WALL_HEIGHT, WALL_T, wallsForFloor, type WallSeg } from "./geometry";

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
}

export function House3D(props: Props) {
  return (
    <Canvas shadows camera={{ position: [25, 21, 27], fov: 38, near: 0.5, far: 300 }} dpr={[1, 2]}
      onPointerMissed={() => props.onSelect(null)}>
      <Scene {...props} />
    </Canvas>
  );
}

function Scene({ house, snapshot, selected, onSelect, view, overlay, layers, focusKey }: Props) {
  const offsets = useRef<V3[]>(FLOOR_TARGETS[view].map((v) => [...v] as V3));
  const groups = [useRef<THREE.Group>(null), useRef<THREE.Group>(null)];
  const controls = useRef<CameraControls>(null);
  const [upperVisible, setUpperVisible] = useState(view !== "ground");
  const sun = useRef<THREE.DirectionalLight>(null);
  const hemi = useRef<THREE.HemisphereLight>(null);
  const ts = snapshot?.ts ?? null;
  const irradiance = snapshot?.outdoor.irradiance ?? 0;

  // Smoothly move the floors towards the chosen view.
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
    // the sun follows the simulated clock
    if (sun.current && ts != null) {
      const hour = ((ts / 3600) % 24 + 24) % 24;
      const a = ((hour - 6) / 12) * Math.PI; // 0 at 06:00, π at 18:00
      const up = Math.max(Math.sin(a), 0.05);
      sun.current.position.set(9 + Math.cos(a) * 25, 4 + up * 26, 5 + 18);
      sun.current.target.updateMatrixWorld();
      const day = Math.min(1, irradiance / 300);
      sun.current.intensity = THREE.MathUtils.lerp(sun.current.intensity, 0.35 + day * 2.4, k);
      sun.current.color.set(day > 0.1 ? "#fff4e0" : "#9db4ff");
      if (hemi.current) hemi.current.intensity = THREE.MathUtils.lerp(hemi.current.intensity, 0.45 + day * 0.6, k);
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

  const devicesOn = snapshot?.devices ?? {};
  // pins and labels of the ground floor would show through the upper floor
  const showFloor = (f: number) => (f === 0 ? view !== "upper" : upperVisible);
  const blink = Math.floor((ts ?? 0) / 60) % 2 === 0;

  return (
    <>
      <color attach="background" args={[irradiance > 50 ? "#1a2436" : "#0b1120"]} />
      <fog attach="fog" args={[irradiance > 50 ? "#1a2436" : "#0b1120", 60, 140]} />
      <ambientLight intensity={0.35} />
      <hemisphereLight ref={hemi} args={["#dbeafe", "#3f3a33", 0.6]} />
      <directionalLight ref={sun} position={[0, 30, 20]} intensity={1.5} castShadow
        shadow-mapSize={[2048, 2048]} shadow-bias={-0.0004}
        shadow-camera-left={-18} shadow-camera-right={18} shadow-camera-top={18} shadow-camera-bottom={-18}
        shadow-camera-near={1} shadow-camera-far={90} target-position={[9, 0, 5]} />
      <CameraControls ref={controls} makeDefault minDistance={5} maxDistance={70} maxPolarAngle={Math.PI * 0.46}
        smoothTime={0.6} />

      <Plinth />

      {[0, 1].map((floor) => (
        <group key={floor} ref={groups[floor]} visible={floor === 0 || upperVisible}>
          <FloorModel floor={floor} house={house} snapshot={snapshot} overlay={overlay}
            selected={selected} onSelect={onSelect} blink={blink} labels={layers.labels && showFloor(floor)}
            dimmed={floor === 0 && view === "upper"} />
          {layers.devices && showFloor(floor) && house.devices
            .filter((d) => d.kind !== "light" && deviceFloor(d, house) === floor)
            .filter((d) => d.kind !== "phone" || devicesOn[d.id]?.home !== false)
            .map((d) => (
              <DevicePin key={d.id} spec={d} house={house} snapshot={snapshot}
                selected={selected?.type === "device" && selected.id === d.id} onSelect={onSelect} />
            ))}
        </group>
      ))}

      {layers.flows && snapshot && (
        <Flows house={house} flows={snapshot.network.flows} offsets={offsets} upperVisible={upperVisible}
          threats={new Set((snapshot.security?.active ?? []).map((a) => a.device ?? ""))} />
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

function FloorModel({ floor, house, snapshot, overlay, selected, onSelect, blink, labels, dimmed }: {
  floor: number; house: House; snapshot: Snapshot | null; overlay: Overlay; selected: Selection | null;
  onSelect: (s: Selection | null) => void; blink: boolean; labels: boolean; dimmed: boolean;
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
        <RoomFloor key={r.id} room={r} live={snapshot?.rooms[r.id]} overlay={overlay} floor={floor}
          selected={selected?.type === "room" && selected.id === r.id} onSelect={onSelect} dimmed={dimmed} />
      ))}
      {walls.map((w, i) => <Wall key={i} w={w} />)}
      {floor === 1 && <Railings />}
      <FurnitureFloor floor={floor} blink={blink} />
      {rooms.map((r) => <RoomLife key={r.id} room={r} live={snapshot?.rooms[r.id]} lightOn={Boolean(devices[`lights_${r.id}`]?.on)} walls={walls} />)}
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

function RoomFloor({ room, live, overlay, floor, selected, onSelect, dimmed }: {
  room: RoomSpec; live?: RoomLive; overlay: Overlay; floor: number; selected: boolean;
  onSelect: (s: Selection | null) => void; dimmed: boolean;
}) {
  const mat = useRef<THREE.MeshStandardMaterial>(null);
  const [hover, setHover] = useState(false);
  const color = overlayColor(overlay, room.id, live);
  const status = live?.status ?? "ok";
  const thick = floor === 0 ? 0.1 : 0.22;
  useFrame(({ clock }) => {
    if (!mat.current) return;
    mat.current.color.lerp(color, 0.08);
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
      <mesh position={[cx, WALL_HEIGHT / 2, cz]} castShadow receiveShadow>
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
function RoomLife({ room, live, lightOn, walls }: { room: RoomSpec; live?: RoomLive; lightOn: boolean; walls: WallSeg[] }) {
  const rad = useRef<THREE.MeshStandardMaterial>(null);
  const light = useRef<THREE.PointLight>(null);
  const valve = live?.valve ?? 0;
  const win = walls.find((w) => w.kind === "window" && w.rooms[0] === room.id);
  const cx = room.x + room.w / 2, cz = room.y + room.h / 2;
  useFrame((_, dt) => {
    const k = 1 - Math.exp(-dt * 3);
    if (rad.current) rad.current.emissiveIntensity += ((valve / 100) * 1.8 - rad.current.emissiveIntensity) * k;
    if (light.current) light.current.intensity += ((lightOn ? 6 : 0) - light.current.intensity) * k;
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
      <mesh position={[px, 0.45, pz]} castShadow>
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
        <mesh position={[cx, 2.45, cz]}>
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
      <mesh position={[12.2, 1.05, -0.06]}>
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

function DevicePin({ spec, house, snapshot, selected, onSelect }: {
  spec: DeviceSpec; house: House; snapshot: Snapshot | null; selected: boolean; onSelect: (s: Selection) => void;
}) {
  const st = snapshot?.devices[spec.id];
  const p = devicePosition(spec, house);
  const active = isActive(spec, st);
  const threat = snapshot?.security?.active.some((a) => a.device === spec.id) ?? false;
  return (
    <group position={p}>
      <mesh>
        <sphereGeometry args={[selected ? 0.13 : 0.09, 14, 10]} />
        <meshStandardMaterial color={threat ? "#ef4444" : ZONE_COLOR[spec.zone]} emissive={threat ? "#ef4444" : ZONE_COLOR[spec.zone]}
          emissiveIntensity={threat ? 3 : active ? 2.2 : 0.6} />
      </mesh>
      {threat && <ThreatRing />}
      <Html position={[0, 0.42, 0]} center distanceFactor={13} zIndexRange={[20, 11]}>
        <button className={`pin ${active ? "active" : ""} ${selected ? "selected" : ""} ${st?.online === false ? "offline" : ""} ${threat ? "threat" : ""}`}
          style={{ borderColor: ZONE_COLOR[spec.zone] }} title={`${spec.name}: ${summary(spec, st)}`}
          onClick={(e) => { e.stopPropagation(); onSelect({ type: "device", id: spec.id }); }}>
          {ICONS[spec.kind] ?? "•"}
        </button>
      </Html>
    </group>
  );
}
