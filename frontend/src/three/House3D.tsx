import { CameraControls, Environment, Html, PerformanceMonitor } from "@react-three/drei";
import { Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { ICONS, isActive, summary, ZONE_COLOR } from "../devices";
import { humidityColor, powerColor, residualColor, temperatureColor } from "../format";
import type { DeviceSpec, House, RoomLive, RoomSpec, Selection, Snapshot, WorkMode, ZoneFilter, ZoneId } from "../types";
import { Flows } from "./Flows";
import { Car, FurnitureFloor, Person, RackLeds } from "./Furniture";
import { FLOOR_HEIGHT, WALL_HEIGHT, WALL_T, wallsForFloor, type WallSeg } from "./geometry";
import {
  CoffeeSteam,
  EvCharger,
  OpenWindowEffect,
  RobotVacuum,
  VibratingAppliance,
  type AppliancePhase,
  type CoffeePhase,
} from "./LiveEffects";
import { createTiledBoxGeometry, useApplyStaticPbr, usePbrTextureSet, type PbrTextureKind } from "./materials";
import { useMergedStatic } from "./mergeStatic";
import { PERF_ENABLED, PerfProbe } from "./PerfProbe";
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

const ROOM_FLOOR_KIND: Record<string, PbrTextureKind> = {
  living: "wood", hall: "wood", landing: "wood", study: "wood",
  bedroom2: "wood", bedroom3: "wood", master: "wood",
  kitchen: "tile", bathroom: "tile", ensuite: "tile", wc: "tile",
  garage: "concrete",
};

/** Model-overlay tints over PBR floor maps (near white, slightly warm on wood/kitchen). */
const TEXTURED_ROOM_TINT: Record<string, string> = {
  living: "#fff7ec", hall: "#fff7ec", landing: "#fff7ec", study: "#fff7ec",
  bedroom2: "#fff7ec", bedroom3: "#fff7ec", master: "#fff7ec",
  kitchen: "#fffaf2", bathroom: "#eef5fa", ensuite: "#eef5fa", wc: "#eef5fa",
  garage: "#f5f5f2",
};

const FLOOR_SURFACE_CONFIG: Record<PbrTextureKind, { roughness: number; normalScale: number }> = {
  wood: { roughness: 1.0, normalScale: 0.45 },
  tile: { roughness: 0.95, normalScale: 0.55 },
  concrete: { roughness: 1.0, normalScale: 0.5 },
  grass: { roughness: 1.0, normalScale: 0.45 },
};

// Neutral light grey stone paving tint over concrete_floor_02_diff (blended with low map contrast).
const PLINTH_PAVING_COLOR = new THREE.Color("#e4e1da");

const PEOPLE_COLORS = ["#2563eb", "#db2777", "#16a34a", "#f59e0b"];

/** Device kinds that stay visible as pins in Smart Home mode even while idle. */
const KEY_PIN_KINDS = new Set([
  "lock", "garage_door", "camera", "coffee_maker", "ev_charger",
  "smoke", "leak", "router", "hub",
]);

// Reusable colours for zero-allocation mode-tone & emissive updates.
const BG_DAY_HOME = new THREE.Color("#1a2436");
const BG_NIGHT_HOME = new THREE.Color("#0b1120");
const BG_DAY_LAB = new THREE.Color("#111927");
const BG_NIGHT_LAB = new THREE.Color("#070c17");
const BG_NETWORK = new THREE.Color("#0d182b");
const SUN_DAY = new THREE.Color("#fff4e0");
const SUN_NIGHT = new THREE.Color("#9db4ff");
const SUN_NET = new THREE.Color("#93c5fd");
const AMBIENT_HOME = new THREE.Color("#ffffff");
const AMBIENT_NET = new THREE.Color("#94b8e8");
const HEMI_SKY_HOME = new THREE.Color("#dbeafe");
const HEMI_SKY_NET = new THREE.Color("#60a5fa");
const HEMI_GND_HOME = new THREE.Color("#3f3a33");
const HEMI_GND_NET = new THREE.Color("#182640");
const WALL_BP_EMISSIVE = new THREE.Color("#1e3a5f");
const BP_FLOOR_BASE = new THREE.Color("#1a2842");

const EMISSIVE_ALERT = new THREE.Color("#ef4444");
const EMISSIVE_WARN = new THREE.Color("#f59e0b");
const EMISSIVE_SEL = new THREE.Color("#38bdf8");
const EMISSIVE_HOVER = new THREE.Color("#ffffff");

const _tmpColor = new THREE.Color();
const _tmpBp = new THREE.Color();
const _tmpLab = new THREE.Color();
const _seenMats = new Set<THREE.Material>();

function asCoffeePhase(v: unknown): CoffeePhase {
  return v === "brewing" || v === "keep_warm" ? v : "idle";
}

function asAppliancePhase(v: unknown): AppliancePhase {
  return v === "heating" || v === "washing" || v === "spinning" ? v : "idle";
}

const PIN_SPHERE_GEO = new THREE.SphereGeometry(1, 14, 10);
const LIGHT_BULB_GEO = new THREE.SphereGeometry(0.12, 12, 8);
const LIGHT_POOL_GEO = new THREE.PlaneGeometry(1, 1);
const LIGHT_POOL_MAX_OPACITY = 0.52;
const NOOP_RAYCAST: THREE.Object3D["raycast"] = () => null;
const HIDDEN_HTML_STYLE = { display: "none", pointerEvents: "none" } as const;

let _lightPoolTexture: THREE.CanvasTexture | null = null;
function getLightPoolTexture(): THREE.CanvasTexture | null {
  if (_lightPoolTexture) return _lightPoolTexture;
  if (typeof document === "undefined") return null;
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const half = size / 2;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0, "rgba(255, 208, 138, 1)");
  grad.addColorStop(0.35, "rgba(255, 208, 138, 0.82)");
  grad.addColorStop(0.68, "rgba(255, 208, 138, 0.38)");
  grad.addColorStop(0.9, "rgba(255, 208, 138, 0.09)");
  grad.addColorStop(1, "rgba(255, 208, 138, 0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  _lightPoolTexture = tex;
  return tex;
}

let _nextHouseKey = 1;
const _houseKeys = new WeakMap<House, number>();
function houseKey(h: House): number {
  let k = _houseKeys.get(h);
  if (k === undefined) {
    k = _nextHouseKey++;
    _houseKeys.set(h, k);
  }
  return k;
}

interface BaseTone {
  color: THREE.Color;
  emissive: THREE.Color;
  emissiveIntensity: number;
  opacity: number;
  transparent: boolean;
  depthWrite: boolean;
}

function applyToneToMaterial(mat: THREE.Material, isWall: boolean, net: number, lab: number) {
  if (!(mat instanceof THREE.MeshStandardMaterial)) return;
  if (mat.userData?.toneSkip) return;
  if (_seenMats.has(mat)) return;
  _seenMats.add(mat);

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

  // Compute lifted desaturated cool blueprint shade from luminance so dark foliage stays visible.
  const lum = base.color.r * 0.299 + base.color.g * 0.587 + base.color.b * 0.114;
  _tmpBp.setRGB(lum * 0.42 + 0.065, lum * 0.54 + 0.105, lum * 0.7 + 0.17);
  _tmpLab.copy(base.color).multiplyScalar(0.84);

  _tmpColor.copy(base.color).lerp(_tmpLab, lab).lerp(_tmpBp, net);
  mat.color.copy(_tmpColor);

  if (isWall) {
    mat.emissive.copy(base.emissive).lerp(WALL_BP_EMISSIVE, net);
    mat.emissiveIntensity = THREE.MathUtils.lerp(base.emissiveIntensity, 0.26, net);
    const wantTransparent = base.transparent || net > 0.01;
    if (mat.transparent !== wantTransparent) {
      mat.transparent = wantTransparent;
      mat.needsUpdate = true;
    }
    mat.opacity = THREE.MathUtils.lerp(base.opacity, 0.36, net);
    mat.depthWrite = base.transparent ? base.depthWrite : net < 0.05;
  } else if (base.transparent) {
    mat.opacity = THREE.MathUtils.lerp(base.opacity, base.opacity * 0.72, net);
  }
  // Non-wall opaque materials stay opaque (no transparent=true or needsUpdate churn).
}

function walkTone(obj: THREE.Object3D, net: number, lab: number) {
  if (obj.userData?.toneSkip) return;
  if (obj instanceof THREE.Mesh) {
    const isWall = obj.userData?.toneKind === "wall";
    if (Array.isArray(obj.material)) {
      for (let i = 0; i < obj.material.length; i++) {
        applyToneToMaterial(obj.material[i], isWall, net, lab);
      }
    } else if (obj.material) {
      applyToneToMaterial(obj.material, isWall, net, lab);
    }
  }
  const children = obj.children;
  for (let i = 0; i < children.length; i++) {
    walkTone(children[i], net, lab);
  }
}

/** Smoothly desaturates and dims architectural meshes according to mode weights. */
function applyToneToGroup(root: THREE.Object3D | null, net: number, lab: number) {
  if (!root) return;
  _seenMats.clear();
  walkTone(root, net, lab);
  _seenMats.clear();
}

/** "hsl(215 65% 42%)" (CSS4) → a THREE colour. */
function cssColor(s: string): THREE.Color {
  const m = s.match(/hsl\(([\d.]+)\s+([\d.]+)%\s+([\d.]+)%\)/);
  return m ? new THREE.Color().setHSL(+m[1] / 360, +m[2] / 100, +m[3] / 100) : new THREE.Color(s);
}

function overlayColor(o: Overlay, rid: string, live?: RoomLive, hasTexture = false): THREE.Color {
  if (o === "model" || !live) {
    return new THREE.Color(hasTexture ? (TEXTURED_ROOM_TINT[rid] ?? "#fff8ee") : (MATERIAL[rid] ?? "#ddd"));
  }
  if (o === "temperature") return cssColor(temperatureColor(live.temperature));
  if (o === "humidity") return cssColor(humidityColor(live.humidity));
  if (o === "power") return cssColor(powerColor(live.power_w));
  return cssColor(residualColor(live.q_dist_w));
}

/** Async clear-sky IBL loaded outside the main scene Suspense; intensity is driven in Scene. */
const SceneEnvironment = memo(function SceneEnvironment() {
  return <Environment files="/hdri/kloofendal_43d_clear_puresky_1k.hdr" environmentIntensity={0} />;
});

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
  const [dpr, setDpr] = useState<[number, number]>([1, 1.5]);
  return (
    <Canvas
      shadows
      camera={{ position: [25, 21, 27], fov: 38, near: 0.5, far: 300 }}
      dpr={dpr}
      gl={{ powerPreference: "high-performance", antialias: true }}
      onPointerMissed={() => props.onSelect(null)}
    >
      <PerformanceMonitor
        onDecline={() => setDpr([1, 1])}
        onIncline={() => setDpr([1, 1.5])}
      />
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
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const offsets = useRef<V3[]>(FLOOR_TARGETS[view].map((v) => [...v] as V3));
  const groups = [useRef<THREE.Group>(null), useRef<THREE.Group>(null)];
  const archRefs = [useRef<THREE.Group>(null), useRef<THREE.Group>(null)];
  const plinthRef = useRef<THREE.Group>(null);
  const controls = useRef<CameraControls>(null);
  const [upperVisible, setUpperVisible] = useState(view !== "ground");

  const vacuumInitialPos = useMemo<V3>(() => {
    const v = house.devices.find((d) => d.kind === "vacuum");
    return v ? devicePosition(v, house) : [10.6, 0.15, 9.4];
  }, [house]);
  const vacuumPosRef = useRef<V3>([...vacuumInitialPos]);

  const bgRef = useRef<THREE.Color>(null);
  const fogRef = useRef<THREE.Fog>(null);
  const ambientRef = useRef<THREE.AmbientLight>(null);
  const sun = useRef<THREE.DirectionalLight>(null);
  const hemi = useRef<THREE.HemisphereLight>(null);

  // Stabilise onSelect so memoised labels/pins never re-render due to inline callbacks.
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const stableOnSelect = useCallback((s: Selection | null) => {
    onSelectRef.current(s);
  }, []);

  // Demand-driven shadow updates: disable autoUpdate and refresh on movement + 1 s safety tick.
  const shadowDirtyRef = useRef(true);
  const lastShadowSunPos = useRef(new THREE.Vector3(Infinity, Infinity, Infinity));
  const lastShadowRefresh = useRef(-Infinity);

  useEffect(() => {
    gl.shadowMap.autoUpdate = false;
    gl.shadowMap.needsUpdate = true;
    shadowDirtyRef.current = true;
    return () => {
      gl.shadowMap.autoUpdate = true;
    };
  }, [gl]);

  // Smoothly interpolated mode weights (~0.6 s transition).
  const toneRef = useRef({ net: mode === "network" ? 1 : 0, lab: mode === "lab" ? 1 : 0 });
  const lastToneApplied = useRef({ net: -1, lab: -1 });
  const bgTarget = useMemo(() => new THREE.Color(), []);
  const sunTarget = useMemo(() => new THREE.Color(), []);

  const handleStaticMerged = useCallback(() => {
    lastToneApplied.current.net = -1;
    shadowDirtyRef.current = true;
  }, []);

  const ts = snapshot?.ts ?? null;
  const irradiance = snapshot?.outdoor.irradiance ?? 0;

  // Refresh shadows immediately if occupant counts change.
  const peopleSig = useMemo(() => {
    const rooms = snapshot?.rooms;
    if (!rooms) return "";
    let s = "";
    for (let i = 0; i < house.rooms.length; i++) {
      const r = house.rooms[i];
      s += `${rooms[r.id]?.people ?? 0},`;
    }
    return s;
  }, [snapshot?.rooms, house.rooms]);

  useEffect(() => {
    shadowDirtyRef.current = true;
  }, [peopleSig, view]);

  // Smoothly move the floors, sun, and mode tone.
  useFrame(({ clock }, dt) => {
    const target = FLOOR_TARGETS[view];
    const k = 1 - Math.exp(-dt * 4);
    let floorsMoving = false;
    for (let i = 0; i < target.length; i++) {
      const t = target[i];
      const o = offsets.current[i];
      for (let a = 0; a < 3; a++) {
        const diff = t[a] - o[a];
        if (Math.abs(diff) > 0.001) {
          o[a] += diff * k;
          if (Math.abs(t[a] - o[a]) > 0.005) floorsMoving = true;
        } else {
          o[a] = t[a];
        }
      }
      groups[i].current?.position.set(o[0], o[1], o[2]);
    }
    const vis = offsets.current[1][1] < HIDDEN_Y - 1;
    if (vis !== upperVisible) {
      setUpperVisible(vis);
      shadowDirtyRef.current = true;
    }
    if (floorsMoving) shadowDirtyRef.current = true;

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

    // Ambient, hemisphere & IBL lighting (rebalanced once HDRI environment is bound).
    const hasEnv = scene.environment !== null;
    if (ambientRef.current) {
      const ambHome = hasEnv ? 0.14 : 0.35;
      const ambLab = hasEnv ? 0.11 : 0.27;
      const ambNet = hasEnv ? 0.18 : 0.3;
      const ambTarget = THREE.MathUtils.lerp(THREE.MathUtils.lerp(ambHome, ambLab, lab), ambNet, net);
      ambientRef.current.intensity = THREE.MathUtils.lerp(ambientRef.current.intensity, ambTarget, tk);
      ambientRef.current.color.copy(AMBIENT_HOME).lerp(AMBIENT_NET, net);
    }

    const day = Math.min(1, irradiance / 300);
    if (hemi.current) {
      const hemiBase = hasEnv ? 0.2 + day * 0.24 : 0.45 + day * 0.6;
      const hemiNet = hasEnv ? 0.36 : 0.54;
      const hemiTarget = THREE.MathUtils.lerp(THREE.MathUtils.lerp(hemiBase, hemiBase * 0.76, lab), hemiNet, net);
      hemi.current.intensity = THREE.MathUtils.lerp(hemi.current.intensity, hemiTarget, tk);
      hemi.current.color.copy(HEMI_SKY_HOME).lerp(HEMI_SKY_NET, net);
      hemi.current.groundColor.copy(HEMI_GND_HOME).lerp(HEMI_GND_NET, net);
    }

    if (hasEnv) {
      const envDay = ts != null ? day : 0.65;
      const envHome = 0.1 + envDay * 0.3;
      const envTarget = THREE.MathUtils.lerp(THREE.MathUtils.lerp(envHome, envHome * 0.78, lab), 0.18, net);
      scene.environmentIntensity = THREE.MathUtils.lerp(scene.environmentIntensity, envTarget, tk);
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
      if (sun.current.position.distanceToSquared(lastShadowSunPos.current) > 0.09) {
        lastShadowSunPos.current.copy(sun.current.position);
        shadowDirtyRef.current = true;
      }
      const sunBase = ts != null ? 0.32 + day * 2.15 : 1.4;
      const sunIntTarget = THREE.MathUtils.lerp(THREE.MathUtils.lerp(sunBase, sunBase * 0.72, lab), 0.68, net);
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
      shadowDirtyRef.current = true;
    }

    // Demand-driven shadow map update + 1 s safety refresh.
    const now = clock.elapsedTime;
    if (shadowDirtyRef.current || now - lastShadowRefresh.current >= 1.0) {
      gl.shadowMap.needsUpdate = true;
      shadowDirtyRef.current = false;
      lastShadowRefresh.current = now;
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
        const p = d.kind === "vacuum" ? vacuumPosRef.current : devicePosition(d, house);
        const o = off(deviceFloor(d, house));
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

  // Precompute non-light devices & fixed positions per floor so pins keep stable mounts/keys.
  const pinDevicesByFloor = useMemo(() => {
    const byFloor: [{ spec: DeviceSpec; position: V3 }[], { spec: DeviceSpec; position: V3 }[]] = [[], []];
    for (const d of house.devices) {
      if (d.kind === "light") continue;
      const f = deviceFloor(d, house);
      if (f === 0 || f === 1) {
        byFloor[f].push({ spec: d, position: devicePosition(d, house) });
      }
    }
    return byFloor;
  }, [house]);

  // Devices with active security threats (reused by DevicePin and Flows).
  const threatDevices = useMemo(() => {
    const set = new Set<string>();
    for (const t of snapshot?.security?.active ?? []) {
      if (t.device) set.add(t.device);
    }
    return set;
  }, [snapshot?.security?.active]);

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
      <Suspense fallback={null}>
        <SceneEnvironment />
      </Suspense>
      <ambientLight ref={ambientRef} intensity={0.35} />
      <hemisphereLight ref={hemi} args={["#dbeafe", "#3f3a33", 0.6]} />
      <directionalLight ref={sun} position={[0, 30, 20]} intensity={1.5} castShadow
        shadow-mapSize={[1024, 1024]} shadow-bias={-0.0004}
        shadow-camera-left={-18} shadow-camera-right={18} shadow-camera-top={18} shadow-camera-bottom={-18}
        shadow-camera-near={1} shadow-camera-far={90} target-position={[9, 0, 5]} />
      <CameraControls ref={controls} makeDefault minDistance={5} maxDistance={70} maxPolarAngle={Math.PI * 0.46}
        smoothTime={0.6} />

      <group ref={plinthRef}>
        <Plinth onMerged={handleStaticMerged} />
      </group>

      {[0, 1].map((floor) => {
        const floorShown = showFloor(floor);
        return (
          <group key={floor} ref={groups[floor]} visible={floor === 0 || upperVisible}>
            <group ref={archRefs[floor]}>
              <FloorModel
                floor={floor}
                house={house}
                snapshot={snapshot}
                overlay={overlay}
                selected={selected}
                onSelect={stableOnSelect}
                blink={blink}
                labels={layers.labels && floorShown}
                dimmed={floor === 0 && view === "upper"}
                mode={mode}
                toneRef={toneRef}
                roomZones={roomZones}
                zoneFilter={effectiveZoneFilter}
                shadowDirtyRef={shadowDirtyRef}
                vacuumPosRef={vacuumPosRef}
                onStaticMerged={handleStaticMerged}
              />
            </group>
            {pinDevicesByFloor[floor].map(({ spec: d, position }) => {
              const visible = layers.devices && floorShown && shouldShowPin(d);
              const st = devicesOn[d.id];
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
                  position={position}
                  dynamicPosRef={d.kind === "vacuum" ? vacuumPosRef : undefined}
                  active={isActive(d, st)}
                  online={st?.online !== false}
                  threat={threatDevices.has(d.id)}
                  selected={isSel}
                  dimmed={pinDimmed}
                  blockedHighlight={blockedHit}
                  visible={visible}
                  summaryText={visible ? summary(d, st) : ""}
                  onSelect={stableOnSelect}
                />
              );
            })}
          </group>
        );
      })}

      {layers.flows && snapshot && (
        <Flows
          house={house}
          flows={snapshot.network.flows}
          offsets={offsets}
          upperVisible={upperVisible}
          threats={threatDevices}
          zoneFilter={effectiveZoneFilter}
          selected={selected}
        />
      )}
    </>
  );
}

function Plinth({ onMerged }: { onMerged: () => void }) {
  const ref = useRef<THREE.Group>(null);
  const topMatRef = useRef<THREE.MeshStandardMaterial>(null);
  const topGeo = useMemo(() => createTiledBoxGeometry(25, 0.3, 26, 4.0), []);
  useEffect(() => () => topGeo.dispose(), [topGeo]);
  useApplyStaticPbr(topMatRef, "concrete", {
    loadedColor: PLINTH_PAVING_COLOR,
    loadedRoughness: 0.92,
    normalScale: 0.2,
    mapStrength: 0.3,
    mapDesat: 0.85,
    onApplied: onMerged,
  });
  useMergedStatic(ref, [], onMerged);
  return (
    <group ref={ref}>
      <mesh position={[9, -0.27, 6.5]} geometry={topGeo} receiveShadow>
        <meshStandardMaterial
          ref={topMatRef}
          color="#d6d3cc"
          roughness={0.9}
          userData={{ matKey: "plinth-paving" }}
        />
      </mesh>
      <mesh position={[9, -0.5, 6.5]}>
        <boxGeometry args={[25.6, 0.3, 26.6]} />
        <meshStandardMaterial color="#6b4a2f" roughness={0.8} />
      </mesh>
    </group>
  );
}

const StaticFloorArchitecture = memo(function StaticFloorArchitecture({
  floor,
  walls,
  house,
  onMerged,
}: {
  floor: number;
  walls: WallSeg[];
  house: House;
  onMerged: () => void;
}) {
  const ref = useRef<THREE.Group>(null);
  const [readyMask, setReadyMask] = useState(0);
  const handleModelsReady = useCallback((groupBit: number) => {
    setReadyMask((m) => m | groupBit);
  }, []);
  useMergedStatic(ref, [house, floor, readyMask], onMerged);
  return (
    <group ref={ref}>
      {walls.map((w, i) => <Wall key={i} w={w} />)}
      {floor === 1 && <Railings />}
      <FurnitureFloor floor={floor} onMaterialReady={onMerged} onModelsReady={handleModelsReady} />
    </group>
  );
});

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
  shadowDirtyRef,
  vacuumPosRef,
  onStaticMerged,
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
  shadowDirtyRef: { current: boolean };
  vacuumPosRef: { current: V3 };
  onStaticMerged: () => void;
}) {
  const rooms = useMemo(() => house.rooms.filter((r) => r.floor === floor), [house, floor]);
  const walls = useMemo(() => {
    const extras = house.extras.filter((e) => e.floor === floor);
    return wallsForFloor(rooms, extras);
  }, [house, floor, rooms]);

  const liveSpecs = useMemo(() => {
    const find = (kind: string) => house.devices.find((d) => d.kind === kind);
    const vacuum = find("vacuum");
    return {
      vacuumId: vacuum?.id ?? "vacuum",
      vacuumDock: vacuum ? devicePosition(vacuum, house) : ([10.6, 0.15, 9.4] as V3),
      coffeeId: find("coffee_maker")?.id ?? "coffee",
      evId: find("ev_charger")?.id ?? "ev_charger",
      evWallZ: find("ev_charger")?.y ?? 3.5,
      washerId: find("washer")?.id ?? "washer",
      dishwasherId: find("dishwasher")?.id ?? "dishwasher",
    };
  }, [house]);

  const openWindowRooms = useMemo(() => {
    const set = new Set<string>();
    for (const a of snapshot?.alerts ?? []) {
      if (a.resolved_at == null && a.diagnosis === "window") {
        set.add(a.room);
      }
    }
    return set;
  }, [snapshot?.alerts]);

  const devices = snapshot?.devices ?? {};
  const doorOpen = Boolean(devices.garage_door?.open);
  const evState = devices[liveSpecs.evId] ?? devices.ev_charger;
  const carHome = evState ? Boolean(evState.car_home) : true;
  const evCharging = Boolean(evState?.charging);
  const locked = devices.lock ? Boolean(devices.lock.locked) : true;
  const vacuumCleaning = (devices[liveSpecs.vacuumId]?.phase ?? devices.vacuum?.phase) === "cleaning";
  const coffeePhase = asCoffeePhase(devices[liveSpecs.coffeeId]?.phase ?? devices.coffee_maker?.phase);
  const washerPhase = asAppliancePhase(devices[liveSpecs.washerId]?.phase ?? devices.washer?.phase);
  const dishwasherPhase = asAppliancePhase(devices[liveSpecs.dishwasherId]?.phase ?? devices.dishwasher?.phase);
  const carZRef = useRef(carHome ? 3.6 : -9);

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
      <StaticFloorArchitecture
        key={houseKey(house)}
        floor={floor}
        walls={walls}
        house={house}
        onMerged={onStaticMerged}
      />
      {floor === 0 && <RackLeds blink={blink} />}
      {rooms.map((r) => (
        <RoomLife
          key={r.id}
          room={r}
          live={snapshot?.rooms[r.id]}
          lightOn={Boolean(devices[`lights_${r.id}`]?.on)}
          windowOpen={openWindowRooms.has(r.id)}
          walls={walls}
          toneRef={toneRef}
          shadowDirtyRef={shadowDirtyRef}
        />
      ))}
      {floor === 0 && (
        <>
          <GarageDoor open={doorOpen} shadowDirtyRef={shadowDirtyRef} />
          <FrontDoor locked={locked} />
          <MovingCar home={carHome} carZRef={carZRef} shadowDirtyRef={shadowDirtyRef} onCarReady={onStaticMerged} />
          <EvCharger
            wallZ={liveSpecs.evWallZ}
            carHome={carHome}
            charging={evCharging}
            carZRef={carZRef}
            toneRef={toneRef}
          />
          <RobotVacuum
            dockX={liveSpecs.vacuumDock[0]}
            dockZ={liveSpecs.vacuumDock[2]}
            pinY={liveSpecs.vacuumDock[1]}
            cleaning={vacuumCleaning}
            vacuumPosRef={vacuumPosRef}
            toneRef={toneRef}
          />
          <CoffeeSteam x={17.3} y={1.15} z={0.52} phase={coffeePhase} toneRef={toneRef} />
          <VibratingAppliance kind="washer" phase={washerPhase} toneRef={toneRef} onModelReady={onStaticMerged} />
          <VibratingAppliance kind="dishwasher" phase={dishwasherPhase} toneRef={toneRef} onModelReady={onStaticMerged} />
        </>
      )}
      {rooms.map((r) => {
        const live = snapshot?.rooms[r.id];
        return (
          <RoomTag
            key={r.id}
            room={r}
            tempText={live ? `${live.temperature.toFixed(1)}°` : ""}
            status={live?.status ?? "ok"}
            heating={Boolean(live?.heating)}
            people={Math.min(live?.people ?? 0, 4)}
            selected={selected?.type === "room" && selected.id === r.id}
            visible={labels}
            onSelect={onSelect}
          />
        );
      })}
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

  const floorKind = ROOM_FLOOR_KIND[room.id] ?? null;
  const texSet = usePbrTextureSet(floorKind);
  const mapStrengthUniform = useRef({ value: 1.0 });
  const hadTex = useRef(false);

  const liveScalar =
    overlay === "temperature" ? live?.temperature
      : overlay === "humidity" ? live?.humidity
        : overlay === "power" ? live?.power_w
          : overlay === "residual" ? live?.q_dist_w
            : undefined;

  const isDataOverlay = mode !== "network" && overlay !== "model" && liveScalar !== undefined;

  const targetColor = useMemo(() => {
    if (mode === "network") {
      const c = BP_FLOOR_BASE.clone();
      if (zone) c.lerp(new THREE.Color(ZONE_COLOR[zone]), zoneMatch ? 0.28 : 0.13);
      return c;
    }
    const base = overlayColor(overlay, room.id, liveScalar === undefined ? undefined : live, Boolean(texSet));
    if (mode === "lab") base.multiplyScalar(0.84);
    return base;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, overlay, room.id, liveScalar, zone, zoneMatch, texSet]);

  const targetMapStrength = mode === "network" ? 0.24 : isDataOverlay ? 0.16 : 1.0;

  const status = live?.status ?? "ok";
  const thick = floor === 0 ? 0.1 : 0.22;
  const geo = useMemo(
    () => floorKind
      ? createTiledBoxGeometry(room.w, thick, room.h, 1.5, room.x, room.y)
      : new THREE.BoxGeometry(room.w, thick, room.h),
    [floorKind, room.w, thick, room.h, room.x, room.y],
  );
  useEffect(() => () => geo.dispose(), [geo]);

  useLayoutEffect(() => {
    const m = mat.current;
    if (!m) return;
    m.color.copy(targetColor);
    if (!floorKind) return;
    const uniform = mapStrengthUniform.current;
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uMapStrength = uniform;
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform float uMapStrength;")
        .replace(
          "#include <map_fragment>",
          `#ifdef USE_MAP
            vec4 sampledDiffuseColor = texture2D( map, vMapUv );
            diffuseColor.rgb *= mix( vec3( 1.0 ), sampledDiffuseColor.rgb, uMapStrength );
            diffuseColor.a *= sampledDiffuseColor.a;
          #endif`,
        );
    };
    m.customProgramCacheKey = () => "room-floor-map-strength";
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [floorKind]);

  useEffect(() => {
    const m = mat.current;
    if (!m || !texSet || !floorKind) return;
    const cfg = FLOOR_SURFACE_CONFIG[floorKind];
    m.map = texSet.map;
    m.normalMap = texSet.normalMap;
    m.roughnessMap = texSet.roughnessMap;
    m.roughness = cfg.roughness;
    if (!hadTex.current) {
      hadTex.current = true;
      mapStrengthUniform.current.value = targetMapStrength;
      if (mode !== "network" && !isDataOverlay) {
        m.color.copy(targetColor);
      }
    }
    const ns = cfg.normalScale * (0.3 + 0.7 * mapStrengthUniform.current.value);
    m.normalScale.set(ns, ns);
    m.needsUpdate = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [texSet, floorKind]);

  useFrame(({ clock }, dt) => {
    if (!mat.current) return;
    const k = 1 - Math.exp(-dt * 5.5);
    mat.current.color.lerp(targetColor, k);
    if (texSet && floorKind) {
      const cur = mapStrengthUniform.current.value;
      const next = Math.abs(targetMapStrength - cur) < 0.001
        ? targetMapStrength
        : cur + (targetMapStrength - cur) * k;
      if (next !== cur) {
        mapStrengthUniform.current.value = next;
        const ns = FLOOR_SURFACE_CONFIG[floorKind].normalScale * (0.3 + 0.7 * next);
        mat.current.normalScale.set(ns, ns);
      }
    }
    const pulse = status === "ok" ? 0 : 0.35 + 0.35 * Math.sin(clock.elapsedTime * 4);
    mat.current.emissive.copy(
      status === "alert" ? EMISSIVE_ALERT
        : status === "warning" ? EMISSIVE_WARN
          : selected ? EMISSIVE_SEL
            : EMISSIVE_HOVER,
    );
    mat.current.emissiveIntensity = status !== "ok" ? pulse : selected ? 0.35 : hover ? 0.12 : dimmed ? 0 : 0;
  });
  const click = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    onSelect({ type: "room", id: room.id });
  };
  return (
    <mesh position={[room.x + room.w / 2, -thick / 2, room.y + room.h / 2]} geometry={geo} receiveShadow onClick={click}
      userData={{ dynamic: true, toneSkip: true }}
      onPointerOver={(e) => { e.stopPropagation(); setHover(true); document.body.style.cursor = "pointer"; }}
      onPointerOut={() => { setHover(false); document.body.style.cursor = ""; }}>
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
        roughness={0.08} metalness={0.15} depthWrite={false} />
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
              <meshStandardMaterial color="#bfe3ff" transparent opacity={0.22} roughness={0.1} metalness={0.15} depthWrite={false} />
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
  windowOpen,
  walls,
  toneRef,
  shadowDirtyRef,
}: {
  room: RoomSpec;
  live?: RoomLive;
  lightOn: boolean;
  windowOpen: boolean;
  walls: WallSeg[];
  toneRef: { current: { net: number; lab: number } };
  shadowDirtyRef: { current: boolean };
}) {
  const rad = useRef<THREE.MeshStandardMaterial>(null);
  const poolMesh = useRef<THREE.Mesh>(null);
  const poolMat = useRef<THREE.MeshBasicMaterial>(null);
  const lightInt = useRef(0);
  const lightPoolTex = useMemo(() => getLightPoolTexture(), []);
  const valve = live?.valve ?? 0;
  const win = useMemo(() => walls.find((w) => w.kind === "window" && w.rooms[0] === room.id), [walls, room.id]);
  const cx = room.x + room.w / 2, cz = room.y + room.h / 2;
  useFrame((_, dt) => {
    const k = 1 - Math.exp(-dt * 3);
    if (rad.current) rad.current.emissiveIntensity += ((valve / 100) * 1.8 - rad.current.emissiveIntensity) * k;
    const dimMul = 1 - toneRef.current.net * 0.75 - toneRef.current.lab * 0.25;
    const targetInt = lightOn ? 6 * dimMul : 0;
    lightInt.current += (targetInt - lightInt.current) * k;
    if (!lightOn && lightInt.current < 0.005) lightInt.current = 0;
    const opacity = (lightInt.current / 6) * LIGHT_POOL_MAX_OPACITY;
    if (poolMat.current) poolMat.current.opacity = opacity;
    if (poolMesh.current) poolMesh.current.visible = opacity > 0.002;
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
      <mesh position={[px, 0.45, pz]} userData={{ dynamic: true, toneSkip: true }}>
        <boxGeometry args={horizontal ? [len, 0.55, 0.08] : [0.08, 0.55, len]} />
        <meshStandardMaterial ref={rad} color="#f1f5f9" emissive="#ff7a1a" emissiveIntensity={0} />
      </mesh>
    );
  }
  const people = Math.min(live?.people ?? 0, 4);
  const spots = [[-0.6, 0.4], [0.5, -0.5], [0.6, 0.6], [-0.5, -0.6]];
  return (
    <group userData={{ dynamic: true }}>
      {radiator}
      {win && (
        <OpenWindowEffect
          room={room}
          win={win}
          open={windowOpen}
          toneRef={toneRef}
          shadowDirtyRef={shadowDirtyRef}
        />
      )}
      <mesh
        ref={poolMesh}
        position={[cx, 0.022, cz]}
        rotation={[-Math.PI / 2, 0, 0]}
        scale={[room.w, room.h, 1]}
        geometry={LIGHT_POOL_GEO}
        visible={false}
        renderOrder={-1}
        raycast={NOOP_RAYCAST}
        userData={{ dynamic: true, toneSkip: true }}
      >
        <meshBasicMaterial
          ref={poolMat}
          map={lightPoolTex}
          transparent
          opacity={0}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
          depthTest
          toneMapped={false}
        />
      </mesh>
      {lightOn && (
        <mesh position={[cx, 2.45, cz]} geometry={LIGHT_BULB_GEO} userData={{ dynamic: true, toneSkip: true }}>
          <meshStandardMaterial color="#fff3c4" emissive="#ffd08a" emissiveIntensity={2} />
        </mesh>
      )}
      {Array.from({ length: people }, (_, i) => (
        <Person key={i} x={cx + spots[i][0] * Math.min(1, room.w / 3)} z={cz + spots[i][1] * Math.min(1, room.h / 3)}
          color={PEOPLE_COLORS[i]} />
      ))}
    </group>
  );
}

function GarageDoor({ open, shadowDirtyRef }: { open: boolean; shadowDirtyRef: { current: boolean } }) {
  const ref = useRef<THREE.Mesh>(null);
  useFrame((_, dt) => {
    const m = ref.current;
    if (!m) return;
    const target = open ? 0.12 : 1;
    const diff = target - m.scale.y;
    if (Math.abs(diff) > 0.001) {
      const k = 1 - Math.exp(-dt * 2.5);
      m.scale.y += diff * k;
      m.position.y = 2.4 - (2.4 * m.scale.y) / 2;
      shadowDirtyRef.current = true;
    } else if (m.scale.y !== target) {
      m.scale.y = target;
      m.position.y = 2.4 - (2.4 * target) / 2;
      shadowDirtyRef.current = true;
    }
  });
  return (
    <mesh ref={ref} position={[3, 1.2, 0]} castShadow userData={{ dynamic: true }}>
      <boxGeometry args={[4, 2.4, 0.08]} />
      <meshStandardMaterial color="#d6d3d1" roughness={0.6} />
    </mesh>
  );
}

function FrontDoor({ locked }: { locked: boolean }) {
  return (
    <group userData={{ dynamic: true }}>
      <mesh position={[11.7, 1.05, 0]} castShadow userData={{ dynamic: true }}>
        <boxGeometry args={[1.3, 2.1, 0.08]} />
        <meshStandardMaterial color="#5b3a24" roughness={0.6} />
      </mesh>
      <mesh position={[12.2, 1.05, -0.06]} userData={{ dynamic: true, toneSkip: true }}>
        <boxGeometry args={[0.08, 0.14, 0.04]} />
        <meshStandardMaterial color={locked ? "#22c55e" : "#f59e0b"} emissive={locked ? "#22c55e" : "#f59e0b"} emissiveIntensity={1.5} />
      </mesh>
    </group>
  );
}

function MovingCar({
  home,
  carZRef,
  shadowDirtyRef,
  onCarReady,
}: {
  home: boolean;
  carZRef: { current: number };
  shadowDirtyRef: { current: boolean };
  onCarReady: () => void;
}) {
  const ref = useRef<THREE.Group>(null);
  useFrame((_, dt) => {
    const g = ref.current;
    if (!g) return;
    const target = home ? 3.6 : -9;
    const diff = target - g.position.z;
    if (Math.abs(diff) > 1e-4) {
      g.position.z += Math.sign(diff) * Math.min(Math.abs(diff), dt * 3);
      shadowDirtyRef.current = true;
    }
    carZRef.current = g.position.z;
    g.visible = g.position.z > -6; // away: off the plot, hidden (also when the page loads with the car away)
  });
  return (
    <group ref={ref} position={[0, 0, home ? 3.6 : -9]} visible={home} userData={{ dynamic: true }}>
      <Car x={3} z={0} onModelReady={onCarReady} />
    </group>
  );
}

interface RoomTagProps {
  room: RoomSpec;
  tempText: string;
  status: "ok" | "warning" | "alert";
  heating: boolean;
  people: number;
  selected: boolean;
  visible: boolean;
  onSelect: (s: Selection) => void;
}

const RoomTag = memo(function RoomTag({
  room,
  tempText,
  status,
  heating,
  people,
  selected,
  visible,
  onSelect,
}: RoomTagProps) {
  return (
    <group visible={visible}>
      <Html
        position={[room.x + room.w / 2, WALL_HEIGHT + 0.45, room.y + room.h / 2]}
        center
        distanceFactor={16}
        zIndexRange={[10, 0]}
        style={visible ? undefined : HIDDEN_HTML_STYLE}
      >
        {visible ? (
          <button
            className={`room-tag ${status} ${selected ? "selected" : ""}`}
            onClick={(e) => { e.stopPropagation(); onSelect({ type: "room", id: room.id }); }}
          >
            <span className="name">{room.name}</span>
            {tempText && (
              <span className="vals">
                <b>{tempText}</b>
                {heating && <span title="radiator on">♨</span>}
                {people > 0 && <span title="people">{"👤".repeat(people)}</span>}
              </span>
            )}
          </button>
        ) : null}
      </Html>
    </group>
  );
}, (prev, next) =>
  prev.room.id === next.room.id &&
  prev.room.name === next.room.name &&
  prev.room.x === next.room.x &&
  prev.room.y === next.room.y &&
  prev.room.w === next.room.w &&
  prev.room.h === next.room.h &&
  prev.tempText === next.tempText &&
  prev.status === next.status &&
  prev.heating === next.heating &&
  prev.people === next.people &&
  prev.selected === next.selected &&
  prev.visible === next.visible
);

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
    <mesh ref={ref} rotation={[-Math.PI / 2, 0, 0]} userData={{ dynamic: true }}>
      <ringGeometry args={[0.32, 0.4, 40]} />
      <meshBasicMaterial ref={mat} color="#ef4444" transparent side={THREE.DoubleSide} depthWrite={false} toneMapped={false} />
    </mesh>
  );
}

function FollowPosition({
  targetRef,
  posRef,
}: {
  targetRef: { current: THREE.Group | null };
  posRef: { current: V3 };
}) {
  useLayoutEffect(() => {
    const g = targetRef.current;
    if (g) g.position.set(posRef.current[0], posRef.current[1], posRef.current[2]);
  }, [targetRef, posRef]);

  useFrame(() => {
    const g = targetRef.current;
    if (!g) return;
    const p = posRef.current;
    if (g.position.x !== p[0] || g.position.y !== p[1] || g.position.z !== p[2]) {
      g.position.set(p[0], p[1], p[2]);
    }
  });
  return null;
}

interface DevicePinProps {
  spec: DeviceSpec;
  position: V3;
  dynamicPosRef?: { current: V3 };
  active: boolean;
  online: boolean;
  threat: boolean;
  selected: boolean;
  dimmed: boolean;
  blockedHighlight: boolean;
  visible: boolean;
  summaryText: string;
  onSelect: (s: Selection) => void;
}

const DevicePin = memo(function DevicePin({
  spec,
  position,
  dynamicPosRef,
  active,
  online,
  threat,
  selected,
  dimmed,
  blockedHighlight,
  visible,
  summaryText,
  onSelect,
}: DevicePinProps) {
  const groupRef = useRef<THREE.Group>(null);
  const isDim = visible && dimmed;
  const alertColor = threat || blockedHighlight ? "#ef4444" : ZONE_COLOR[spec.zone];
  const emissiveIntensity = isDim ? 0.2 : threat ? 3 : blockedHighlight ? 2.6 : active ? 2.2 : 0.6;
  const radius = selected ? 0.13 : blockedHighlight ? 0.115 : 0.09;

  return (
    <group ref={groupRef} position={dynamicPosRef ? undefined : position} visible={visible} userData={{ dynamic: true }}>
      {dynamicPosRef && <FollowPosition targetRef={groupRef} posRef={dynamicPosRef} />}
      <mesh geometry={PIN_SPHERE_GEO} scale={radius} userData={{ dynamic: true }}>
        <meshStandardMaterial
          key={isDim ? "dim" : "lit"}
          color={alertColor}
          emissive={alertColor}
          emissiveIntensity={emissiveIntensity}
          transparent={isDim}
          opacity={isDim ? 0.3 : 1}
        />
      </mesh>
      {visible && threat && <ThreatRing />}
      <Html
        position={[0, 0.42, 0]}
        center
        distanceFactor={13}
        zIndexRange={[20, 11]}
        style={visible ? undefined : HIDDEN_HTML_STYLE}
      >
        {visible ? (
          <button
            className={`pin ${active ? "active" : ""} ${selected ? "selected" : ""} ${!online ? "offline" : ""} ${threat ? "threat" : ""} ${dimmed ? "dimmed" : ""} ${blockedHighlight ? "blocked-hit" : ""}`}
            style={{ borderColor: blockedHighlight ? "#ef4444" : ZONE_COLOR[spec.zone] }}
            title={`${spec.name}: ${summaryText}`}
            onClick={(e) => { e.stopPropagation(); onSelect({ type: "device", id: spec.id }); }}
          >
            {ICONS[spec.kind] ?? "•"}
          </button>
        ) : null}
      </Html>
    </group>
  );
}, (prev, next) =>
  prev.spec.id === next.spec.id &&
  prev.spec.name === next.spec.name &&
  prev.spec.kind === next.spec.kind &&
  prev.spec.zone === next.spec.zone &&
  prev.position[0] === next.position[0] &&
  prev.position[1] === next.position[1] &&
  prev.position[2] === next.position[2] &&
  prev.dynamicPosRef === next.dynamicPosRef &&
  prev.active === next.active &&
  prev.online === next.online &&
  prev.threat === next.threat &&
  prev.selected === next.selected &&
  prev.dimmed === next.dimmed &&
  prev.blockedHighlight === next.blockedHighlight &&
  prev.visible === next.visible &&
  prev.summaryText === next.summaryText
);
