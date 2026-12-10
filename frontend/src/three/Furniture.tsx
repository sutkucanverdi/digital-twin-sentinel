/**
 * Procedural furniture in the style of an architectural scale model: simple
 * boxes and cylinders, warm woods, white surfaces. Coordinates are plan metres
 * (x east, z = plan y south), y up from the floor level.
 */
import { memo, type ReactNode } from "react";

export const C = {
  darkWood: "#4a3426",
  wood: "#9c6b43",
  lightWood: "#c9a27a",
  fabric: "#cdbb9e",
  leather: "#8b5a2b",
  white: "#f4f2ee",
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

/** An axis-aligned box from (x1,z1) to (x2,z2), y0 up to y0+h. */
export function B({
  x1, z1, x2, z2, y0 = 0, h, color, emissive, ei = 0, opacity,
  castShadow = true, receiveShadow = true, userData,
}: {
  x1: number; z1: number; x2: number; z2: number; y0?: number; h: number; color: string;
  emissive?: string; ei?: number; opacity?: number;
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
      <meshStandardMaterial color={color} roughness={0.75} emissive={emissive ?? "#000"} emissiveIntensity={ei}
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
  const k = wall === "s" ? 1 : -1; // the tank sits against the wall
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

export function Car({ x, z }: { x: number; z: number }) {
  // 1.8 m wide, 4.5 m long, nose to the north (garage door)
  return (
    <group position={[x, 0, z]} userData={{ dynamic: true }}>
      <B x1={-0.9} z1={-2.25} x2={0.9} z2={2.25} y0={0.25} h={0.55} color="#2563eb" />
      <B x1={-0.8} z1={-0.9} x2={0.8} z2={1.3} y0={0.8} h={0.45} color="#1e3a8a" />
      <B x1={-0.78} z1={-0.95} x2={0.78} z2={-0.88} y0={0.82} h={0.4} color={C.glass} opacity={0.8} castShadow={false} receiveShadow={false} />
      {[[-0.85, -1.4], [0.85, -1.4], [-0.85, 1.45], [0.85, 1.45]].map(([wx, wz], i) => (
        <mesh key={i} position={[wx, 0.32, wz]} rotation={[0, 0, Math.PI / 2]} castShadow>
          <cylinderGeometry args={[0.32, 0.32, 0.22, 16]} />
          <meshStandardMaterial color={C.black} />
        </mesh>
      ))}
      <B x1={-0.7} z1={-2.27} x2={-0.4} z2={-2.24} y0={0.6} h={0.1} color="#fff7cc" emissive="#fff7cc" ei={0.6} castShadow={false} receiveShadow={false} />
      <B x1={0.4} z1={-2.27} x2={0.7} z2={-2.24} y0={0.6} h={0.1} color="#fff7cc" emissive="#fff7cc" ei={0.6} castShadow={false} receiveShadow={false} />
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

const StaticFurniture = memo(function StaticFurniture({ floor }: { floor: number }): ReactNode {
  if (floor === 0) {
    return (
      <>
        {/* garage */}
        <RackStatic />
        <B x1={0.1} z1={4.4} x2={0.55} z2={6.6} h={1.8} color={C.grey} />
        <B x1={0.08} z1={3.3} x2={0.2} z2={3.7} y0={1.0} h={0.45} color={C.white} castShadow={false} />
        {/* study / gaming */}
        <B x1={6.4} z1={0.15} x2={9.5} z2={0.85} y0={0.72} h={0.04} color={C.darkWood} />
        <B x1={6.45} z1={0.2} x2={6.55} z2={0.8} h={0.72} color={C.darkWood} />
        <B x1={9.35} z1={0.2} x2={9.45} z2={0.8} h={0.72} color={C.darkWood} />
        <B x1={6.7} z1={0.25} x2={7.5} z2={0.3} y0={0.85} h={0.45} color={C.black} emissive="#38bdf8" ei={0.25} castShadow={false} />
        <B x1={7.6} z1={0.25} x2={8.4} z2={0.3} y0={0.85} h={0.45} color={C.black} emissive="#a78bfa" ei={0.25} castShadow={false} />
        <Chair x={7.5} z={1.35} face="n" />
        <B x1={6.1} z1={2.0} x2={6.45} z2={3.8} h={2.0} color={C.lightWood} />
        {/* hall */}
        <Stairs x1={12.3} z1={0.6} x2={13.3} z2={3.6} rise={3.0} />
        <B x1={10.15} z1={1.0} x2={10.5} z2={1.6} h={0.85} color={C.darkWood} />
        <Plant x={10.4} z={3.6} s={0.8} />
        {/* kitchen */}
        <B x1={14.6} z1={0.1} x2={17.9} z2={0.7} h={0.86} color={C.darkWood} />
        <B x1={14.6} z1={0.1} x2={17.9} z2={0.7} y0={0.86} h={0.04} color={C.white} />
        <B x1={13.65} z1={0.1} x2={14.5} z2={0.8} h={2.0} color={C.steel} />
        <B x1={16.2} z1={0.2} x2={16.8} z2={0.6} y0={0.9} h={0.01} color={C.black} castShadow={false} />
        <B x1={14.9} z1={2.2} x2={17.1} z2={3.0} h={0.9} color={C.white} />
        {[15.3, 16.0, 16.7].map((x) => <Cyl key={x} x={x} z={3.35} r={0.17} h={0.7} color={C.darkWood} />)}
        {/* gym */}
        <B x1={6.15} z1={5.0} x2={6.95} z2={6.95} h={0.25} color={C.black} />
        <B x1={6.2} z1={5.0} x2={6.9} z2={5.1} y0={0.25} h={1.1} color={C.grey} />
        <B x1={7.6} z1={5.6} x2={9.1} z2={6.8} h={0.02} color="#3b82f6" castShadow={false} />
        <B x1={9.3} z1={4.5} x2={9.85} z2={5.9} h={1.4} color={C.grey} />
        {/* wc & laundry */}
        <Toilet x={6.5} z={9.5} />
        <B x1={7.2} z1={9.5} x2={7.9} z2={9.9} h={0.85} color={C.white} />
        <B x1={8.9} z1={9.2} x2={9.5} z2={9.85} h={0.85} color={C.white} />
        <B x1={8.3} z1={9.2} x2={8.85} z2={9.85} h={0.85} color={C.white} />
        {/* living room: TV wall on the west, sofa facing it, dining by the kitchen */}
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
        <Plant x={10.5} z={9.5} s={0.9} />
        {/* garden & driveway */}
        <B x1={0} z1={10} x2={18} z2={16} y0={-0.04} h={0.04} color="#7ea35a" castShadow={false} />
        <B x1={10} z1={10.05} x2={18} z2={11.6} h={0.03} color="#d6d0c4" castShadow={false} />
        <B x1={0} z1={-3} x2={6} z2={0} y0={-0.04} h={0.04} color="#5b6068" castShadow={false} />
        <B x1={0.2} z1={15.4} x2={17.8} z2={15.9} h={0.7} color={C.darkGreen} />
        <Tree x={2} z={12.8} s={1.1} />
        <Tree x={6.5} z={14.3} s={0.8} />
        <Tree x={16.8} z={14.0} />
        <B x1={13.2} z1={12.6} x2={14.6} z2={13.4} h={0.42} color={C.white} />
        <B x1={11.6} z1={12.4} x2={12.3} z2={13.6} h={0.4} color={C.white} />
      </>
    );
  }
  return (
    <>
      {/* roof terrace over the garage */}
      <B x1={0} z1={0} x2={6} z2={7} y0={-0.02} h={0.03} color={C.wood} castShadow={false} />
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
      <B x1={12.25} z1={0.6} x2={12.3} z2={3.6} y0={0} h={1.0} color={C.glass} opacity={0.35} />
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
      <B x1={16.8} z1={8.6} x2={17.9} z2={8.64} h={2.0} color={C.glass} opacity={0.3} />
      <Toilet x={15.4} z={9.5} />
      <B x1={17.35} z1={5.0} x2={17.9} z2={6.8} h={0.85} color={C.darkWood} />
    </>
  );
});

/** Everything inside a room (and the outdoor spaces) for one floor. */
export function FurnitureFloor({ floor, blink }: { floor: number; blink?: boolean }): ReactNode {
  return (
    <>
      <StaticFurniture floor={floor} />
      {floor === 0 && blink !== undefined && <RackLeds blink={blink} />}
    </>
  );
}
