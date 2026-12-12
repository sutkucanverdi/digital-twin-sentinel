/**
 * Furniture, garden, car and people for the 3D house. Static furniture and
 * garden assets load CC0 low-poly GLB models asynchronously with procedural
 * box fallbacks so the house renders immediately and merges cleanly once ready.
 * Coordinates are plan metres (x east, z = plan y south), y up from floor level.
 */
import { memo, Suspense, useCallback, useEffect, useMemo, useRef, type ReactNode } from "react";
import * as THREE from "three";
import { createTiledBoxGeometry, useApplyStaticPbr } from "./materials";
import { Model, ModelErrorBoundary, ReadySignal, useFittedSize } from "./models";

const LAWN_GRASS_COLOR = new THREE.Color("#78a86a");

export const C = {
  darkWood: "#4a3426",
  wood: "#9c6b43",
  lightWood: "#c9a27a",
  fabric: "#b9b2a7",
  leather: "#8b5a2b",
  white: "#efece6",
  black: "#1f2328",
  grey: "#8d949c",
  steel: "#b8c0c8",
  green: "#5f8f4e",
  darkGreen: "#3f6b3a",
  red: "#b9383a",
  rug: "#8a7a66",
  glass: "#bfe3ff",
  tile: "#e9e4da",
};

const M = {
  furn: (name: string) => `/models/furniture/${name}.glb`,
  car: (name: string) => `/models/car/${name}.glb`,
  nature: (name: string) => `/models/nature/${name}.glb`,
};

/** An axis-aligned box from (x1,z1) to (x2,z2), y0 up to y0+h. */
export function B({
  x1, z1, x2, z2, y0 = 0, h, color, emissive, ei = 0, opacity,
  roughness = 0.75, metalness = 0,
  castShadow = true, receiveShadow = true, userData,
}: {
  x1: number; z1: number; x2: number; z2: number; y0?: number; h: number; color: string;
  emissive?: string; ei?: number; opacity?: number;
  roughness?: number; metalness?: number;
  castShadow?: boolean; receiveShadow?: boolean; userData?: Record<string, unknown>;
}) {
  const transparent = opacity != null;
  return (
    <mesh
      position={[(x1 + x2) / 2, y0 + h / 2, (z1 + z2) / 2]}
      castShadow={castShadow && !transparent}
      receiveShadow={receiveShadow && !transparent}
      userData={userData}
    >
      <boxGeometry args={[Math.abs(x2 - x1), h, Math.abs(z2 - z1)]} />
      <meshStandardMaterial color={color} roughness={roughness} metalness={metalness}
        emissive={emissive ?? "#000"} emissiveIntensity={ei}
        transparent={transparent} opacity={opacity ?? 1} depthWrite={!transparent} />
    </mesh>
  );
}

function Cyl({
  x, z, r, h, y0 = 0, color, seg = 16, castShadow = true, receiveShadow = true,
}: {
  x: number; z: number; r: number; h: number; y0?: number; color: string; seg?: number;
  castShadow?: boolean; receiveShadow?: boolean;
}) {
  return (
    <mesh position={[x, y0 + h / 2, z]} castShadow={castShadow} receiveShadow={receiveShadow}>
      <cylinderGeometry args={[r, r, h, seg]} />
      <meshStandardMaterial color={color} roughness={0.75} />
    </mesh>
  );
}

function Ball({
  x, y, z, r, color, castShadow = true, receiveShadow = true,
}: {
  x: number; y: number; z: number; r: number; color: string;
  castShadow?: boolean; receiveShadow?: boolean;
}) {
  return (
    <mesh position={[x, y, z]} castShadow={castShadow} receiveShadow={receiveShadow}>
      <sphereGeometry args={[r, 14, 10]} />
      <meshStandardMaterial color={color} roughness={0.75} />
    </mesh>
  );
}

function Chair({ x, z, face }: { x: number; z: number; face: "n" | "s" | "e" | "w" }) {
  const s = 0.22;
  const back = { n: [x - s, z + s - 0.05, x + s, z + s], s: [x - s, z - s, x + s, z - s + 0.05],
    e: [x - s, z - s, x - s + 0.05, z + s], w: [x + s - 0.05, z - s, x + s, z + s] }[face];
  return (
    <>
      <B x1={x - s} z1={z - s} x2={x + s} z2={z + s} y0={0.42} h={0.05} color={C.darkWood} />
      {[[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([dx, dz], i) => (
        <B key={i} x1={x + dx * s - 0.025} z1={z + dz * s - 0.025} x2={x + dx * s + 0.025} z2={z + dz * s + 0.025} h={0.42} color={C.darkWood} castShadow={false} />
      ))}
      <B x1={back[0]} z1={back[1]} x2={back[2]} z2={back[3]} y0={0.42} h={0.55} color={C.darkWood} />
    </>
  );
}

function Bed({ x1, z1, x2, z2, head }: { x1: number; z1: number; x2: number; z2: number; head: "n" | "s" | "e" | "w" }) {
  const hb = {
    n: [x1, z1, x2, z1 + 0.08], s: [x1, z2 - 0.08, x2, z2], w: [x1, z1, x1 + 0.08, z2], e: [x2 - 0.08, z1, x2, z2],
  }[head];
  const pil = {
    n: [x1 + 0.15, z1 + 0.15, x2 - 0.15, z1 + 0.5], s: [x1 + 0.15, z2 - 0.5, x2 - 0.15, z2 - 0.15],
    w: [x1 + 0.15, z1 + 0.15, x1 + 0.5, z2 - 0.15], e: [x2 - 0.5, z1 + 0.15, x2 - 0.15, z2 - 0.15],
  }[head];
  return (
    <>
      <B x1={x1} z1={z1} x2={x2} z2={z2} h={0.3} color={C.darkWood} />
      <B x1={x1 + 0.03} z1={z1 + 0.03} x2={x2 - 0.03} z2={z2 - 0.03} y0={0.3} h={0.2} color={C.white} />
      <B x1={pil[0]} z1={pil[1]} x2={pil[2]} z2={pil[3]} y0={0.5} h={0.1} color="#e8e1d4" castShadow={false} />
      <B x1={hb[0]} z1={hb[1]} x2={hb[2]} z2={hb[3]} h={1.0} color={C.wood} />
    </>
  );
}

function Toilet({ x, z, wall = "s" }: { x: number; z: number; wall?: "n" | "s" }) {
  const k = wall === "s" ? 1 : -1;
  return (
    <>
      <B x1={x - 0.18} z1={z - 0.22 * k} x2={x + 0.18} z2={z + 0.2 * k} h={0.4} color={C.white} />
      <B x1={x - 0.2} z1={z + 0.15 * k} x2={x + 0.2} z2={z + 0.3 * k} h={0.75} color={C.white} />
    </>
  );
}

function Plant({ x, z, s = 1 }: { x: number; z: number; s?: number }) {
  return (
    <>
      <Cyl x={x} z={z} r={0.18 * s} h={0.35 * s} color="#d9d2c3" castShadow={false} />
      <Ball x={x} y={0.6 * s} z={z} r={0.3 * s} color={C.green} castShadow={false} />
      <Ball x={x + 0.1 * s} y={0.85 * s} z={z - 0.05} r={0.18 * s} color="#c43b4b" castShadow={false} />
    </>
  );
}

function Tree({ x, z, s = 1 }: { x: number; z: number; s?: number }) {
  return (
    <>
      <Cyl x={x} z={z} r={0.12 * s} h={1.6 * s} color="#6b4a2f" />
      <Ball x={x} y={2.1 * s} z={z} r={0.9 * s} color={C.darkGreen} />
      <Ball x={x + 0.45 * s} y={1.8 * s} z={z + 0.2 * s} r={0.6 * s} color={C.green} />
    </>
  );
}

function CarFallback() {
  return (
    <>
      <B x1={-0.9} z1={-2.25} x2={0.9} z2={2.25} y0={0.25} h={0.55} color="#2f3a4a" roughness={0.28} metalness={0.3} />
      <B x1={-0.8} z1={-0.9} x2={0.8} z2={1.3} y0={0.8} h={0.45} color="#232c39" roughness={0.28} metalness={0.3} />
      <B x1={-0.78} z1={-0.95} x2={0.78} z2={-0.88} y0={0.82} h={0.4} color={C.glass} opacity={0.8}
        roughness={0.08} metalness={0.15} castShadow={false} receiveShadow={false} />
      {[[-0.85, -1.4], [0.85, -1.4], [-0.85, 1.45], [0.85, 1.45]].map(([wx, wz], i) => (
        <mesh key={i} position={[wx, 0.32, wz]} rotation={[0, 0, Math.PI / 2]} castShadow>
          <cylinderGeometry args={[0.32, 0.32, 0.22, 16]} />
          <meshStandardMaterial color={C.black} roughness={0.85} />
        </mesh>
      ))}
      <B x1={-0.7} z1={-2.27} x2={-0.4} z2={-2.24} y0={0.6} h={0.1} color="#fff7cc" emissive="#fff7cc" ei={0.6} castShadow={false} receiveShadow={false} />
      <B x1={0.4} z1={-2.27} x2={0.7} z2={-2.24} y0={0.6} h={0.1} color="#fff7cc" emissive="#fff7cc" ei={0.6} castShadow={false} receiveShadow={false} />
    </>
  );
}

const CAR_FIT: [number, number, number] = [1.95, 1.65, 4.35];

const CarGlb = memo(function CarGlb({ onReady }: { onReady?: () => void }) {
  const url = M.car("suv-luxury");
  const [w, h, d] = useFittedSize(url, CAR_FIT, "footprint");
  const frontZ = -d / 2;
  const hlW = w * 0.14;
  const hlX = w * 0.31;
  const hlY = h * 0.36;
  return (
    <>
      <Model
        url={url}
        fit={CAR_FIT}
        fitMode="footprint"
        faceFrontNegZ
        carPaintColor="#2f3a4a"
      />
      <B x1={-hlX - hlW / 2} z1={frontZ - 0.03} x2={-hlX + hlW / 2} z2={frontZ + 0.01} y0={hlY} h={0.08} color="#fff7cc" emissive="#fff7cc" ei={0.6} castShadow={false} receiveShadow={false} userData={{ toneSkip: true }} />
      <B x1={hlX - hlW / 2} z1={frontZ - 0.03} x2={hlX + hlW / 2} z2={frontZ + 0.01} y0={hlY} h={0.08} color="#fff7cc" emissive="#fff7cc" ei={0.6} castShadow={false} receiveShadow={false} userData={{ toneSkip: true }} />
      <ReadySignal onReady={onReady} />
    </>
  );
});

export function Car({ x, z, onModelReady }: { x: number; z: number; onModelReady?: () => void }) {
  // 1.85 m wide, 4.4 m long, nose to the north (garage door)
  return (
    <group position={[x, 0, z]} userData={{ dynamic: true }}>
      <ModelErrorBoundary fallback={<CarFallback />}>
        <Suspense fallback={<CarFallback />}>
          <CarGlb onReady={onModelReady} />
        </Suspense>
      </ModelErrorBoundary>
    </group>
  );
}

export function Person({ x, z, color }: { x: number; z: number; color: string }) {
  return (
    <group position={[x, 0, z]} userData={{ dynamic: true }}>
      <mesh position={[0, 0.55, 0]} castShadow>
        <capsuleGeometry args={[0.16, 0.7, 4, 10]} />
        <meshStandardMaterial color={color} roughness={0.6} />
      </mesh>
      <mesh position={[0, 1.27, 0]}>
        <sphereGeometry args={[0.14, 12, 8]} />
        <meshStandardMaterial color="#e8c4a0" roughness={0.6} />
      </mesh>
    </group>
  );
}

function Stairs({ x1, z1, x2, z2, rise }: { x1: number; z1: number; x2: number; z2: number; rise: number }) {
  const n = 15;
  const depth = (z2 - z1) / n;
  return (
    <>
      {Array.from({ length: n }, (_, i) => (
        // climbing northwards: the step nearest the hall door is lowest
        <B key={i} x1={x1} z1={z2 - (i + 1) * depth} x2={x2} z2={z2 - i * depth} h={((i + 1) * rise) / n} color={C.lightWood} />
      ))}
      <B x1={x1 - 0.04} z1={z1} x2={x1} z2={z2} y0={0.9} h={0.04} color={C.steel} />
    </>
  );
}

/** Blinking status LEDs on the garage server rack (dynamic, never merged). */
export const RackLeds = memo(function RackLeds({ blink }: { blink: boolean }) {
  return (
    <group userData={{ dynamic: true, toneSkip: true }}>
      {[3.0, 3.8, 4.6, 5.4].map((x, i) => (
        <B
          key={x}
          x1={x - 0.25} z1={6.27} x2={x + 0.25} z2={6.3} y0={0.4 + i * 0.35} h={0.06}
          color="#22c55e" emissive="#22c55e" ei={blink ? 1.6 : 0.6}
          castShadow={false} receiveShadow={false}
          userData={{ dynamic: true, toneSkip: true }}
        />
      ))}
    </group>
  );
});

function RackStatic() {
  return (
    <>
      <B x1={2.6} z1={6.3} x2={5.85} z2={6.9} h={1.9} color="#20252c" />
      <B x1={2.75} z1={6.27} x2={3.25} z2={6.3} y0={1.5} h={0.25} color="#6d28d9" emissive="#7c3aed" ei={0.8} castShadow={false} />
    </>
  );
}

function GardenLawn({ onMaterialReady }: { onMaterialReady?: () => void }) {
  const matRef = useRef<THREE.MeshStandardMaterial>(null);
  // 18 m x 6 m lawn, tiled at 1 repeat per 3 m
  const geo = useMemo(() => createTiledBoxGeometry(18, 0.04, 6, 3.0, 0, 10), []);
  useEffect(() => () => geo.dispose(), [geo]);
  useApplyStaticPbr(matRef, "grass", {
    loadedColor: LAWN_GRASS_COLOR,
    loadedRoughness: 0.95,
    normalScale: 0.18,
    mapStrength: 0.36,
    mapDesat: 0.65,
    onApplied: onMaterialReady,
  });
  return (
    <mesh position={[9, -0.02, 13]} geometry={geo} receiveShadow>
      <meshStandardMaterial
        ref={matRef}
        color="#67915b"
        roughness={0.9}
        userData={{ matKey: "garden-lawn" }}
      />
    </mesh>
  );
}

/** Deterministic garden nature placements (4 trees, 8 bushes, 6 flowers). */
interface GardenPlacement {
  model: string;
  pos: [number, number, number];
  height: number;
  maxWidth?: number;
  rotY: number;
  castShadow?: boolean;
}

const GARDEN_NATURE: readonly GardenPlacement[] = [
  // 4 trees (3.8–4.6 m tall, crown <= 2.8 m) spread along the garden edges, clear of house, terrace and path
  { model: "tree_oak", pos: [1.6, 0, 12.3], height: 4.3, maxWidth: 2.7, rotY: 0.4 },
  { model: "tree_detailed", pos: [5.2, 0, 14.35], height: 3.8, maxWidth: 2.5, rotY: 2.1 },
  { model: "tree_default", pos: [9.5, 0, 14.4], height: 4.2, maxWidth: 2.6, rotY: 1.3 },
  { model: "tree_oak", pos: [16.5, 0, 14.2], height: 4.6, maxWidth: 2.8, rotY: 4.2 },
  // 6 bushes in a tidy row along the south hedge + 2 framing the terrace (0.58–0.86 m tall)
  { model: "plant_bush", pos: [1.7, 0, 15.15], height: 0.72, maxWidth: 0.95, rotY: 0.7 },
  { model: "plant_bushLarge", pos: [3.3, 0, 15.12], height: 0.85, maxWidth: 1.1, rotY: 1.9 },
  { model: "plant_bushDetailed", pos: [7.1, 0, 15.15], height: 0.78, maxWidth: 1.0, rotY: 3.1 },
  { model: "plant_bushSmall", pos: [8.3, 0, 15.18], height: 0.58, maxWidth: 0.8, rotY: 0.3 },
  { model: "plant_bushDetailed", pos: [12.0, 0, 15.15], height: 0.8, maxWidth: 1.0, rotY: 2.6 },
  { model: "plant_bushLarge", pos: [14.3, 0, 15.12], height: 0.86, maxWidth: 1.1, rotY: 4.4 },
  { model: "plant_bushSmall", pos: [9.55, 0, 10.9], height: 0.62, maxWidth: 0.8, rotY: 1.1 },
  { model: "plant_bushSmall", pos: [17.45, 0, 12.05], height: 0.58, maxWidth: 0.8, rotY: 3.7 },
  // 6 small flowers in one bed next to the terrace
  { model: "flower_redA", pos: [10.45, 0, 11.82], height: 0.24, rotY: 0.5, castShadow: false },
  { model: "flower_yellowA", pos: [10.76, 0, 11.96], height: 0.22, rotY: 1.8, castShadow: false },
  { model: "flower_purpleA", pos: [11.08, 0, 11.8], height: 0.25, rotY: 3.2, castShadow: false },
  { model: "flower_redA", pos: [11.38, 0, 11.98], height: 0.23, rotY: 2.4, castShadow: false },
  { model: "flower_yellowA", pos: [11.68, 0, 11.83], height: 0.22, rotY: 0.9, castShadow: false },
  { model: "flower_purpleA", pos: [11.96, 0, 11.95], height: 0.24, rotY: 4.7, castShadow: false },
];

const GroundInteriorFallback = memo(function GroundInteriorFallback() {
  return (
    <group name="fallback-ground-interior">
      {/* garage shelving */}
      <B x1={0.1} z1={4.4} x2={0.55} z2={6.6} h={1.8} color={C.grey} />
      {/* study / gaming */}
      <B x1={6.4} z1={0.15} x2={9.5} z2={0.85} y0={0.72} h={0.04} color={C.darkWood} />
      <B x1={6.45} z1={0.2} x2={6.55} z2={0.8} h={0.72} color={C.darkWood} />
      <B x1={9.35} z1={0.2} x2={9.45} z2={0.8} h={0.72} color={C.darkWood} />
      <B x1={6.7} z1={0.25} x2={7.5} z2={0.3} y0={0.85} h={0.45} color={C.black} emissive="#38bdf8" ei={0.25} castShadow={false} />
      <B x1={7.6} z1={0.25} x2={8.4} z2={0.3} y0={0.85} h={0.45} color={C.black} emissive="#a78bfa" ei={0.25} castShadow={false} />
      <Chair x={7.5} z={1.35} face="n" />
      <B x1={6.1} z1={2.0} x2={6.45} z2={3.8} h={2.0} color={C.lightWood} />
      {/* hall */}
      <B x1={10.15} z1={1.0} x2={10.5} z2={1.6} h={0.85} color={C.darkWood} />
      <Plant x={10.4} z={3.6} s={0.8} />
      {/* kitchen (dishwasher slot at 15.42..16.14 is rendered dynamically) */}
      <B x1={14.6} z1={0.1} x2={15.42} z2={0.7} h={0.86} color={C.darkWood} />
      <B x1={14.6} z1={0.1} x2={15.42} z2={0.7} y0={0.86} h={0.04} color={C.white} />
      <B x1={16.14} z1={0.1} x2={17.9} z2={0.7} h={0.86} color={C.darkWood} />
      <B x1={16.14} z1={0.1} x2={17.9} z2={0.7} y0={0.86} h={0.04} color={C.white} />
      <B x1={13.65} z1={0.1} x2={14.5} z2={0.8} h={2.0} color={C.steel} />
      <B x1={16.2} z1={0.2} x2={16.8} z2={0.6} y0={0.9} h={0.01} color={C.black} castShadow={false} />
      <B x1={14.9} z1={2.2} x2={17.1} z2={3.0} h={0.9} color={C.white} />
      {[15.3, 16.0, 16.7].map((x) => <Cyl key={x} x={x} z={3.35} r={0.17} h={0.7} color={C.darkWood} />)}
      {/* wc & laundry (washer at 8.9..9.5 is rendered dynamically) */}
      <Toilet x={6.5} z={9.5} />
      <B x1={7.2} z1={9.5} x2={7.9} z2={9.9} h={0.85} color={C.white} />
      <B x1={8.3} z1={9.2} x2={8.85} z2={9.85} h={0.85} color={C.white} />
      {/* living room */}
      <B x1={10.15} z1={5.9} x2={10.55} z2={8.6} h={0.45} color={C.darkWood} />
      <B x1={10.3} z1={6.4} x2={10.36} z2={8.1} y0={0.75} h={0.85} color={C.black} emissive="#60a5fa" ei={0.15} castShadow={false} />
      <B x1={11.0} z1={5.8} x2={13.3} z2={8.8} h={0.015} color={C.rug} castShadow={false} />
      <B x1={11.6} z1={6.7} x2={12.5} z2={7.9} h={0.38} color={C.darkWood} />
      <B x1={13.0} z1={5.8} x2={13.9} z2={8.9} h={0.42} color={C.fabric} />
      <B x1={13.6} z1={5.8} x2={13.9} z2={8.9} y0={0.42} h={0.4} color={C.fabric} />
      <B x1={11.3} z1={8.9} x2={13.9} z2={9.75} h={0.42} color={C.fabric} />
      <B x1={11.3} z1={9.5} x2={13.9} z2={9.75} y0={0.42} h={0.4} color={C.fabric} />
      <B x1={11.0} z1={4.7} x2={11.7} z2={5.4} h={0.45} color={C.leather} />
      <B x1={12.0} z1={4.7} x2={12.7} z2={5.4} h={0.45} color={C.leather} />
      <B x1={15.4} z1={5.0} x2={17.4} z2={6.1} y0={0.74} h={0.05} color={C.darkWood} />
      <B x1={15.5} z1={5.1} x2={15.6} z2={6.0} h={0.74} color={C.darkWood} />
      <B x1={17.2} z1={5.1} x2={17.3} z2={6.0} h={0.74} color={C.darkWood} />
      {[15.8, 16.4, 17.0].map((x) => <Chair key={`n${x}`} x={x} z={4.7} face="s" />)}
      {[15.8, 16.4, 17.0].map((x) => <Chair key={`s${x}`} x={x} z={6.4} face="n" />)}
      <Plant x={17.6} z={9.5} />
      <Plant x={10.35} z={8.55} s={0.9} />
      {/* garden patio seating */}
      <B x1={13.2} z1={12.6} x2={14.6} z2={13.4} h={0.42} color={C.white} />
      <B x1={11.6} z1={12.4} x2={12.3} z2={13.6} h={0.4} color={C.white} />
    </group>
  );
});

const GroundInteriorModels = memo(function GroundInteriorModels({ onReady }: { onReady?: () => void }) {
  return (
    <group name="models-ground-interior">
      {/* garage storage shelving */}
      <Model url={M.furn("bookcaseClosedWide")} fit={[1.95, 1.85, 0.45]} position={[0.34, 0, 5.5]} rotationY={Math.PI / 2} />

      {/* study / gaming */}
      <Model url={M.furn("speaker")} fit={[0.26, 0.68, 0.26]} fitMode="height" position={[6.28, 0, 0.48]} />
      <Model url={M.furn("desk")} fit={[1.42, 0.76, 0.72]} position={[7.22, 0, 0.52]}>
        <Model url={M.furn("computerScreen")} fit={[0.58, 0.42, 0.2]} position={[-0.28, 0, -0.14]} castShadow={false} />
        <Model url={M.furn("computerScreen")} fit={[0.58, 0.42, 0.2]} position={[0.28, 0, -0.12]} rotationY={-0.14} castShadow={false} />
        <Model url={M.furn("computerKeyboard")} fit={[0.44, 0.05, 0.18]} position={[0, 0, 0.14]} castShadow={false} />
      </Model>
      <Model url={M.furn("desk")} fit={[1.42, 0.76, 0.72]} position={[8.68, 0, 0.52]}>
        <Model url={M.furn("laptop")} fit={[0.42, 0.28, 0.32]} position={[-0.08, 0, 0.02]} castShadow={false} />
        <Model url={M.furn("lampSquareTable")} fit={[0.24, 0.36, 0.24]} position={[0.46, 0, -0.14]} castShadow={false} />
      </Model>
      <Model url={M.furn("chairDesk")} fit={[0.6, 0.94, 0.6]} fitMode="height" position={[7.35, 0, 1.32]} rotationY={Math.PI} />
      <Model url={M.furn("trashcan")} fit={[0.28, 0.38, 0.28]} fitMode="height" position={[9.62, 0, 0.5]} castShadow={false} />
      <Model url={M.furn("bookcaseOpen")} fit={[1.6, 1.95, 0.44]} position={[6.34, 0, 2.85]} rotationY={Math.PI / 2} />

      {/* entrance hall */}
      <Model url={M.furn("coatRackStanding")} fit={[0.45, 1.75, 0.45]} fitMode="height" position={[10.42, 0, 0.45]} />
      <Model url={M.furn("sideTable")} fit={[0.65, 0.78, 0.38]} position={[10.35, 0, 1.15]} rotationY={Math.PI / 2} />
      <Model url={M.furn("pottedPlant")} fit={[0.55, 1.05, 0.55]} fitMode="height" position={[10.45, 0, 3.55]} />

      {/* kitchen (dishwasher at [15.78, 0, 0.46] is rendered dynamically) */}
      <Model url={M.furn("kitchenFridgeLarge")} fit={[0.88, 2.0, 0.76]} position={[14.18, 0, 0.46]} />
      <Model url={M.furn("kitchenSink")} fit={[0.72, 0.88, 0.72]} position={[15.06, 0, 0.46]} />
      <Model url={M.furn("kitchenStoveElectric")} fit={[0.72, 0.88, 0.72]} position={[16.5, 0, 0.46]} />
      <Model url={M.furn("hoodModern")} fit={[0.74, 0.72, 0.52]} position={[16.5, 1.62, 0.38]} castShadow={false} />
      <Model url={M.furn("kitchenCabinet")} fit={[0.72, 0.88, 0.72]} position={[17.22, 0, 0.46]}>
        <Model url={M.furn("kitchenCoffeeMachine")} fit={[0.32, 0.36, 0.32]} fitMode="height" position={[0.08, 0, 0.04]} castShadow={false} />
      </Model>
      <Model url={M.furn("kitchenBar")} fit={[2.1, 0.92, 0.78]} position={[16.0, 0, 2.6]} autoAlignLongAxis />
      {[15.3, 16.0, 16.7].map((x) => (
        <Model key={x} url={M.furn("stoolBar")} fit={[0.42, 0.72, 0.42]} fitMode="height" position={[x, 0, 3.32]} rotationY={Math.PI} />
      ))}

      {/* wc & laundry (washer at [9.24, 0, 9.52] is rendered dynamically) */}
      <Model url={M.furn("toilet")} fit={[0.48, 0.8, 0.68]} fitMode="height" position={[6.5, 0, 9.52]} rotationY={Math.PI} />
      <Model url={M.furn("bathroomSink")} fit={[0.68, 0.88, 0.52]} fitMode="height" position={[7.55, 0, 9.6]} rotationY={Math.PI} />
      <Model url={M.furn("dryer")} fit={[0.64, 0.86, 0.64]} position={[8.56, 0, 9.52]} rotationY={Math.PI} />

      {/* living room */}
      <Model url={M.furn("cabinetTelevision")} fit={[1.85, 0.52, 0.46]} position={[10.38, 0, 7.05]} rotationY={Math.PI / 2}>
        <Model url={M.furn("televisionModern")} fit={[1.45, 0.88, 0.22]} position={[0, 0, -0.02]} />
      </Model>
      <Model url={M.furn("rugRectangle")} fit={[2.25, 0.04, 2.95]} fitMode="footprint" position={[12.15, 0.002, 7.3]} autoAlignLongAxis castShadow={false} />
      <Model url={M.furn("tableCoffee")} fit={[1.25, 0.42, 0.82]} position={[12.05, 0, 7.3]} rotationY={Math.PI / 2} autoAlignLongAxis>
        <Model url={M.furn("books")} fit={[0.28, 0.12, 0.22]} position={[0.14, 0, 0.04]} castShadow={false} />
      </Model>
      <Model url={M.furn("loungeSofa")} fit={[2.5, 0.86, 0.9]} position={[13.45, 0, 7.25]} rotationY={-Math.PI / 2} />
      <Model url={M.furn("loungeSofa")} fit={[1.9, 0.86, 0.88]} position={[12.15, 0, 9.35]} rotationY={Math.PI} />
      <Model url={M.furn("sideTable")} fit={[0.56, 0.56, 0.56]} position={[13.52, 0, 9.35]}>
        <Model url={M.furn("lampSquareTable")} fit={[0.28, 0.42, 0.28]} castShadow={false} />
      </Model>
      <Model url={M.furn("lampRoundFloor")} fit={[0.42, 1.65, 0.42]} fitMode="height" position={[14.2, 0, 9.45]} />
      <Model url={M.furn("loungeChair")} fit={[0.78, 0.85, 0.78]} position={[11.35, 0, 5.1]} rotationY={0.25} />
      <Model url={M.furn("loungeChair")} fit={[0.78, 0.85, 0.78]} position={[12.45, 0, 5.1]} rotationY={-0.35} />

      {/* dining */}
      <Model url={M.furn("table")} fit={[2.0, 0.78, 1.05]} position={[16.4, 0, 5.55]} autoAlignLongAxis />
      {[15.75, 16.4, 17.05].map((x) => (
        <Model key={`dn-${x}`} url={M.furn("chairCushion")} fit={[0.52, 0.9, 0.52]} fitMode="height" position={[x, 0, 4.72]} />
      ))}
      {[15.75, 16.4, 17.05].map((x) => (
        <Model key={`ds-${x}`} url={M.furn("chairCushion")} fit={[0.52, 0.9, 0.52]} fitMode="height" position={[x, 0, 6.38]} rotationY={Math.PI} />
      ))}
      <Model url={M.furn("pottedPlant")} fit={[0.68, 1.35, 0.68]} fitMode="height" position={[17.45, 0, 9.4]} />
      <Model url={M.furn("plantSmall1")} fit={[0.45, 0.8, 0.45]} fitMode="height" position={[10.35, 0, 8.55]} />

      {/* garden patio seating */}
      <Model url={M.furn("loungeSofa")} fit={[1.6, 0.8, 0.82]} position={[13.9, 0, 13.0]} rotationY={Math.PI} fabricColor="#e7e2d8" />
      <Model url={M.furn("loungeChairRelax")} fit={[0.85, 0.82, 1.05]} position={[12.0, 0, 13.0]} rotationY={Math.PI / 2} />

      <ReadySignal onReady={onReady} />
    </group>
  );
});

const GardenFallback = memo(function GardenFallback() {
  return (
    <group name="fallback-garden">
      <Tree x={1.6} z={12.3} s={0.95} />
      <Tree x={5.2} z={14.35} s={0.85} />
      <Tree x={9.5} z={14.4} s={0.9} />
      <Tree x={16.5} z={14.2} s={1.0} />
    </group>
  );
});

const GardenModels = memo(function GardenModels({ onReady }: { onReady?: () => void }) {
  return (
    <group name="models-garden">
      {GARDEN_NATURE.map((g, i) => (
        <Model
          key={i}
          url={M.nature(g.model)}
          fit={[g.height, g.height, g.height]}
          fitMode="height"
          maxWidth={g.maxWidth}
          position={g.pos}
          rotationY={g.rotY}
          castShadow={g.castShadow ?? true}
        />
      ))}
      <ReadySignal onReady={onReady} />
    </group>
  );
});

const UpperFurnitureFallback = memo(function UpperFurnitureFallback() {
  return (
    <group name="fallback-upper">
      {/* roof terrace furniture */}
      <B x1={1.0} z1={2.2} x2={1.7} z2={3.9} h={0.35} color={C.white} />
      <B x1={2.2} z1={2.2} x2={2.9} z2={3.9} h={0.35} color={C.white} />
      <Cyl x={4.2} z={3.0} r={0.45} h={0.72} color={C.white} />
      <B x1={0.15} z1={5.8} x2={2.5} z2={6.8} h={0.6} color="#8a6b4f" />
      <Ball x={0.8} y={0.9} z={6.3} r={0.4} color={C.green} castShadow={false} />
      <Ball x={1.8} y={0.85} z={6.3} r={0.35} color="#c43b4b" castShadow={false} />
      {/* bedroom 2 */}
      <Bed x1={6.15} z1={1.6} x2={7.15} z2={3.7} head="w" />
      <B x1={8.6} z1={0.15} x2={9.8} z2={0.7} h={0.75} color={C.lightWood} />
      <Chair x={9.2} z={1.05} face="n" />
      <B x1={8.2} z1={3.4} x2={9.6} z2={3.9} h={2.1} color={C.white} />
      {/* landing */}
      <B x1={10.2} z1={0.2} x2={11.0} z2={0.5} h={0.9} color={C.darkWood} />
      <Plant x={10.5} z={3.5} />
      {/* bathroom */}
      <B x1={16.0} z1={0.15} x2={17.85} z2={0.95} h={0.55} color={C.white} />
      <B x1={16.1} z1={0.25} x2={17.75} z2={0.85} y0={0.5} h={0.06} color="#9bd3f5" castShadow={false} />
      <B x1={13.65} z1={0.1} x2={14.9} z2={0.6} h={0.85} color={C.darkWood} />
      <Toilet x={15.4} z={0.4} wall="n" />
      {/* bedroom 3 */}
      <Bed x1={6.15} z1={7.6} x2={7.15} z2={9.85} head="s" />
      <B x1={8.4} z1={9.3} x2={9.8} z2={9.85} h={0.75} color={C.lightWood} />
      <B x1={8.0} z1={4.15} x2={9.8} z2={4.7} h={2.1} color={C.white} />
      <B x1={6.6} z1={5.3} x2={8.0} z2={6.7} h={0.015} color="#93c5fd" castShadow={false} />
      {/* master bedroom */}
      <Bed x1={11.6} z1={7.7} x2={13.4} z2={9.85} head="s" />
      <B x1={11.05} z1={9.3} x2={11.5} z2={9.8} h={0.5} color={C.darkWood} />
      <B x1={13.5} z1={9.3} x2={13.95} z2={9.8} h={0.5} color={C.darkWood} />
      <B x1={10.1} z1={4.4} x2={10.7} z2={6.6} h={2.2} color={C.lightWood} />
      <B x1={13.9} z1={4.6} x2={14.6} z2={5.3} h={0.45} color={C.fabric} />
      <B x1={11.2} z1={6.0} x2={13.8} z2={7.4} h={0.015} color={C.rug} castShadow={false} />
      {/* ensuite */}
      <B x1={16.8} z1={8.6} x2={17.9} z2={9.9} h={0.05} color="#cbd5e1" castShadow={false} />
      <B x1={16.8} z1={8.6} x2={17.9} z2={8.64} h={2.0} color={C.glass} opacity={0.3} roughness={0.1} metalness={0.15} />
      <Toilet x={15.4} z={9.5} />
      <B x1={17.35} z1={5.0} x2={17.9} z2={6.8} h={0.85} color={C.darkWood} />
    </group>
  );
});

const UpperFurnitureModels = memo(function UpperFurnitureModels({ onReady }: { onReady?: () => void }) {
  return (
    <group name="models-upper">
      {/* roof terrace over the garage */}
      <Model url={M.furn("loungeChairRelax")} fit={[0.82, 0.82, 1.6]} position={[1.35, 0, 3.05]} />
      <Model url={M.furn("loungeChairRelax")} fit={[0.82, 0.82, 1.6]} position={[2.55, 0, 3.05]} />
      <Model url={M.furn("sideTable")} fit={[0.9, 0.72, 0.9]} position={[4.2, 0, 3.0]} />
      <Model url={M.furn("pottedPlant")} fit={[0.72, 1.25, 0.72]} fitMode="height" position={[0.9, 0, 6.2]} />
      <Model url={M.furn("pottedPlant")} fit={[0.68, 1.15, 0.68]} fitMode="height" position={[2.0, 0, 6.2]} />

      {/* bedroom 2 */}
      <Model url={M.furn("bedSingle")} fit={[1.08, 0.95, 2.06]} position={[6.72, 0, 2.82]} rotationY={Math.PI} />
      <Model url={M.furn("cabinetBed")} fit={[0.46, 0.52, 0.46]} position={[7.58, 0, 3.6]} rotationY={Math.PI} />
      <Model url={M.furn("desk")} fit={[1.24, 0.76, 0.62]} position={[9.12, 0, 0.48]}>
        <Model url={M.furn("laptop")} fit={[0.38, 0.25, 0.28]} castShadow={false} />
      </Model>
      <Model url={M.furn("chairDesk")} fit={[0.56, 0.9, 0.56]} fitMode="height" position={[9.12, 0, 1.12]} rotationY={Math.PI} />
      <Model url={M.furn("bookcaseClosedWide")} fit={[1.45, 2.0, 0.52]} position={[8.95, 0, 3.6]} rotationY={Math.PI} />

      {/* landing */}
      <Model url={M.furn("sideTable")} fit={[0.8, 0.78, 0.38]} position={[10.6, 0, 0.38]} />
      <Model url={M.furn("pottedPlant")} fit={[0.55, 1.1, 0.55]} fitMode="height" position={[10.45, 0, 3.5]} />

      {/* family bathroom */}
      <Model url={M.furn("bathtub")} fit={[1.8, 0.62, 0.8]} position={[16.92, 0, 0.56]} autoAlignLongAxis />
      <Model url={M.furn("bathroomSink")} fit={[1.05, 0.88, 0.52]} position={[14.3, 0, 0.42]} />
      <Model url={M.furn("bathroomMirror")} fit={[0.75, 0.65, 0.08]} position={[14.3, 1.32, 0.14]} castShadow={false} />
      <Model url={M.furn("toilet")} fit={[0.48, 0.8, 0.68]} fitMode="height" position={[15.4, 0, 0.48]} />

      {/* bedroom 3 */}
      <Model url={M.furn("bedSingle")} fit={[1.08, 0.95, 2.06]} position={[6.72, 0, 8.8]} rotationY={Math.PI} />
      <Model url={M.furn("desk")} fit={[1.3, 0.76, 0.6]} position={[9.05, 0, 9.52]} rotationY={Math.PI} />
      <Model url={M.furn("chairDesk")} fit={[0.56, 0.9, 0.56]} fitMode="height" position={[9.05, 0, 8.85]} />
      <Model url={M.furn("bookcaseClosedWide")} fit={[1.7, 2.05, 0.52]} position={[8.9, 0, 4.44]} />
      <Model url={M.furn("rugRound")} fit={[1.5, 0.04, 1.5]} fitMode="footprint" position={[7.35, 0.002, 6.05]} castShadow={false} />

      {/* master bedroom */}
      <Model url={M.furn("bedDouble")} fit={[1.85, 1.02, 2.08]} position={[12.5, 0, 8.8]} rotationY={Math.PI} />
      <Model url={M.furn("cabinetBedDrawer")} fit={[0.48, 0.54, 0.46]} position={[11.28, 0, 9.56]} rotationY={Math.PI}>
        <Model url={M.furn("lampSquareTable")} fit={[0.24, 0.36, 0.24]} castShadow={false} />
      </Model>
      <Model url={M.furn("cabinetBedDrawer")} fit={[0.48, 0.54, 0.46]} position={[13.72, 0, 9.56]} rotationY={Math.PI}>
        <Model url={M.furn("lampSquareTable")} fit={[0.24, 0.36, 0.24]} castShadow={false} />
      </Model>
      <Model url={M.furn("bookcaseClosedWide")} fit={[2.1, 2.15, 0.56]} position={[10.4, 0, 5.5]} rotationY={Math.PI / 2} />
      <Model url={M.furn("loungeChair")} fit={[0.78, 0.85, 0.78]} position={[14.25, 0, 4.95]} rotationY={-0.6} />
      <Model url={M.furn("rugRectangle")} fit={[2.55, 0.04, 1.38]} fitMode="footprint" position={[12.5, 0.002, 6.7]} autoAlignLongAxis castShadow={false} />

      {/* ensuite */}
      <Model url={M.furn("shower")} fit={[1.05, 2.15, 1.15]} position={[17.35, 0, 9.25]} rotationY={Math.PI} />
      <Model url={M.furn("toilet")} fit={[0.48, 0.8, 0.68]} fitMode="height" position={[15.45, 0, 9.52]} rotationY={Math.PI} />
      <Model url={M.furn("bathroomSink")} fit={[0.92, 0.88, 0.52]} position={[17.58, 0, 5.55]} rotationY={-Math.PI / 2} />
      <Model url={M.furn("bathroomCabinet")} fit={[0.68, 0.88, 0.48]} position={[17.58, 0, 6.48]} rotationY={-Math.PI / 2} />

      <ReadySignal onReady={onReady} />
    </group>
  );
});

const StaticFurniture = memo(function StaticFurniture({
  floor,
  onMaterialReady,
  onModelsReady,
}: {
  floor: number;
  onMaterialReady?: () => void;
  onModelsReady?: (groupBit: number) => void;
}): ReactNode {
  const onInteriorReady = useCallback(() => onModelsReady?.(1), [onModelsReady]);
  const onGardenReady = useCallback(() => onModelsReady?.(2), [onModelsReady]);
  const onUpperReady = useCallback(() => onModelsReady?.(1), [onModelsReady]);

  if (floor === 0) {
    return (
      <>
        {/* permanent architectural & non-GLB pieces (EV charger wallbox is rendered dynamically) */}
        <RackStatic />
        <Stairs x1={12.3} z1={0.6} x2={13.3} z2={3.6} rise={3.0} />
        {/* gym (no GLB gym equipment) */}
        <B x1={6.15} z1={5.0} x2={6.95} z2={6.95} h={0.25} color={C.black} />
        <B x1={6.2} z1={5.0} x2={6.9} z2={5.1} y0={0.25} h={1.1} color={C.grey} />
        <B x1={7.6} z1={5.6} x2={9.1} z2={6.8} h={0.02} color="#3b82f6" castShadow={false} />
        <B x1={9.3} z1={4.5} x2={9.85} z2={5.9} h={1.4} color={C.grey} />
        {/* garden lawn, terrace paving, driveway & hedge */}
        <GardenLawn onMaterialReady={onMaterialReady} />
        <B x1={10} z1={10.05} x2={18} z2={11.6} h={0.03} color="#d6d0c4" castShadow={false} />
        <B x1={0} z1={-3} x2={6} z2={0} y0={-0.04} h={0.04} color="#5b6068" castShadow={false} />
        <B x1={0.2} z1={15.4} x2={17.8} z2={15.9} h={0.7} color={C.darkGreen} />

        {/* ground-floor furniture group */}
        <ModelErrorBoundary fallback={<GroundInteriorFallback />}>
          <Suspense fallback={<GroundInteriorFallback />}>
            <GroundInteriorModels onReady={onInteriorReady} />
          </Suspense>
        </ModelErrorBoundary>

        {/* garden nature group */}
        <ModelErrorBoundary fallback={<GardenFallback />}>
          <Suspense fallback={<GardenFallback />}>
            <GardenModels onReady={onGardenReady} />
          </Suspense>
        </ModelErrorBoundary>
      </>
    );
  }
  return (
    <>
      {/* roof terrace deck & stairwell glass balustrade */}
      <B x1={0} z1={0} x2={6} z2={7} y0={-0.02} h={0.03} color={C.wood} castShadow={false} />
      <B x1={12.25} z1={0.6} x2={12.3} z2={3.6} y0={0} h={1.0} color={C.glass} opacity={0.35} roughness={0.1} metalness={0.15} />

      {/* upper-floor furniture group */}
      <ModelErrorBoundary fallback={<UpperFurnitureFallback />}>
        <Suspense fallback={<UpperFurnitureFallback />}>
          <UpperFurnitureModels onReady={onUpperReady} />
        </Suspense>
      </ModelErrorBoundary>
    </>
  );
});

/** Everything inside a room (and the outdoor spaces) for one floor. */
export function FurnitureFloor({
  floor,
  blink,
  onMaterialReady,
  onModelsReady,
}: {
  floor: number;
  blink?: boolean;
  onMaterialReady?: () => void;
  onModelsReady?: (groupBit: number) => void;
}): ReactNode {
  return (
    <>
      <StaticFurniture floor={floor} onMaterialReady={onMaterialReady} onModelsReady={onModelsReady} />
      {floor === 0 && blink !== undefined && <RackLeds blink={blink} />}
    </>
  );
}
