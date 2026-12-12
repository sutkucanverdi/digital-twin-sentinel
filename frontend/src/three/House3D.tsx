import { CameraControls, Environment, Html, PerformanceMonitor } from "@react-three/drei";
import { Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import {
  devicePinState,
  isActive,
  PIN_STATE_COLOR,
  type PinHealthState,
  summary,
  ZONE_COLOR,
} from "../devices";
import { DeviceIcon } from "../components/DeviceIcon";
import { type PinCardItem, type PinCardTarget, PinHoverCard } from "../components/PinHoverCard";
import { fmtPower, fmtSignedPower, humidityColor, powerColor, residualColor, temperatureColor } from "../format";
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
const _projVec = new THREE.Vector3();
const _camTarget = new THREE.Vector3();

const PIN_SEVERITY_RANK: Record<PinHealthState, number> = {
  attack: 5,
  alert: 4,
  warning: 3,
  active: 2,
  ok: 1,
  offline: 0,
};

const CLUSTER_RADIUS_PX = 36;
const PIN_BASE_RADIUS_PX = 16;
const PIN_TAG_CLEARANCE_PX = 7;
const PIN_MIN_DIST_PX = 34;
const PIN_MAX_NUDGE_PX = 96;
const TAG_PAD_PX = 6;

const ROOM_NUDGES: readonly [number, number][] = [
  [0, 0],
  [0, -24],
  [0, 24],
  [0, -40],
  [0, 40],
  [-44, 0],
  [44, 0],
  [-42, -22],
  [42, -22],
  [-42, 22],
  [42, 22],
  [0, -58],
  [0, 58],
  [-66, -16],
  [66, -16],
  [-66, 16],
  [66, 16],
  [-68, -38],
  [68, -38],
  [-68, 38],
  [68, 38],
  [0, -78],
  [0, 78],
  [-92, 0],
  [92, 0],
];

const ROOM_EXTENDED_NUDGES: readonly [number, number][] = [
  [-92, -36],
  [92, -36],
  [-92, 36],
  [92, 36],
  [0, -100],
  [0, 100],
  [-118, 0],
  [118, 0],
  [-118, -48],
  [118, -48],
  [-118, 48],
  [118, 48],
  [0, -124],
  [0, 124],
  [-144, 0],
  [144, 0],
];

// Radial fallback directions for nudging pins around tags (preferring above & right).
const PIN_RING_DIRS: readonly [number, number][] = [
  [0, -1],
  [0.707, -0.707],
  [1, 0],
  [0.924, -0.383],
  [0.383, -0.924],
  [-0.707, -0.707],
  [0.707, 0.707],
  [-1, 0],
  [0, 1],
  [-0.707, 0.707],
  [-0.383, -0.924],
  [0.924, 0.383],
];

interface RoomLabelLayout {
  dx: number;
  dy: number;
  hidden: boolean;
}

interface PinNudge {
  dx: number;
  dy: number;
}

interface ScreenLayoutState {
  /** Representative deviceId -> ordered list of clustered deviceIds (length >= 2). */
  clusters: Record<string, string[]>;
  /** DeviceIds hidden because they are folded into another pin's cluster. */
  clusteredHidden: Record<string, true>;
  /** Screen-space nudge (px) applied to pins that would otherwise overlap a room tag. */
  pinNudges: Record<string, PinNudge>;
  /** Per-room nudge & overlap occlusion. */
  roomLayouts: Record<string, RoomLabelLayout>;
  sig: string;
}

const EMPTY_LAYOUT: ScreenLayoutState = {
  clusters: {},
  clusteredHidden: {},
  pinNudges: {},
  roomLayouts: {},
  sig: "",
};

interface PinCardAnchor {
  x: number;
  y: number;
  pinned: boolean;
  deviceIds: string[];
}

function roomLabelValue(overlay: Overlay, mode: WorkMode, live?: RoomLive): { text: string; kind: Overlay } {
  if (!live) return { text: "", kind: "model" };
  const effective: Overlay = mode === "network" ? "model" : overlay;
  if (effective === "humidity") return { text: `${Math.round(live.humidity)}%`, kind: "humidity" };
  if (effective === "power") return { text: fmtPower(live.power_w), kind: "power" };
  if (effective === "residual") return { text: fmtSignedPower(live.q_dist_w), kind: "residual" };
  return { text: `${live.temperature.toFixed(1)}°C`, kind: effective };
}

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
  drawerOpen?: boolean;
}

export function House3D(props: Props) {
  const [dpr, setDpr] = useState<[number, number]>([1, 1.5]);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [cardAnchor, setCardAnchor] = useState<PinCardAnchor | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const [wrapSize, setWrapSize] = useState({ w: 1280, h: 800 });

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => {
      setWrapSize({ w: el.clientWidth || window.innerWidth, h: el.clientHeight || window.innerHeight });
    };
    measure();
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current != null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => clearHideTimer(), [clearHideTimer]);

  // Close hover/cluster card on Escape (both hovered and pinned).
  useEffect(() => {
    if (!cardAnchor) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopImmediatePropagation();
        clearHideTimer();
        setCardAnchor(null);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [cardAnchor, clearHideTimer]);

  // Close hover/cluster card when clicking anywhere outside the card or a device pin
  // (including room tags, empty space, plinth, walls, or HUD controls).
  useEffect(() => {
    if (!cardAnchor) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.closest(".pin-card") || target.closest(".pin"))) return;
      clearHideTimer();
      setCardAnchor(null);
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [cardAnchor, clearHideTimer]);

  // Dismiss any open hover/cluster card on view, mode, selection, filter, layer or viewport changes.
  useEffect(() => {
    clearHideTimer();
    setCardAnchor(null);
  }, [
    clearHideTimer,
    props.view,
    props.mode,
    props.selected,
    props.focusKey,
    props.zoneFilter,
    props.overlay,
    props.allPins,
    props.layers.devices,
    wrapSize.w,
    wrapSize.h,
  ]);

  const handlePinHover = useCallback((anchor: PinCardAnchor) => {
    clearHideTimer();
    setCardAnchor((prev) => {
      if (prev?.pinned && !anchor.pinned) return prev;
      if (
        prev?.pinned &&
        anchor.pinned &&
        prev.deviceIds.length === anchor.deviceIds.length &&
        prev.deviceIds.every((id, idx) => id === anchor.deviceIds[idx])
      ) {
        return null;
      }
      return anchor;
    });
  }, [clearHideTimer]);

  const handlePinLeave = useCallback(() => {
    clearHideTimer();
    hideTimerRef.current = window.setTimeout(() => {
      setCardAnchor((prev) => (prev?.pinned ? prev : null));
    }, 180);
  }, [clearHideTimer]);

  const handleCardClose = useCallback(() => {
    clearHideTimer();
    setCardAnchor(null);
  }, [clearHideTimer]);

  const handlePickFromCard = useCallback((id: string) => {
    clearHideTimer();
    setCardAnchor(null);
    props.onSelect({ type: "device", id });
  }, [clearHideTimer, props]);

  // Build live PinCardTarget from the hovered/pinned device IDs and latest snapshot.
  const cardTarget = useMemo<PinCardTarget | null>(() => {
    if (!cardAnchor || cardAnchor.deviceIds.length === 0) return null;
    const { house, snapshot, mode = "home", zoneFilter = "all" } = props;
    const roomById = Object.fromEntries(house.rooms.map((r) => [r.id, r.name]));
    const zoneById = Object.fromEntries(house.network.zones.map((z) => [z.id, z.name]));
    const devById = Object.fromEntries(house.devices.map((d) => [d.id, d]));

    const threatByDev = new Map<string, string>();
    for (const t of snapshot?.security?.active ?? []) {
      if (t.resolved_at == null && t.device && !threatByDev.has(t.device)) {
        threatByDev.set(t.device, t.title);
      }
    }
    const alertByDev = new Map<string, { severity: "warning" | "critical"; title: string }>();
    for (const a of snapshot?.alerts ?? []) {
      if (a.resolved_at == null && a.device) {
        const prev = alertByDev.get(a.device);
        if (!prev || a.severity === "critical") {
          alertByDev.set(a.device, { severity: a.severity, title: a.title });
        }
      }
    }
    const attackSet = new Set<string>();
    for (const kind of snapshot?.faults?.network ?? []) {
      const dev = house.attacks[kind]?.device;
      if (dev) attackSet.add(dev);
    }
    const deniedSet = new Set<string>();
    if (mode === "network" && zoneFilter === "blocked") {
      for (const f of snapshot?.network?.flows ?? []) {
        if (f.action === "deny") {
          deniedSet.add(f.src);
          deniedSet.add(f.dst);
        }
      }
    }

    const items: PinCardItem[] = [];
    for (const id of cardAnchor.deviceIds) {
      const spec = devById[id];
      if (!spec) continue;
      const st = snapshot?.devices[id];
      const threatTitle = threatByDev.get(id);
      const alertInfo = alertByDev.get(id);
      const health = devicePinState(spec, st, {
        threat: Boolean(threatTitle),
        attack: attackSet.has(id),
        alertSeverity: alertInfo?.severity ?? null,
        blockedHit: deniedSet.has(id),
      });
      const stateLine = threatTitle ?? alertInfo?.title ?? summary(spec, st);
      items.push({
        id: spec.id,
        name: spec.name,
        kind: spec.kind,
        roomName: spec.room ? (roomById[spec.room] ?? spec.room) : "Outdoors",
        zone: spec.zone,
        zoneName: zoneById[spec.zone] ?? spec.zone,
        stateLine,
        health,
      });
    }
    if (!items.length) return null;
    return { x: cardAnchor.x, y: cardAnchor.y, pinned: cardAnchor.pinned, items };
  }, [cardAnchor, props]);

  return (
    <div ref={wrapRef} className="house-3d-wrap">
      <Canvas
        shadows
        camera={{ position: [25, 21, 27], fov: 38, near: 0.5, far: 300 }}
        dpr={dpr}
        gl={{ powerPreference: "high-performance", antialias: true }}
        onPointerMissed={() => {
          setCardAnchor(null);
          props.onSelect(null);
        }}
      >
        <PerformanceMonitor
          onDecline={() => setDpr([1, 1])}
          onIncline={() => setDpr([1, 1.5])}
        />
        <Scene
          {...props}
          wrapRef={wrapRef}
          cardOpen={cardAnchor !== null}
          onPinHover={handlePinHover}
          onPinLeave={handlePinLeave}
          onCardClose={handleCardClose}
        />
        {PERF_ENABLED && <PerfProbe />}
      </Canvas>
      <PinHoverCard
        target={cardTarget}
        containerWidth={wrapSize.w}
        containerHeight={wrapSize.h}
        rightInset={props.drawerOpen && wrapSize.w > 1120 ? (wrapSize.w <= 1360 ? 420 : 480) : 0}
        showZone={props.mode === "network"}
        onSelectDevice={handlePickFromCard}
        onClose={handleCardClose}
        onMouseEnterCard={clearHideTimer}
        onMouseLeaveCard={handlePinLeave}
      />
    </div>
  );
}

interface SceneProps extends Props {
  wrapRef: { current: HTMLDivElement | null };
  cardOpen: boolean;
  onPinHover: (anchor: PinCardAnchor) => void;
  onPinLeave: () => void;
  onCardClose: () => void;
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
  wrapRef,
  cardOpen,
  onPinHover,
  onPinLeave,
  onCardClose,
}: SceneProps) {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);
  const offsets = useRef<V3[]>(FLOOR_TARGETS[view].map((v) => [...v] as V3));
  const groups = [useRef<THREE.Group>(null), useRef<THREE.Group>(null)];
  const archRefs = [useRef<THREE.Group>(null), useRef<THREE.Group>(null)];
  const plinthRef = useRef<THREE.Group>(null);
  const controls = useRef<CameraControls>(null);
  const [upperVisible, setUpperVisible] = useState(view !== "ground");
  const [screenLayout, setScreenLayout] = useState<ScreenLayoutState>(EMPTY_LAYOUT);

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

  // Stabilise callbacks so memoised labels/pins never re-render due to inline callbacks.
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const stableOnSelect = useCallback((s: Selection | null) => {
    onSelectRef.current(s);
  }, []);

  const onPinHoverRef = useRef(onPinHover);
  onPinHoverRef.current = onPinHover;
  const stableOnPinHover = useCallback((anchor: PinCardAnchor) => {
    onPinHoverRef.current(anchor);
  }, []);

  const onPinLeaveRef = useRef(onPinLeave);
  onPinLeaveRef.current = onPinLeave;
  const stableOnPinLeave = useCallback(() => {
    onPinLeaveRef.current();
  }, []);

  const onCardCloseRef = useRef(onCardClose);
  onCardCloseRef.current = onCardClose;
  const stableOnCardClose = useCallback(() => {
    onCardCloseRef.current();
  }, []);

  // Track open hover/cluster card so camera drag, zoom, or fly immediately dismisses it.
  const cardOpenRef = useRef(cardOpen);
  cardOpenRef.current = cardOpen;
  const cardCamSnapRef = useRef({
    active: false,
    pos: new THREE.Vector3(),
    quat: new THREE.Quaternion(),
  });

  useEffect(() => {
    const c = controls.current;
    if (!c) return;
    const onControlStart = () => {
      if (cardOpenRef.current) stableOnCardClose();
    };
    c.addEventListener("controlstart", onControlStart);
    return () => {
      c.removeEventListener("controlstart", onControlStart);
    };
  }, [stableOnCardClose]);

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

  // Throttled screen-space layout state refs (no per-frame React state).
  const lastScaleRef = useRef({ pin: -1, tag: -1 });
  const lastLayoutCheckRef = useRef({ time: -Infinity, inputKey: "", resultSig: "" });
  const layoutContextRef = useRef<{
    pinHealth: Map<string, PinHealthState>;
    pinVisible: Map<string, boolean>;
    pinVisibleSig: string;
    roomStatusSig: string;
    roomsLive: Record<string, RoomLive>;
    selected: Selection | null;
    layers: Layers;
    view: FloorView;
    overlay: Overlay;
    mode: WorkMode;
    upperVisible: boolean;
  }>({
    pinHealth: new Map(),
    pinVisible: new Map(),
    pinVisibleSig: "",
    roomStatusSig: "",
    roomsLive: {},
    selected: null,
    layers,
    view,
    overlay,
    mode,
    upperVisible,
  });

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

    // Clamp pin & room-label on-screen scale via CSS custom properties (no React state).
    let camDist = 33.5;
    if (controls.current) {
      controls.current.getTarget(_camTarget);
      camDist = camera.position.distanceTo(_camTarget);
    } else {
      camDist = camera.position.distanceTo(_camTarget.set(9, 0.8, 5.5));
    }
    const pinScale = Math.round(THREE.MathUtils.clamp(1 + (33.5 - camDist) * 0.0085, 0.88, 1.16) * 50) / 50;
    const tagScale = Math.round(THREE.MathUtils.clamp(1 + (33.5 - camDist) * 0.007, 0.88, 1.14) * 50) / 50;
    if (wrapRef.current && (pinScale !== lastScaleRef.current.pin || tagScale !== lastScaleRef.current.tag)) {
      lastScaleRef.current.pin = pinScale;
      lastScaleRef.current.tag = tagScale;
      wrapRef.current.style.setProperty("--pin-scale", String(pinScale));
      wrapRef.current.style.setProperty("--tag-scale", String(tagScale));
    }

    // Close any open hover/cluster card as soon as the camera moves or flies.
    if (cardOpenRef.current) {
      const snap = cardCamSnapRef.current;
      if (!snap.active) {
        snap.pos.copy(camera.position);
        snap.quat.copy(camera.quaternion);
        snap.active = true;
      } else if (
        camera.position.distanceToSquared(snap.pos) > 0.0025 ||
        Math.abs(camera.quaternion.dot(snap.quat)) < 0.999985
      ) {
        snap.active = false;
        stableOnCardClose();
      }
    } else if (cardCamSnapRef.current.active) {
      cardCamSnapRef.current.active = false;
    }

    // Throttled screen-space decluttering:
    // 1. Place room tags first with strict non-overlap.
    // 2. Cluster pins, nudge any pin overlapping a room tag outside its box, or merge into nearest cluster.
    const lc = layoutContextRef.current;
    const camKey = [
      Math.round(camera.position.x * 5),
      Math.round(camera.position.y * 5),
      Math.round(camera.position.z * 5),
      Math.round(camera.quaternion.x * 50),
      Math.round(camera.quaternion.y * 50),
      Math.round(camera.quaternion.z * 50),
      size.width,
      size.height,
      Math.round(offsets.current[1][1] * 4),
      Math.round(offsets.current[1][2] * 4),
      Math.round(vacuumPosRef.current[0] * 2),
      Math.round(vacuumPosRef.current[2] * 2),
      lc.pinVisibleSig,
      lc.roomStatusSig,
      lc.layers.devices ? 1 : 0,
      lc.layers.labels ? 1 : 0,
      lc.view,
      lc.overlay,
      lc.mode,
      lc.selected ? `${lc.selected.type}:${lc.selected.id}` : "",
    ].join("|");

    const check = lastLayoutCheckRef.current;
    const needInitial = check.time === -Infinity;
    if (needInitial || (camKey !== check.inputKey && now - check.time >= 0.15)) {
      check.time = now;
      check.inputKey = camKey;

      const clusters: Record<string, string[]> = {};
      const clusteredHidden: Record<string, true> = {};
      const pinNudges: Record<string, PinNudge> = {};
      const roomLayouts: Record<string, RoomLabelLayout> = {};
      const w = size.width;
      const h = size.height;

      const placedTags: { x1: number; y1: number; x2: number; y2: number }[] = [];

      // 1. Room label placement (priority over device pins; tags must never overlap each other).
      if (lc.layers.labels && w > 0 && h > 0) {
        const roomPts: {
          id: string;
          sx: number;
          sy: number;
          bw: number;
          bh: number;
          prio: number;
          mustShow: boolean;
        }[] = [];
        for (let i = 0; i < house.rooms.length; i++) {
          const r = house.rooms[i];
          const floorVis = r.floor === 0 ? lc.view !== "upper" : lc.upperVisible;
          if (!floorVis) continue;
          const off = offsets.current[r.floor];
          _projVec
            .set(r.x + r.w / 2 + off[0], WALL_HEIGHT + 0.45 + off[1], r.y + r.h / 2 + off[2])
            .project(camera);
          if (_projVec.z > 1) continue;
          const sx = (_projVec.x * 0.5 + 0.5) * w;
          const sy = (-_projVec.y * 0.5 + 0.5) * h;
          const live = lc.roomsLive[r.id];
          const status = live?.status ?? "ok";
          const isSel = lc.selected?.type === "room" && lc.selected.id === r.id;
          const prio =
            (isSel ? 1000 : 0) +
            (status === "alert" ? 500 : status === "warning" ? 250 : 0) +
            r.area_m2;
          const val = roomLabelValue(lc.overlay, lc.mode, live);
          const people = Math.min(live?.people ?? 0, 4);
          const nameW = r.name.length * 7.8 + 42;
          const valW = val.text
            ? val.text.length * 8.4 + (live?.heating ? 22 : 0) + (people > 0 ? 28 : 0) + 28
            : 0;
          const bw = Math.max(100, nameW, valW) * tagScale;
          const bh = (val.text ? 52 : 32) * tagScale;
          roomPts.push({ id: r.id, sx, sy, bw, bh, prio, mustShow: isSel || status !== "ok" });
        }
        roomPts.sort((a, b) => (b.prio - a.prio) || a.id.localeCompare(b.id));

        const tagOverlaps = (x1: number, y1: number, x2: number, y2: number): boolean => {
          for (let p = 0; p < placedTags.length; p++) {
            const b = placedTags[p];
            if (
              x1 < b.x2 + TAG_PAD_PX &&
              x2 > b.x1 - TAG_PAD_PX &&
              y1 < b.y2 + TAG_PAD_PX &&
              y2 > b.y1 - TAG_PAD_PX
            ) {
              return true;
            }
          }
          return false;
        };

        const findTagSpot = (
          item: (typeof roomPts)[number],
          offsetsList: readonly [number, number][],
        ): [number, number] | null => {
          let fallbackOutOfView: [number, number] | null = null;
          for (let n = 0; n < offsetsList.length; n++) {
            const [ndx, ndy] = offsetsList[n];
            const cx = item.sx + ndx;
            const cy = item.sy + ndy;
            const x1 = cx - item.bw / 2;
            const y1 = cy - item.bh / 2;
            const x2 = cx + item.bw / 2;
            const y2 = cy + item.bh / 2;
            if (tagOverlaps(x1, y1, x2, y2)) continue;
            if (x1 >= 6 && x2 <= w - 6 && y1 >= 64 && y2 <= h - 16) {
              return [ndx, ndy];
            }
            if (!fallbackOutOfView) fallbackOutOfView = [ndx, ndy];
          }
          return fallbackOutOfView;
        };

        for (let i = 0; i < roomPts.length; i++) {
          const item = roomPts[i];
          let chosen = findTagSpot(item, ROOM_NUDGES);
          if (!chosen && item.mustShow) {
            chosen = findTagSpot(item, ROOM_EXTENDED_NUDGES);
          }
          if (chosen) {
            const cx = item.sx + chosen[0];
            const cy = item.sy + chosen[1];
            roomLayouts[item.id] = { dx: chosen[0], dy: chosen[1], hidden: false };
            placedTags.push({
              x1: cx - item.bw / 2,
              y1: cy - item.bh / 2,
              x2: cx + item.bw / 2,
              y2: cy + item.bh / 2,
            });
          } else {
            roomLayouts[item.id] = { dx: 0, dy: 0, hidden: true };
          }
        }
      }

      // 2. Device pin clustering + room-tag avoidance (nudge outside tag box or join nearest cluster).
      if (lc.layers.devices && w > 0 && h > 0) {
        const radiusPx = CLUSTER_RADIUS_PX * pinScale;
        const radiusSq = radiusPx * radiusPx;
        const pinGroups: {
          id: string;
          floor: number;
          sx: number;
          sy: number;
          prio: number;
          members: string[];
        }[] = [];

        for (let floor = 0; floor < 2; floor++) {
          const floorVis = floor === 0 ? lc.view !== "upper" : lc.upperVisible;
          if (!floorVis) continue;
          const off = offsets.current[floor];
          const pts: { id: string; sx: number; sy: number; prio: number }[] = [];
          const list = pinDevicesByFloor[floor];
          for (let i = 0; i < list.length; i++) {
            const { spec, position } = list[i];
            if (!lc.pinVisible.get(spec.id)) continue;
            const p = spec.kind === "vacuum" ? vacuumPosRef.current : position;
            _projVec.set(p[0] + off[0], p[1] + off[1] + 0.42, p[2] + off[2]).project(camera);
            if (_projVec.z > 1) continue;
            const sx = (_projVec.x * 0.5 + 0.5) * w;
            const sy = (-_projVec.y * 0.5 + 0.5) * h;
            const isSel = lc.selected?.type === "device" && lc.selected.id === spec.id;
            const health = lc.pinHealth.get(spec.id) ?? "ok";
            const prio = (isSel ? 100 : 0) + PIN_SEVERITY_RANK[health] * 10;
            pts.push({ id: spec.id, sx, sy, prio });
          }
          pts.sort((a, b) => (b.prio - a.prio) || a.id.localeCompare(b.id));
          const used = new Uint8Array(pts.length);
          for (let i = 0; i < pts.length; i++) {
            if (used[i]) continue;
            used[i] = 1;
            const anchor = pts[i];
            const members = [anchor.id];
            for (let j = i + 1; j < pts.length; j++) {
              if (used[j]) continue;
              const dx = pts[j].sx - anchor.sx;
              const dy = pts[j].sy - anchor.sy;
              if (dx * dx + dy * dy <= radiusSq) {
                used[j] = 1;
                members.push(pts[j].id);
                clusteredHidden[pts[j].id] = true;
              }
            }
            pinGroups.push({
              id: anchor.id,
              floor,
              sx: anchor.sx,
              sy: anchor.sy,
              prio: anchor.prio,
              members,
            });
          }
        }

        // Resolve overlaps with room tags and already-placed pins in priority order.
        pinGroups.sort((a, b) => (b.prio - a.prio) || a.id.localeCompare(b.id));
        const tagMargin = (PIN_BASE_RADIUS_PX + PIN_TAG_CLEARANCE_PX) * pinScale;
        const pinMinDist = PIN_MIN_DIST_PX * pinScale;
        const pinMinDistSq = pinMinDist * pinMinDist;
        const maxNudge = PIN_MAX_NUDGE_PX * pinScale;
        const placedPins: { id: string; floor: number; px: number; py: number; members: string[] }[] = [];

        const hitTagAt = (px: number, py: number) => {
          for (let t = 0; t < placedTags.length; t++) {
            const tag = placedTags[t];
            if (
              px > tag.x1 - tagMargin &&
              px < tag.x2 + tagMargin &&
              py > tag.y1 - tagMargin &&
              py < tag.y2 + tagMargin
            ) {
              return tag;
            }
          }
          return null;
        };

        const hitPinAt = (px: number, py: number): boolean => {
          for (let p = 0; p < placedPins.length; p++) {
            const other = placedPins[p];
            const dx = px - other.px;
            const dy = py - other.py;
            if (dx * dx + dy * dy < pinMinDistSq) return true;
          }
          return false;
        };

        const inViewport = (px: number, py: number): boolean =>
          px >= 18 && px <= w - 18 && py >= 66 && py <= h - 18;

        const findBestPinSpot = (
          sx: number,
          sy: number,
          blockingTag: { x1: number; y1: number; x2: number; y2: number } | null,
          maxDist: number,
          requireViewport: boolean,
        ): [number, number] | null => {
          const cands: [number, number][] = [];
          const step = pinMinDist;
          if (blockingTag) {
            const fx1 = blockingTag.x1 - tagMargin - 1;
            const fx2 = blockingTag.x2 + tagMargin + 1;
            const fy1 = blockingTag.y1 - tagMargin - 1;
            const fy2 = blockingTag.y2 + tagMargin + 1;
            const cx = Math.max(fx1, Math.min(fx2, sx));
            const cy = Math.max(fy1, Math.min(fy2, sy));
            // Prefer just above or to the right of the tag, then left/below & corners.
            cands.push(
              [cx, fy1],
              [cx + step, fy1],
              [cx - step, fy1],
              [fx2, fy1],
              [fx2, cy],
              [fx2, cy - step],
              [fx2, cy + step],
              [fx1, fy1],
              [fx1, cy],
              [fx1, cy - step],
              [fx1, cy + step],
              [cx, fy2],
              [cx + step, fy2],
              [cx - step, fy2],
              [fx2, fy2],
              [fx1, fy2],
              // Second row just outside in case another pin already took the closest edge slot.
              [cx, fy1 - step],
              [fx2 + step, cy],
              [fx2 + step * 0.75, fy1 - step * 0.6],
              [fx1 - step, cy],
              [cx, fy2 + step],
            );
          }

          const radii = [28, 46, 66, 86];
          for (let ri = 0; ri < radii.length; ri++) {
            const r = radii[ri] * pinScale;
            if (r > maxDist) break;
            for (let di = 0; di < PIN_RING_DIRS.length; di++) {
              const [ux, uy] = PIN_RING_DIRS[di];
              cands.push([sx + ux * r, sy + uy * r]);
            }
          }

          let bestX = 0;
          let bestY = 0;
          let bestScore = Infinity;
          for (let ci = 0; ci < cands.length; ci++) {
            const [px, py] = cands[ci];
            const dx = px - sx;
            const dy = py - sy;
            const dist = Math.hypot(dx, dy);
            if (dist > maxDist) continue;
            if (requireViewport && !inViewport(px, py)) continue;
            if (hitTagAt(px, py) !== null) continue;
            if (hitPinAt(px, py)) continue;
            // Small offset first; gentle preference for above (dy <= 0) and right (dx >= 0).
            const score = dist + (dy > 4 ? 14 : 0) + (dx < -4 ? 7 : 0);
            if (score < bestScore) {
              bestScore = score;
              bestX = px;
              bestY = py;
            }
          }
          return bestScore < Infinity ? [bestX, bestY] : null;
        };

        for (let i = 0; i < pinGroups.length; i++) {
          const g = pinGroups[i];
          const blockingTag = hitTagAt(g.sx, g.sy);
          const blockingPin = hitPinAt(g.sx, g.sy);
          if (!blockingTag && !blockingPin) {
            placedPins.push({ id: g.id, floor: g.floor, px: g.sx, py: g.sy, members: g.members });
            continue;
          }

          const spot = findBestPinSpot(g.sx, g.sy, blockingTag, maxNudge, true);
          if (spot) {
            const ndx = Math.round(spot[0] - g.sx);
            const ndy = Math.round(spot[1] - g.sy);
            if (ndx !== 0 || ndy !== 0) {
              pinNudges[g.id] = { dx: ndx, dy: ndy };
            }
            placedPins.push({ id: g.id, floor: g.floor, px: g.sx + ndx, py: g.sy + ndy, members: g.members });
            continue;
          }

          // Could not fit cleanly outside the tag within maxNudge: join the nearest cluster on the same floor.
          let nearest: (typeof placedPins)[number] | null = null;
          let nearestDistSq = Infinity;
          for (let p = 0; p < placedPins.length; p++) {
            const cand = placedPins[p];
            if (cand.floor !== g.floor) continue;
            const dx = cand.px - g.sx;
            const dy = cand.py - g.sy;
            const dSq = dx * dx + dy * dy;
            if (dSq < nearestDistSq) {
              nearestDistSq = dSq;
              nearest = cand;
            }
          }

          if (nearest) {
            for (let m = 0; m < g.members.length; m++) {
              nearest.members.push(g.members[m]);
              clusteredHidden[g.members[m]] = true;
            }
            continue;
          }

          // Fallback if this is the very first pin on its floor: allow wider nudge so it never covers a tag.
          const wideSpot = findBestPinSpot(g.sx, g.sy, blockingTag, maxNudge * 2.2, false);
          if (wideSpot) {
            const ndx = Math.round(wideSpot[0] - g.sx);
            const ndy = Math.round(wideSpot[1] - g.sy);
            if (ndx !== 0 || ndy !== 0) pinNudges[g.id] = { dx: ndx, dy: ndy };
            placedPins.push({ id: g.id, floor: g.floor, px: g.sx + ndx, py: g.sy + ndy, members: g.members });
          } else {
            placedPins.push({ id: g.id, floor: g.floor, px: g.sx, py: g.sy, members: g.members });
          }
        }

        for (let p = 0; p < placedPins.length; p++) {
          const item = placedPins[p];
          if (item.members.length > 1) {
            clusters[item.id] = item.members;
          }
        }
      }

      const cSig = Object.entries(clusters)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}:${v.join(",")}`)
        .join(";");
      const nSig = Object.entries(pinNudges)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}:${v.dx},${v.dy}`)
        .join(";");
      const rSig = Object.entries(roomLayouts)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}:${v.dx},${v.dy},${v.hidden ? 1 : 0}`)
        .join(";");
      const resultSig = `${cSig}#${nSig}#${rSig}`;
      if (resultSig !== check.resultSig) {
        check.resultSig = resultSig;
        if (cardOpenRef.current) stableOnCardClose();
        setScreenLayout({ clusters, clusteredHidden, pinNudges, roomLayouts, sig: resultSig });
      }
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

  // Devices with active alerts or security threats (plus highest alert severity per device).
  const { alertDevices, alertSeverityByDevice } = useMemo(() => {
    const set = new Set<string>();
    const sev = new Map<string, "warning" | "critical">();
    for (const a of snapshot?.alerts ?? []) {
      if (a.resolved_at == null && a.device) {
        set.add(a.device);
        const prev = sev.get(a.device);
        if (!prev || a.severity === "critical") sev.set(a.device, a.severity);
      }
    }
    for (const t of snapshot?.security?.active ?? []) {
      if (t.resolved_at == null && t.device) {
        set.add(t.device);
        sev.set(t.device, "critical");
      }
    }
    return { alertDevices: set, alertSeverityByDevice: sev };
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

  // Precompute per-device pin visibility & health for both rendering and screen-space clustering.
  const pinHealthMap = new Map<string, PinHealthState>();
  const pinVisibleMap = new Map<string, boolean>();
  let pinVisibleSig = "";
  for (let floor = 0; floor < 2; floor++) {
    const floorShown = showFloor(floor);
    for (const { spec: d } of pinDevicesByFloor[floor]) {
      const vis = layers.devices && floorShown && shouldShowPin(d);
      const st = devicesOn[d.id];
      const blockedHit = mode === "network" && effectiveZoneFilter === "blocked" && deniedDevices.has(d.id);
      const health = devicePinState(d, st, {
        threat: threatDevices.has(d.id),
        attack: attackDevices.has(d.id),
        alertSeverity: alertSeverityByDevice.get(d.id) ?? null,
        blockedHit,
      });
      pinHealthMap.set(d.id, health);
      pinVisibleMap.set(d.id, vis);
      if (vis) pinVisibleSig += `${d.id}:${health[0]},`;
    }
  }
  let roomStatusSig = "";
  for (const r of house.rooms) {
    const rl = snapshot?.rooms[r.id];
    roomStatusSig += `${rl ? rl.status[0] : "-"}${rl?.heating ? 1 : 0}${(rl?.people ?? 0) > 0 ? 1 : 0}`;
  }
  layoutContextRef.current = {
    pinHealth: pinHealthMap,
    pinVisible: pinVisibleMap,
    pinVisibleSig,
    roomStatusSig,
    roomsLive: snapshot?.rooms ?? {},
    selected,
    layers,
    view,
    overlay,
    mode,
    upperVisible,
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
                onCardClose={stableOnCardClose}
                blink={blink}
                labels={layers.labels && floorShown}
                dimmed={floor === 0 && view === "upper"}
                mode={mode}
                toneRef={toneRef}
                roomZones={roomZones}
                roomLayouts={screenLayout.roomLayouts}
                zoneFilter={effectiveZoneFilter}
                shadowDirtyRef={shadowDirtyRef}
                vacuumPosRef={vacuumPosRef}
                onStaticMerged={handleStaticMerged}
              />
            </group>
            {pinDevicesByFloor[floor].map(({ spec: d, position }) => {
              const visible = pinVisibleMap.get(d.id) ?? false;
              const st = devicesOn[d.id];
              const isSel = selected?.type === "device" && selected.id === d.id;
              const blockedHit = mode === "network" && effectiveZoneFilter === "blocked" && deniedDevices.has(d.id);
              const pinDimmed = mode === "network" && !isSel && (
                effectiveZoneFilter === "blocked"
                  ? !blockedHit && d.id !== "router"
                  : effectiveZoneFilter !== "all" && d.zone !== effectiveZoneFilter
              );
              const clusterIds = screenLayout.clusters[d.id];
              const clusteredHidden = Boolean(screenLayout.clusteredHidden[d.id]);
              const pinNudge = screenLayout.pinNudges[d.id];
              let pinHealth = pinHealthMap.get(d.id) ?? "ok";
              let clusterHasThreat = threatDevices.has(d.id);
              if (clusterIds && clusterIds.length > 1) {
                for (const cid of clusterIds) {
                  const ch = pinHealthMap.get(cid) ?? "ok";
                  if (PIN_SEVERITY_RANK[ch] > PIN_SEVERITY_RANK[pinHealth]) pinHealth = ch;
                  if (threatDevices.has(cid)) clusterHasThreat = true;
                }
              }
              return (
                <DevicePin
                  key={d.id}
                  spec={d}
                  position={position}
                  dynamicPosRef={d.kind === "vacuum" ? vacuumPosRef : undefined}
                  health={pinHealth}
                  active={isActive(d, st)}
                  online={st?.online !== false}
                  threat={clusterHasThreat}
                  selected={isSel}
                  dimmed={pinDimmed}
                  blockedHighlight={blockedHit}
                  showZonePip={mode === "network"}
                  visible={visible}
                  clusteredHidden={clusteredHidden}
                  clusterIds={clusterIds}
                  nudgeX={pinNudge?.dx ?? 0}
                  nudgeY={pinNudge?.dy ?? 0}
                  wrapRef={wrapRef}
                  onSelect={stableOnSelect}
                  onHover={stableOnPinHover}
                  onLeave={stableOnPinLeave}
                  onCardClose={stableOnCardClose}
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
  onCardClose,
  blink,
  labels,
  dimmed,
  mode,
  toneRef,
  roomZones,
  roomLayouts,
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
  onCardClose: () => void;
  blink: boolean;
  labels: boolean;
  dimmed: boolean;
  mode: WorkMode;
  toneRef: { current: { net: number; lab: number } };
  roomZones: Record<string, ZoneId>;
  roomLayouts: Record<string, RoomLabelLayout>;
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
          onCardClose={onCardClose}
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
        const layout = roomLayouts[r.id];
        const val = roomLabelValue(overlay, mode, live);
        return (
          <RoomTag
            key={r.id}
            room={r}
            valueText={val.text}
            valueKind={val.kind}
            status={live?.status ?? "ok"}
            heating={Boolean(live?.heating)}
            people={Math.min(live?.people ?? 0, 4)}
            selected={selected?.type === "room" && selected.id === r.id}
            visible={labels && !layout?.hidden}
            nudgeX={layout?.dx ?? 0}
            nudgeY={layout?.dy ?? 0}
            onSelect={onSelect}
            onCardClose={onCardClose}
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
  onCardClose,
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
  onCardClose: () => void;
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
    onCardClose();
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
  valueText: string;
  valueKind: Overlay;
  status: "ok" | "warning" | "alert";
  heating: boolean;
  people: number;
  selected: boolean;
  visible: boolean;
  nudgeX: number;
  nudgeY: number;
  onSelect: (s: Selection) => void;
  onCardClose: () => void;
}

const RoomTag = memo(function RoomTag({
  room,
  valueText,
  valueKind,
  status,
  heating,
  people,
  selected,
  visible,
  nudgeX,
  nudgeY,
  onSelect,
  onCardClose,
}: RoomTagProps) {
  const shiftStyle = nudgeX !== 0 || nudgeY !== 0
    ? { transform: `translate(${nudgeX}px, ${nudgeY}px)` }
    : undefined;

  return (
    <group visible={visible}>
      <Html
        position={[room.x + room.w / 2, WALL_HEIGHT + 0.45, room.y + room.h / 2]}
        center
        zIndexRange={[10, 0]}
        style={visible ? undefined : HIDDEN_HTML_STYLE}
      >
        {visible ? (
          <div className="room-tag-anchor" style={shiftStyle}>
            <button
              type="button"
              className={`room-tag ${status} ${selected ? "selected" : ""} ${valueKind !== "model" ? "overlay-val" : ""}`}
              aria-label={`${room.name}${valueText ? `, ${valueText}` : ""}${heating ? ", heating on" : ""}${people > 0 ? `, ${people} ${people === 1 ? "person" : "people"}` : ""}`}
              onClick={(e) => {
                e.stopPropagation();
                onCardClose();
                onSelect({ type: "room", id: room.id });
              }}
            >
              <span className="room-tag-top">
                <span className={`room-tag-dot ${status}`} aria-hidden="true" />
                <span className="name">{room.name}</span>
              </span>
              {valueText && (
                <span className="vals">
                  <b>{valueText}</b>
                  {heating && <span className="room-tag-ico heat" title="Radiator heating" aria-hidden="true">♨</span>}
                  {people > 0 && (
                    <span className="room-tag-ico ppl" title={`${people} ${people === 1 ? "person" : "people"} present`} aria-hidden="true">
                      👤{people > 1 ? <small>{people}</small> : null}
                    </span>
                  )}
                </span>
              )}
            </button>
          </div>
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
  prev.valueText === next.valueText &&
  prev.valueKind === next.valueKind &&
  prev.status === next.status &&
  prev.heating === next.heating &&
  prev.people === next.people &&
  prev.selected === next.selected &&
  prev.visible === next.visible &&
  prev.nudgeX === next.nudgeX &&
  prev.nudgeY === next.nudgeY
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
  health: PinHealthState;
  active: boolean;
  online: boolean;
  threat: boolean;
  selected: boolean;
  dimmed: boolean;
  blockedHighlight: boolean;
  showZonePip: boolean;
  visible: boolean;
  clusteredHidden: boolean;
  clusterIds?: string[];
  nudgeX: number;
  nudgeY: number;
  wrapRef: { current: HTMLDivElement | null };
  onSelect: (s: Selection) => void;
  onHover: (anchor: PinCardAnchor) => void;
  onLeave: () => void;
  onCardClose: () => void;
}

const DevicePin = memo(function DevicePin({
  spec,
  position,
  dynamicPosRef,
  health,
  active,
  online,
  threat,
  selected,
  dimmed,
  blockedHighlight,
  showZonePip,
  visible,
  clusteredHidden,
  clusterIds,
  nudgeX,
  nudgeY,
  wrapRef,
  onSelect,
  onHover,
  onLeave,
  onCardClose,
}: DevicePinProps) {
  const groupRef = useRef<THREE.Group>(null);
  const isDim = visible && dimmed;
  const htmlVisible = visible && !clusteredHidden;
  const clusterCount = clusterIds && clusterIds.length > 1 ? clusterIds.length : 1;
  const isCluster = clusterCount > 1;
  const ringColor = PIN_STATE_COLOR[health];
  const sphereColor = health === "attack" || health === "alert" || blockedHighlight ? "#ef4444" : showZonePip ? ZONE_COLOR[spec.zone] : ringColor;
  const emissiveIntensity = isDim ? 0.2 : threat ? 3 : blockedHighlight ? 2.6 : active ? 2.2 : 0.7;
  const radius = selected ? 0.13 : blockedHighlight ? 0.115 : 0.09;
  const nudgeDist = Math.hypot(nudgeX, nudgeY);
  const nudgeAngle = nudgeDist >= 18 ? Math.atan2(nudgeY, nudgeX) * (180 / Math.PI) : 0;
  const shiftStyle = nudgeX !== 0 || nudgeY !== 0
    ? { transform: `translate(${nudgeX}px, ${nudgeY}px)` }
    : undefined;

  const anchorFromElement = (el: HTMLElement, pinned: boolean): PinCardAnchor => {
    const r = el.getBoundingClientRect();
    const wrap = wrapRef.current?.getBoundingClientRect();
    const ox = wrap ? wrap.left : 0;
    const oy = wrap ? wrap.top : 0;
    return {
      x: r.left - ox + r.width / 2,
      y: r.top - oy + r.height / 2,
      pinned,
      deviceIds: isCluster && clusterIds ? clusterIds : [spec.id],
    };
  };

  return (
    <group ref={groupRef} position={dynamicPosRef ? undefined : position} visible={visible} userData={{ dynamic: true }}>
      {dynamicPosRef && <FollowPosition targetRef={groupRef} posRef={dynamicPosRef} />}
      <mesh geometry={PIN_SPHERE_GEO} scale={radius} userData={{ dynamic: true }}>
        <meshStandardMaterial
          key={isDim ? "dim" : "lit"}
          color={sphereColor}
          emissive={sphereColor}
          emissiveIntensity={emissiveIntensity}
          transparent={isDim}
          opacity={isDim ? 0.3 : 1}
        />
      </mesh>
      {visible && threat && <ThreatRing />}
      <Html
        position={[0, 0.42, 0]}
        center
        zIndexRange={[20, 11]}
        style={htmlVisible ? undefined : HIDDEN_HTML_STYLE}
      >
        {htmlVisible ? (
          <div className="pin-anchor">
            {nudgeDist >= 18 && (
              <>
                <span className="pin-leader-dot" style={{ background: ringColor }} aria-hidden="true" />
                <span
                  className="pin-leader-line"
                  style={{
                    width: `${Math.max(0, nudgeDist - 14)}px`,
                    transform: `rotate(${nudgeAngle}deg)`,
                    background: `linear-gradient(90deg, rgba(226, 232, 240, 0.42), ${ringColor})`,
                  }}
                  aria-hidden="true"
                />
              </>
            )}
            <div className="pin-shift" style={shiftStyle}>
              <button
                type="button"
                className={`pin state-${health} ${selected ? "selected" : ""} ${!online && !isCluster ? "offline" : ""} ${dimmed ? "dimmed" : ""} ${blockedHighlight ? "blocked-hit" : ""} ${isCluster ? "is-cluster" : ""}`}
                style={{ borderColor: ringColor }}
                aria-label={isCluster ? `${clusterCount} devices grouped near ${spec.name}. Activate to pick one.` : `${spec.name}. Click for details.`}
                onMouseEnter={(e) => onHover(anchorFromElement(e.currentTarget, false))}
                onMouseLeave={onLeave}
                onFocus={(e) => onHover(anchorFromElement(e.currentTarget, false))}
                onBlur={onLeave}
                onClick={(e) => {
                  e.stopPropagation();
                  if (isCluster) {
                    onHover(anchorFromElement(e.currentTarget, true));
                  } else {
                    onCardClose();
                    onSelect({ type: "device", id: spec.id });
                  }
                }}
              >
                <span className="pin-glyph">
                  <DeviceIcon kind={spec.kind} size={15} />
                </span>
                {isCluster && <span className="pin-cluster-badge" aria-hidden="true">{clusterCount}</span>}
                {showZonePip && !isCluster && (
                  <span className="pin-zone-pip" style={{ background: ZONE_COLOR[spec.zone] }} aria-hidden="true" />
                )}
              </button>
            </div>
          </div>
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
  prev.health === next.health &&
  prev.active === next.active &&
  prev.online === next.online &&
  prev.threat === next.threat &&
  prev.selected === next.selected &&
  prev.dimmed === next.dimmed &&
  prev.blockedHighlight === next.blockedHighlight &&
  prev.showZonePip === next.showZonePip &&
  prev.visible === next.visible &&
  prev.clusteredHidden === next.clusteredHidden &&
  prev.nudgeX === next.nudgeX &&
  prev.nudgeY === next.nudgeY &&
  (prev.clusterIds?.join(",") ?? "") === (next.clusterIds?.join(",") ?? "")
);
