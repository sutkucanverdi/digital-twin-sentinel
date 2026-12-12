/**
 * Live physical animations driven by the digital twin's snapshot state:
 * - Robot vacuum patrolling living room & entrance hall, docking when idle
 * - Coffee maker rising steam plume (brewing / keep_warm)
 * - EV charger wallbox with status LED & draped charging cable
 * - Washer & dishwasher subtle vibration + blue status indicator
 * - Open-window casement sash (~35°) with drifting cold-blue air shimmer
 *
 * All dynamic parts stay outside `useMergedStatic` (`userData.dynamic = true`),
 * avoid per-frame allocations, share geometries/textures per effect type, and
 * smoothly dim/fade in Network mode while staying visible in Smart Home and Lab.
 */
import { useFrame } from "@react-three/fiber";
import { memo, Suspense, useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { RoomSpec } from "../types";
import { B, C } from "./Furniture";
import type { WallSeg } from "./geometry";
import { Model, ModelErrorBoundary, ReadySignal } from "./models";

export type ToneRef = { current: { net: number; lab: number } };
export type CoffeePhase = "idle" | "brewing" | "keep_warm";
export type AppliancePhase = "idle" | "heating" | "washing" | "spinning";

// Shared scratch objects (zero allocations in useFrame).
const _dummy = new THREE.Object3D();
const _color = new THREE.Color();
const _evGreen = new THREE.Color("#22c55e");
const _evBlue = new THREE.Color("#38bdf8");
const _evOff = new THREE.Color("#262a30");
const _vacClean = new THREE.Color("#38bdf8");
const _vacDock = new THREE.Color("#22c55e");
const _coldA = new THREE.Color("#7dd3fc");
const _coldB = new THREE.Color("#bae6fd");
const _black = new THREE.Color("#000000");
const _upAxis = new THREE.Vector3(0, 1, 0);

const NOOP_RAYCAST: THREE.Object3D["raycast"] = () => null;

// Shared geometries per effect type.
const STEAM_PLANE_GEO = new THREE.PlaneGeometry(1, 1);
const VAC_BODY_GEO = new THREE.CylinderGeometry(0.17, 0.17, 0.082, 24);
const VAC_LIDAR_GEO = new THREE.CylinderGeometry(0.044, 0.048, 0.022, 14);
const VAC_RING_GEO = new THREE.TorusGeometry(0.115, 0.013, 8, 28);
const VAC_DOCK_BASE_GEO = new THREE.BoxGeometry(0.28, 0.016, 0.14);
const VAC_DOCK_BACK_GEO = new THREE.BoxGeometry(0.28, 0.075, 0.032);
const EV_HOUSING_GEO = new THREE.BoxGeometry(0.12, 0.44, 0.28);
const EV_FACE_GEO = new THREE.BoxGeometry(0.016, 0.36, 0.21);
const EV_LED_GEO = new THREE.BoxGeometry(0.02, 0.17, 0.032);
const APPLIANCE_LED_GEO = new THREE.BoxGeometry(0.11, 0.03, 0.038);

const OPEN_WINDOW_ANGLE = (35 * Math.PI) / 180;
const WINDOW_SILL_Y = 0.85;
const WINDOW_PANE_H = 1.45;
const WINDOW_CENTER_Y = WINDOW_SILL_Y + WINDOW_PANE_H / 2;

let _softPuffTexture: THREE.CanvasTexture | null = null;
function getSoftPuffTexture(): THREE.CanvasTexture | null {
  if (_softPuffTexture) return _softPuffTexture;
  if (typeof document === "undefined") return null;
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const half = size / 2;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0, "rgba(255, 255, 255, 0.92)");
  grad.addColorStop(0.35, "rgba(255, 255, 255, 0.58)");
  grad.addColorStop(0.7, "rgba(255, 255, 255, 0.16)");
  grad.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  _softPuffTexture = tex;
  return tex;
}

// ============================================================================
// 1. Robot Vacuum
// ============================================================================

interface PathSeg {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  len: number;
  cumStart: number;
}

interface RoundedPath {
  segs: PathSeg[];
  totalLen: number;
  loopStartDist: number;
  loopLen: number;
}

/**
 * Turns a polyline into a dense fillet-rounded path so turns are smooth and
 * stay strictly inside the waypoint hull (never overshooting into walls/furniture).
 */
function buildFilletedPolyline(points: [number, number][], radius = 0.2, arcSteps = 5): [number, number][] {
  if (points.length <= 2) return points;
  const out: [number, number][] = [points[0]];

  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const next = points[i + 1];

    const dx1 = prev[0] - curr[0];
    const dz1 = prev[1] - curr[1];
    const len1 = Math.hypot(dx1, dz1);
    const dx2 = next[0] - curr[0];
    const dz2 = next[1] - curr[1];
    const len2 = Math.hypot(dx2, dz2);

    if (len1 < 1e-4 || len2 < 1e-4) {
      out.push(curr);
      continue;
    }

    const trim = Math.min(radius, len1 * 0.42, len2 * 0.42);
    const pStartX = curr[0] + (dx1 / len1) * trim;
    const pStartZ = curr[1] + (dz1 / len1) * trim;
    const pEndX = curr[0] + (dx2 / len2) * trim;
    const pEndZ = curr[1] + (dz2 / len2) * trim;

    // Quadratic Bezier corner rounding stays strictly inside the corner triangle.
    for (let s = 0; s <= arcSteps; s++) {
      const t = s / arcSteps;
      const u = 1 - t;
      const x = u * u * pStartX + 2 * u * t * curr[0] + t * t * pEndX;
      const z = u * u * pStartZ + 2 * u * t * curr[1] + t * t * pEndZ;
      out.push([x, z]);
    }
  }

  out.push(points[points.length - 1]);
  return out;
}

function buildVacuumPath(dockX: number, dockZ: number): RoundedPath {
  // Approach spur from dock to the start of the cleaning loop.
  const spurRaw: [number, number][] = [
    [dockX, dockZ],
    [10.95, 8.75],
    [11.24, 8.2],
  ];

  // Deterministic lawn-mower loop across free floor of living room & entrance hall,
  // verified clear of walls, doorway jambs, sofas, coffee table, chairs, and plants.
  const loopRaw: [number, number][] = [
    [11.24, 8.2],
    [11.24, 5.82],
    [10.52, 5.82],
    [10.52, 4.36],
    [11.75, 4.36],
    // Enter entrance hall through doorway (z=4.0, x=11.30..12.20)
    [11.75, 3.15],
    [11.2, 3.15],
    [11.2, 0.72],
    [11.82, 0.72],
    [11.82, 4.36],
    // Cross open north living lane to the east living/dining floor
    [14.65, 4.36],
    [14.65, 9.05],
    // Lawn-mower passes over the open south-east living floor
    [15.35, 9.05],
    [15.35, 7.22],
    [16.05, 7.22],
    [16.05, 9.05],
    [16.75, 9.05],
    [16.75, 7.22],
    [14.65, 7.22],
    [14.65, 4.36],
    [10.52, 4.36],
    [10.52, 5.82],
    [10.96, 5.82],
    [10.96, 8.2],
    [11.24, 8.2],
  ];

  const spurPts = buildFilletedPolyline(spurRaw, 0.16, 4);
  const loopPts = buildFilletedPolyline(loopRaw, 0.2, 5);

  const segs: PathSeg[] = [];
  let cum = 0;

  const pushChain = (pts: [number, number][]) => {
    for (let i = 0; i < pts.length - 1; i++) {
      const [x0, z0] = pts[i];
      const [x1, z1] = pts[i + 1];
      const len = Math.hypot(x1 - x0, z1 - z0);
      if (len < 1e-5) continue;
      segs.push({ x0, z0, x1, z1, len, cumStart: cum });
      cum += len;
    }
  };

  pushChain(spurPts);
  const loopStartDist = cum;
  pushChain(loopPts);

  return {
    segs,
    totalLen: cum,
    loopStartDist,
    loopLen: Math.max(1e-4, cum - loopStartDist),
  };
}

function samplePath(path: RoundedPath, dist: number, out: { x: number; z: number; heading: number }) {
  const d = THREE.MathUtils.clamp(dist, 0, path.totalLen);
  const segs = path.segs;
  if (segs.length === 0) return;

  // Binary search for segment containing `d`.
  let lo = 0;
  let hi = segs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (segs[mid].cumStart <= d) lo = mid;
    else hi = mid - 1;
  }
  const s = segs[lo];
  const t = s.len > 1e-6 ? (d - s.cumStart) / s.len : 0;
  out.x = s.x0 + (s.x1 - s.x0) * t;
  out.z = s.z0 + (s.z1 - s.z0) * t;
  out.heading = Math.atan2(s.x1 - s.x0, s.z1 - s.z0);
}

export const RobotVacuum = memo(function RobotVacuum({
  dockX,
  dockZ,
  pinY,
  cleaning,
  vacuumPosRef,
  toneRef,
}: {
  dockX: number;
  dockZ: number;
  pinY: number;
  cleaning: boolean;
  vacuumPosRef: { current: [number, number, number] };
  toneRef: ToneRef;
}) {
  const bodyGroupRef = useRef<THREE.Group>(null);
  const ringMatRef = useRef<THREE.MeshStandardMaterial>(null);

  const path = useMemo(() => buildVacuumPath(dockX, dockZ), [dockX, dockZ]);
  const distRef = useRef(0);
  const sampleRef = useRef({ x: dockX, z: dockZ, heading: 0 });
  const headingRef = useRef(0);

  useEffect(() => {
    vacuumPosRef.current[0] = dockX;
    vacuumPosRef.current[1] = pinY;
    vacuumPosRef.current[2] = dockZ;
  }, [dockX, dockZ, pinY, vacuumPosRef]);

  useFrame(({ clock }, rawDt) => {
    const dt = Math.min(rawDt, 0.05);
    const body = bodyGroupRef.current;
    if (!body) return;

    const cleanSpeed = 0.68; // m/s while patrolling
    const returnSpeed = 1.45; // m/s returning to dock

    if (cleaning) {
      let next = distRef.current + dt * cleanSpeed;
      if (next >= path.totalLen) {
        next = path.loopStartDist + ((next - path.loopStartDist) % path.loopLen);
      }
      distRef.current = next;
    } else if (distRef.current > 0) {
      // Return cleanly along the shortest way back to the dock spur (no cutting through furniture).
      if (distRef.current > path.loopStartDist) {
        const intoLoop = distRef.current - path.loopStartDist;
        const remainLoop = path.loopLen - intoLoop;
        if (remainLoop < intoLoop) {
          const next = distRef.current + dt * returnSpeed;
          distRef.current = next >= path.totalLen ? path.loopStartDist : next;
        } else {
          distRef.current = Math.max(0, distRef.current - dt * returnSpeed);
        }
      } else {
        distRef.current = Math.max(0, distRef.current - dt * returnSpeed);
      }
    }

    const sample = sampleRef.current;
    if (distRef.current <= 1e-4) {
      sample.x = dockX;
      sample.z = dockZ;
      sample.heading = 0;
    } else {
      samplePath(path, distRef.current, sample);
    }

    // Smooth yaw interpolation for natural turns.
    let diff = sample.heading - headingRef.current;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    headingRef.current += diff * (1 - Math.exp(-dt * 10));

    body.position.set(sample.x, 0, sample.z);
    body.rotation.y = headingRef.current;

    vacuumPosRef.current[0] = sample.x;
    vacuumPosRef.current[1] = pinY;
    vacuumPosRef.current[2] = sample.z;

    if (ringMatRef.current) {
      const physFade = 1 - toneRef.current.net * 0.85;
      const pulse = 0.5 + 0.5 * Math.sin(clock.elapsedTime * 3.5);
      if (cleaning) {
        ringMatRef.current.color.copy(_vacClean);
        ringMatRef.current.emissive.copy(_vacClean);
        ringMatRef.current.emissiveIntensity = (1.1 + pulse * 0.9) * physFade;
      } else {
        ringMatRef.current.color.copy(_vacDock);
        ringMatRef.current.emissive.copy(_vacDock);
        ringMatRef.current.emissiveIntensity = 0.38 * physFade;
      }
    }
  });

  return (
    <group userData={{ dynamic: true }}>
      {/* Slim floor charging dock */}
      <group position={[dockX, 0, dockZ]} userData={{ dynamic: true }}>
        <mesh position={[0, 0.008, 0.14]} geometry={VAC_DOCK_BASE_GEO} receiveShadow userData={{ dynamic: true }}>
          <meshStandardMaterial color="#20252c" roughness={0.6} />
        </mesh>
        <mesh position={[0, 0.038, 0.21]} geometry={VAC_DOCK_BACK_GEO} receiveShadow userData={{ dynamic: true }}>
          <meshStandardMaterial color="#181c22" roughness={0.5} />
        </mesh>
      </group>

      {/* Moving robot vacuum disc (~0.34 m diameter, ~0.09 m height) */}
      <group ref={bodyGroupRef} position={[dockX, 0, dockZ]} userData={{ dynamic: true }}>
        <mesh position={[0, 0.044, 0]} geometry={VAC_BODY_GEO} receiveShadow userData={{ dynamic: true }}>
          <meshStandardMaterial color="#333942" roughness={0.42} metalness={0.28} />
        </mesh>
        <mesh position={[0, 0.092, -0.02]} geometry={VAC_LIDAR_GEO} userData={{ dynamic: true }}>
          <meshStandardMaterial color="#1f2328" roughness={0.35} metalness={0.3} />
        </mesh>
        <mesh
          position={[0, 0.087, 0]}
          rotation={[Math.PI / 2, 0, 0]}
          geometry={VAC_RING_GEO}
          userData={{ dynamic: true, toneSkip: true }}
        >
          <meshStandardMaterial
            ref={ringMatRef}
            color="#22c55e"
            emissive="#22c55e"
            emissiveIntensity={0.38}
            roughness={0.25}
          />
        </mesh>
      </group>
    </group>
  );
});

// ============================================================================
// 2. Coffee Steam
// ============================================================================

const STEAM_COUNT = 26;

interface SteamSeed {
  phase: number;
  speed: number;
  swayFreq: number;
  swayAmp: number;
  angle: number;
  offsetX: number;
  offsetZ: number;
  spin: number;
}

const STEAM_SEEDS: readonly SteamSeed[] = Array.from({ length: STEAM_COUNT }, (_, i) => {
  const a = (i * 2.399963) % (Math.PI * 2);
  const r = 0.015 + ((i * 7) % 10) * 0.004;
  return {
    phase: i / STEAM_COUNT,
    speed: 0.42 + ((i * 13) % 7) * 0.04,
    swayFreq: 2.2 + ((i * 5) % 5) * 0.45,
    swayAmp: 0.018 + ((i * 11) % 6) * 0.005,
    angle: a,
    offsetX: Math.cos(a) * r,
    offsetZ: Math.sin(a) * r,
    spin: (i % 2 === 0 ? 1 : -1) * (0.4 + (i % 4) * 0.15),
  };
});

export const CoffeeSteam = memo(function CoffeeSteam({
  x,
  y,
  z,
  phase,
  toneRef,
}: {
  x: number;
  y: number;
  z: number;
  phase: CoffeePhase;
  toneRef: ToneRef;
}) {
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const matRef = useRef<THREE.MeshBasicMaterial>(null);
  const intensityRef = useRef(phase === "brewing" ? 1 : phase === "keep_warm" ? 0.36 : 0);
  const colors = useMemo(() => new Float32Array(STEAM_COUNT * 3), []);
  const puffTex = useMemo(() => getSoftPuffTexture(), []);

  useFrame(({ clock, camera }, rawDt) => {
    const mesh = meshRef.current;
    const mat = matRef.current;
    if (!mesh || !mat) return;

    const dt = Math.min(rawDt, 0.05);
    const targetInt = phase === "brewing" ? 1 : phase === "keep_warm" ? 0.36 : 0;
    intensityRef.current += (targetInt - intensityRef.current) * (1 - Math.exp(-dt * 4));
    if (targetInt === 0 && intensityRef.current < 0.004) intensityRef.current = 0;

    const physFade = Math.max(0, 1 - toneRef.current.net * 1.05);
    const strength = intensityRef.current * physFade;

    if (strength < 0.004) {
      mesh.visible = false;
      return;
    }

    mesh.visible = true;
    mat.opacity = 0.28 * strength;

    const t = clock.elapsedTime;
    const riseMax = THREE.MathUtils.lerp(0.28, 0.42, intensityRef.current);
    const sizeGrow = THREE.MathUtils.lerp(0.085, 0.145, intensityRef.current);

    for (let i = 0; i < STEAM_COUNT; i++) {
      const s = STEAM_SEEDS[i];
      const u = (t * s.speed + s.phase) % 1;
      const sway = Math.sin(t * s.swayFreq + s.angle) * s.swayAmp * (0.3 + u);
      const swayZ = Math.cos(t * (s.swayFreq * 0.8) + s.angle) * s.swayAmp * 0.8 * (0.3 + u);

      _dummy.position.set(
        s.offsetX + sway,
        u * riseMax,
        s.offsetZ + swayZ,
      );
      _dummy.quaternion.copy(camera.quaternion);
      _dummy.rotateZ(s.angle + t * s.spin);
      const scale = 0.048 + u * sizeGrow;
      _dummy.scale.setScalar(scale);
      _dummy.updateMatrix();
      mesh.setMatrixAt(i, _dummy.matrix);

      // Quick fade-in at source, smooth wispy fade-out toward top.
      const fadeIn = Math.min(1, u / 0.16);
      const fadeOut = (1 - u) * (1 - u);
      const b = fadeIn * fadeOut;
      _color.setRGB(b, b, b);
      mesh.setColorAt(i, _color);
    }

    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  });

  return (
    <instancedMesh
      ref={meshRef}
      args={[STEAM_PLANE_GEO, undefined, STEAM_COUNT]}
      position={[x, y, z]}
      visible={false}
      frustumCulled={false}
      renderOrder={4}
      raycast={NOOP_RAYCAST}
      userData={{ dynamic: true, toneSkip: true }}
    >
      <instancedBufferAttribute attach="instanceColor" args={[colors, 3]} />
      <meshBasicMaterial
        ref={matRef}
        map={puffTex}
        color="#ffffff"
        transparent
        opacity={0}
        blending={THREE.AdditiveBlending}
        depthWrite={false}
        toneMapped={false}
      />
    </instancedMesh>
  );
});

// ============================================================================
// 3. EV Charger Wallbox + Charging Cable
// ============================================================================

export const EvCharger = memo(function EvCharger({
  wallZ,
  carHome,
  charging,
  carZRef,
  toneRef,
}: {
  wallZ: number;
  carHome: boolean;
  charging: boolean;
  carZRef: { current: number };
  toneRef: ToneRef;
}) {
  const ledMatRef = useRef<THREE.MeshStandardMaterial>(null);
  const cableMeshRef = useRef<THREE.Mesh>(null);
  const cableMatRef = useRef<THREE.MeshStandardMaterial>(null);

  const cableGeo = useMemo(() => {
    const portZ = 4.18;
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.16, 1.0, wallZ),
      new THREE.Vector3(0.38, 0.48, THREE.MathUtils.lerp(wallZ, portZ, 0.14)),
      new THREE.Vector3(0.95, 0.07, THREE.MathUtils.lerp(wallZ, portZ, 0.42)),
      new THREE.Vector3(1.62, 0.28, THREE.MathUtils.lerp(wallZ, portZ, 0.78)),
      new THREE.Vector3(2.06, 0.84, portZ),
    ]);
    return new THREE.TubeGeometry(curve, 24, 0.024, 8, false);
  }, [wallZ]);

  useEffect(() => () => cableGeo.dispose(), [cableGeo]);

  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    const net = toneRef.current.net;
    const physFade = 1 - net * 0.85;
    const pulse = 0.5 + 0.5 * Math.sin(t * 4.2);

    const ledMat = ledMatRef.current;
    if (ledMat) {
      if (!carHome) {
        ledMat.color.copy(_evOff);
        ledMat.emissive.copy(_black);
        ledMat.emissiveIntensity = 0;
      } else if (charging) {
        ledMat.color.copy(_evGreen);
        ledMat.emissive.copy(_evGreen);
        ledMat.emissiveIntensity = (0.65 + pulse * 1.65) * physFade;
      } else {
        ledMat.color.copy(_evBlue);
        ledMat.emissive.copy(_evBlue);
        ledMat.emissiveIntensity = 1.25 * physFade;
      }
    }

    const cableMesh = cableMeshRef.current;
    const cableMat = cableMatRef.current;
    if (cableMesh && cableMat) {
      const carParked = Math.abs(carZRef.current - 3.6) < 0.08;
      const showCable = carHome && charging && carParked && physFade > 0.06;
      cableMesh.visible = showCable;
      if (showCable) {
        cableMat.opacity = 0.15 + 0.85 * (1 - net);
        cableMat.emissiveIntensity = (0.18 + pulse * 0.34) * physFade;
      }
    }
  });

  return (
    <group userData={{ dynamic: true }}>
      {/* Slim wallbox mounted on the west garage wall */}
      <group position={[0.125, 1.22, wallZ]} userData={{ dynamic: true }}>
        <mesh geometry={EV_HOUSING_GEO} receiveShadow userData={{ dynamic: true }}>
          <meshStandardMaterial color="#e5e7eb" roughness={0.42} metalness={0.12} />
        </mesh>
        <mesh position={[0.06, 0, 0]} geometry={EV_FACE_GEO} userData={{ dynamic: true }}>
          <meshStandardMaterial color="#1f2937" roughness={0.38} metalness={0.2} />
        </mesh>
        <mesh position={[0.068, 0.04, 0]} geometry={EV_LED_GEO} userData={{ dynamic: true, toneSkip: true }}>
          <meshStandardMaterial
            ref={ledMatRef}
            color="#262a30"
            emissive="#000000"
            emissiveIntensity={0}
            roughness={0.25}
          />
        </mesh>
      </group>

      {/* Curved charging cable from wallbox socket to car charge port */}
      <mesh
        ref={cableMeshRef}
        geometry={cableGeo}
        visible={false}
        userData={{ dynamic: true, toneSkip: true }}
      >
        <meshStandardMaterial
          ref={cableMatRef}
          color="#1f2937"
          emissive="#22c55e"
          emissiveIntensity={0.25}
          roughness={0.55}
          transparent
          opacity={1}
        />
      </mesh>
    </group>
  );
});

// ============================================================================
// 4. Vibrating Washer & Dishwasher
// ============================================================================

export const VibratingAppliance = memo(function VibratingAppliance({
  kind,
  phase,
  toneRef,
  onModelReady,
}: {
  kind: "washer" | "dishwasher";
  phase: AppliancePhase;
  toneRef: ToneRef;
  onModelReady?: () => void;
}) {
  const jitterRef = useRef<THREE.Group>(null);
  const ledMeshRef = useRef<THREE.Mesh>(null);
  const ledMatRef = useRef<THREE.MeshStandardMaterial>(null);

  const isWasher = kind === "washer";
  const basePos: [number, number, number] = isWasher ? [9.24, 0, 9.52] : [15.78, 0, 0.46];
  const ledPos: [number, number, number] = isWasher ? [0.16, 0.855, -0.305] : [0.2, 0.855, 0.365];

  useFrame(({ clock }) => {
    const grp = jitterRef.current;
    const ledMesh = ledMeshRef.current;
    const ledMat = ledMatRef.current;
    if (!grp) return;

    const net = toneRef.current.net;
    const physFade = 1 - net * 0.85;
    const active = phase === "washing" || phase === "spinning";
    const spinning = phase === "spinning";

    if (active) {
      const t = clock.elapsedTime;
      const amp = (spinning ? 0.0046 : 0.0026) * (1 - net * 0.7);
      const fx = spinning ? 58 : 26;
      const fz = spinning ? 67 : 31;
      const jx = (Math.sin(t * fx) + 0.35 * Math.sin(t * fx * 1.63)) * (amp / 1.35);
      const jz = (Math.cos(t * fz) + 0.35 * Math.sin(t * fz * 1.47)) * (amp / 1.35);
      const jy = spinning ? Math.abs(Math.sin(t * fx)) * 0.0012 * (1 - net * 0.7) : 0;
      grp.position.set(jx, jy, jz);
    } else if (grp.position.x !== 0 || grp.position.y !== 0 || grp.position.z !== 0) {
      grp.position.set(0, 0, 0);
    }

    if (ledMesh && ledMat) {
      const showLed = active && physFade > 0.05;
      ledMesh.visible = showLed;
      if (showLed) {
        const t = clock.elapsedTime;
        const pulse = spinning
          ? 0.55 + 0.45 * Math.sin(t * 11)
          : 0.8 + 0.2 * Math.sin(t * 3.2);
        ledMat.emissiveIntensity = (1.1 + pulse * 1.15) * physFade;
      }
    }
  });

  const fallback = isWasher ? (
    <B x1={-0.32} z1={-0.32} x2={0.32} z2={0.32} h={0.85} color={C.white} userData={{ dynamic: true }} />
  ) : (
    <>
      <B x1={-0.36} z1={-0.36} x2={0.36} z2={0.24} h={0.86} color={C.darkWood} userData={{ dynamic: true }} />
      <B x1={-0.36} z1={-0.36} x2={0.36} z2={0.24} y0={0.86} h={0.04} color={C.white} userData={{ dynamic: true }} />
    </>
  );

  return (
    <group position={basePos} userData={{ dynamic: true }}>
      <group ref={jitterRef} userData={{ dynamic: true }}>
        <ModelErrorBoundary fallback={fallback}>
          <Suspense fallback={fallback}>
            {isWasher ? (
              <Model
                url="/models/furniture/washer.glb"
                fit={[0.64, 0.86, 0.64]}
                rotationY={Math.PI}
                userData={{ dynamic: true }}
              />
            ) : (
              <Model
                url="/models/furniture/kitchenCabinetDrawer.glb"
                fit={[0.72, 0.88, 0.72]}
                userData={{ dynamic: true }}
              />
            )}
            <ReadySignal onReady={onModelReady} />
          </Suspense>
        </ModelErrorBoundary>

        {/* Small blue status LED */}
        <mesh
          ref={ledMeshRef}
          position={ledPos}
          geometry={APPLIANCE_LED_GEO}
          visible={false}
          userData={{ dynamic: true, toneSkip: true }}
        >
          <meshStandardMaterial
            ref={ledMatRef}
            color="#38bdf8"
            emissive="#38bdf8"
            emissiveIntensity={1.6}
            roughness={0.25}
          />
        </mesh>
      </group>
    </group>
  );
});

// ============================================================================
// 5. Open Window Sash + Cold-Blue Air Shimmer
// ============================================================================

const SHIMMER_COUNT = 18;

interface ShimmerSeed {
  phase: number;
  uX: number;
  uY: number;
  speed: number;
  swayFreq: number;
  swayPhase: number;
  size: number;
  tint: number;
}

const SHIMMER_SEEDS: readonly ShimmerSeed[] = Array.from({ length: SHIMMER_COUNT }, (_, i) => ({
  phase: i / SHIMMER_COUNT,
  uX: 0.1 + (((i * 37) % 100) / 100) * 0.8,
  uY: -0.4 + (((i * 53) % 100) / 100) * 0.84,
  speed: 0.24 + ((i * 17) % 7) * 0.03,
  swayFreq: 1.5 + ((i * 7) % 5) * 0.35,
  swayPhase: i * 1.9,
  size: 0.11 + ((i * 13) % 5) * 0.025,
  tint: (i % 3) / 2,
}));

function createSashFrameGeometry(w: number, h: number): THREE.BufferGeometry {
  const t = 0.055;
  const d = 0.05;
  const innerW = Math.max(0.04, w - 2 * t);

  const left = new THREE.BoxGeometry(t, h, d);
  left.translate(t / 2, 0, 0);

  const right = new THREE.BoxGeometry(t, h, d);
  right.translate(w - t / 2, 0, 0);

  const top = new THREE.BoxGeometry(innerW, t, d);
  top.translate(w / 2, h / 2 - t / 2, 0);

  const bottom = new THREE.BoxGeometry(innerW, t, d);
  bottom.translate(w / 2, -h / 2 + t / 2, 0);

  const merged = mergeGeometries([left, right, top, bottom], false);
  left.dispose();
  right.dispose();
  top.dispose();
  bottom.dispose();
  return merged ?? new THREE.BoxGeometry(w, h, d);
}

export const OpenWindowEffect = memo(function OpenWindowEffect({
  room,
  win,
  open,
  toneRef,
  shadowDirtyRef,
}: {
  room: RoomSpec;
  win: WallSeg;
  open: boolean;
  toneRef: ToneRef;
  shadowDirtyRef: { current: boolean };
}) {
  const rootRef = useRef<THREE.Group>(null);
  const pivotRef = useRef<THREE.Group>(null);
  const glassMatRef = useRef<THREE.MeshStandardMaterial>(null);
  const shimmerRef = useRef<THREE.InstancedMesh>(null);
  const shimmerMatRef = useRef<THREE.MeshBasicMaterial>(null);

  const angleRef = useRef(0);
  const colors = useMemo(() => new Float32Array(SHIMMER_COUNT * 3), []);
  const puffTex = useMemo(() => getSoftPuffTexture(), []);

  const geom = useMemo(() => {
    const cx = room.x + room.w / 2;
    const cz = room.y + room.h / 2;
    const wx = (win.x1 + win.x2) / 2;
    const wz = (win.z1 + win.z2) / 2;
    const horizontal = Math.abs(win.z2 - win.z1) < 1e-6;
    const winLen = Math.hypot(win.x2 - win.x1, win.z2 - win.z1);
    const sashW = winLen <= 1.5 ? winLen : Math.min(1.25, winLen * 0.5);

    const outX = horizontal ? 0 : Math.sign(wx - cx) || 1;
    const outZ = horizontal ? Math.sign(wz - cz) || 1 : 0;
    const baseRotY = Math.atan2(outX, outZ);
    const invBaseQuat = new THREE.Quaternion().setFromAxisAngle(_upAxis, -baseRotY);

    const hingeX = wx - Math.cos(baseRotY) * (sashW / 2);
    const hingeZ = wz + Math.sin(baseRotY) * (sashW / 2);

    const frameGeo = createSashFrameGeometry(sashW, WINDOW_PANE_H);
    const paneGeo = new THREE.BoxGeometry(Math.max(0.04, sashW - 0.11), WINDOW_PANE_H - 0.11, 0.018);

    return { sashW, baseRotY, invBaseQuat, hingeX, hingeZ, frameGeo, paneGeo };
  }, [room.x, room.y, room.w, room.h, win.x1, win.z1, win.x2, win.z2]);

  useEffect(() => () => {
    geom.frameGeo.dispose();
    geom.paneGeo.dispose();
  }, [geom]);

  useFrame(({ clock, camera }, rawDt) => {
    const root = rootRef.current;
    const pivot = pivotRef.current;
    const shimmer = shimmerRef.current;
    const shimmerMat = shimmerMatRef.current;
    if (!root || !pivot) return;

    const dt = Math.min(rawDt, 0.05);
    const targetAngle = open ? OPEN_WINDOW_ANGLE : 0;
    const diff = targetAngle - angleRef.current;

    if (Math.abs(diff) > 0.002) {
      angleRef.current += diff * (1 - Math.exp(-dt * 4.5));
      shadowDirtyRef.current = true;
    } else if (angleRef.current !== targetAngle) {
      angleRef.current = targetAngle;
      shadowDirtyRef.current = true;
    }

    const openFrac = angleRef.current / OPEN_WINDOW_ANGLE;
    const visible = openFrac > 0.004;
    root.visible = visible;
    if (!visible) return;

    // Negative Y rotation in local (+Z = outward) frame swings the sash outward.
    pivot.rotation.y = -angleRef.current;

    const net = toneRef.current.net;
    const physFade = Math.max(0, 1 - net * 1.05);

    if (glassMatRef.current) {
      glassMatRef.current.opacity = 0.14 + 0.34 * (1 - net * 0.7);
      glassMatRef.current.emissiveIntensity = 0.28 * openFrac * (1 - net * 0.85);
    }

    if (shimmer && shimmerMat) {
      const shimmerStrength = openFrac * physFade;
      if (shimmerStrength < 0.01) {
        shimmer.visible = false;
        return;
      }

      shimmer.visible = true;
      shimmerMat.opacity = 0.32 * shimmerStrength;

      const t = clock.elapsedTime;
      for (let i = 0; i < SHIMMER_COUNT; i++) {
        const s = SHIMMER_SEEDS[i];
        const u = (t * s.speed + s.phase) % 1;

        // Cold outdoor air enters at the aperture (+0.22) and drifts inward (-0.85) while sinking.
        const lx = s.uX * geom.sashW + Math.sin(t * s.swayFreq + s.swayPhase) * 0.06 * u;
        const ly = s.uY * (WINDOW_PANE_H * 0.82) - u * 0.28;
        const lz = 0.22 - u * 1.05;

        _dummy.position.set(lx, ly, lz);
        // Convert camera world quaternion into local hinge space so billboards face the camera.
        _dummy.quaternion.copy(geom.invBaseQuat).multiply(camera.quaternion);
        const scale = s.size * (0.7 + u * 0.9);
        _dummy.scale.setScalar(scale);
        _dummy.updateMatrix();
        shimmer.setMatrixAt(i, _dummy.matrix);

        const fade = Math.sin(u * Math.PI);
        _color.copy(_coldA).lerp(_coldB, s.tint).multiplyScalar(fade);
        shimmer.setColorAt(i, _color);
      }

      shimmer.instanceMatrix.needsUpdate = true;
      if (shimmer.instanceColor) shimmer.instanceColor.needsUpdate = true;
    }
  });

  return (
    <group
      ref={rootRef}
      position={[geom.hingeX, WINDOW_CENTER_Y, geom.hingeZ]}
      rotation={[0, geom.baseRotY, 0]}
      visible={false}
      userData={{ dynamic: true }}
    >
      {/* Swinging casement sash */}
      <group ref={pivotRef} userData={{ dynamic: true }}>
        <mesh geometry={geom.frameGeo} castShadow userData={{ dynamic: true }}>
          <meshStandardMaterial color="#3f3f46" roughness={0.45} metalness={0.35} />
        </mesh>
        <mesh
          position={[geom.sashW / 2, 0, 0]}
          geometry={geom.paneGeo}
          userData={{ dynamic: true, toneSkip: true }}
        >
          <meshStandardMaterial
            ref={glassMatRef}
            color="#93c5fd"
            emissive="#38bdf8"
            emissiveIntensity={0.28}
            transparent
            opacity={0.46}
            roughness={0.08}
            metalness={0.15}
            depthWrite={false}
          />
        </mesh>
      </group>

      {/* Cold-blue air shimmer drifting inward through the open sash */}
      <instancedMesh
        ref={shimmerRef}
        args={[STEAM_PLANE_GEO, undefined, SHIMMER_COUNT]}
        visible={false}
        frustumCulled={false}
        renderOrder={4}
        raycast={NOOP_RAYCAST}
        userData={{ dynamic: true, toneSkip: true }}
      >
        <instancedBufferAttribute attach="instanceColor" args={[colors, 3]} />
        <meshBasicMaterial
          ref={shimmerMatRef}
          map={puffTex}
          color="#ffffff"
          transparent
          opacity={0}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
          toneMapped={false}
        />
      </instancedMesh>
    </group>
  );
});
