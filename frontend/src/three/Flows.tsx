/**
 * The router's connection log as curved Bézier arcs and moving light particles:
 * every connection of the last minute becomes an arc + particle stream. Traffic
 * between zones routes through the garage router/firewall; internet traffic
 * leaves through it to a cloud above the house. Blocked connections terminate
 * at the firewall in red with a short impact flash.
 */
import { Html } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { ZONE_COLOR } from "../devices";
import type { Flow, House, Selection, ZoneFilter } from "../types";
import { Firewall } from "./Firewall";
import { deviceFloor, devicePosition } from "./placement";

const MAX_PARTICLES = 1400;
const MAX_IMPACTS = 96;
const MAX_ARCS = 500;
const ARC_STEPS = 20;
const MAX_ARC_VERTS = MAX_ARCS * ARC_STEPS * 2;

const INTERNET = new THREE.Vector3(9, 13, -9);
const ROGUE = new THREE.Vector3(12.5, 0.6, -3.2); // an unknown client, out by the front door
const THREAT = new THREE.Color("#f43f5e");
const DENY = new THREE.Color("#ef4444");
const IMPACT_COLOR = new THREE.Color("#ff6b6b");
const SPEED = 0.32; // path fractions per second
const HIDDEN_HTML_STYLE = { display: "none", pointerEvents: "none" } as const;

interface Path {
  points: { device?: string; fixed?: THREE.Vector3 }[];
  color: THREE.Color;
  dimColor: THREE.Color;
  n: number;
  denied: boolean;
  inFocus: boolean;
  phase: number;
}

function makeArcGeometry(): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const pos = new THREE.BufferAttribute(new Float32Array(MAX_ARC_VERTS * 3), 3);
  const col = new THREE.BufferAttribute(new Float32Array(MAX_ARC_VERTS * 3), 3);
  pos.setUsage(THREE.DynamicDrawUsage);
  col.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute("position", pos);
  geo.setAttribute("color", col);
  geo.setDrawRange(0, 0);
  return geo;
}

export function Flows({ house, flows, offsets, upperVisible, threats, zoneFilter = "all", selected = null }: {
  house: House;
  flows: Flow[];
  offsets: { current: [number, number, number][] };
  upperVisible: boolean;
  threats: Set<string>;
  zoneFilter?: ZoneFilter;
  selected?: Selection | null;
}) {
  const focusMesh = useRef<THREE.InstancedMesh>(null);
  const dimMesh = useRef<THREE.InstancedMesh>(null);
  const impactMesh = useRef<THREE.InstancedMesh>(null);

  const byId = useMemo(() => Object.fromEntries(house.devices.map((d) => [d.id, d])), [house]);
  const posById = useMemo(() => {
    const map: Record<string, { x: number; y: number; z: number; floor: number }> = {};
    for (const d of house.devices) {
      const [x, y, z] = devicePosition(d, house);
      map[d.id] = { x, y, z, floor: deviceFloor(d, house) };
    }
    return map;
  }, [house]);
  const threatKey = [...threats].sort().join();
  const selectedDevice = selected?.type === "device" ? selected.id : null;

  const paths = useMemo<Path[]>(() => {
    const out: Path[] = [];
    flows.forEach((f, i) => {
      let src = f.src, dst = f.dst;
      if (f.port === 554 && byId[dst]?.kind === "camera") [src, dst] = [dst, src]; // video flows camera → NAS
      const s = byId[src], d = byId[dst];
      const srcWan = src.startsWith("wan:"), dstWan = dst.startsWith("wan:");
      const rogue = src.startsWith("unknown:");
      if ((!s && !srcWan && !rogue) || (!d && !dstWan)) return;
      const zone = s?.zone ?? d?.zone ?? "main";
      const sameRack = s?.zone === "servers" && d?.zone === "servers";
      const pts: Path["points"] = [srcWan ? { fixed: INTERNET } : rogue ? { fixed: ROGUE } : { device: src }];
      if (f.action === "deny") {
        if (src !== "router") pts.push({ device: "router" });
      } else {
        if (!sameRack && src !== "router" && dst !== "router") pts.push({ device: "router" });
        pts.push(dstWan ? { fixed: INTERNET } : { device: dst });
      }
      if (pts.length < 2) return;

      const matchesZone =
        zoneFilter === "all"
          ? true
          : zoneFilter === "blocked"
            ? f.action === "deny"
            : s?.zone === zoneFilter || d?.zone === zoneFilter;
      const matchesDevice = selectedDevice ? src === selectedDevice || dst === selectedDevice : true;
      const inFocus = matchesZone && matchesDevice;

      const color = f.action === "deny"
        ? DENY
        : rogue || threats.has(src)
          ? THREAT
          : new THREE.Color(ZONE_COLOR[zone]);
      const dimColor = color.clone().multiplyScalar(0.55);

      const n = Math.max(1, Math.min(10, Math.round(1 + Math.log10(1 + f.kbps) * 2)));
      out.push({
        points: pts,
        color,
        dimColor,
        n,
        denied: f.action === "deny",
        inFocus,
        phase: (i * 0.137) % 1,
      });
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flows, byId, threatKey, zoneFilter, selectedDevice]);

  // Pre-allocated geometries & instance colour buffers.
  const focusArcGeo = useMemo(() => makeArcGeometry(), []);
  const dimArcGeo = useMemo(() => makeArcGeometry(), []);
  const focusColors = useMemo(() => new Float32Array(MAX_PARTICLES * 3), []);
  const dimColors = useMemo(() => new Float32Array(MAX_PARTICLES * 3), []);
  const impactColors = useMemo(() => new Float32Array(MAX_IMPACTS * 3), []);

  useEffect(() => () => {
    focusArcGeo.dispose();
    dimArcGeo.dispose();
  }, [focusArcGeo, dimArcGeo]);

  // Track when arc vertex buffers need rebuilding (on paths/visibility/floor-offset change).
  const arcState = useRef<{
    paths: Path[] | null;
    upper: boolean;
    o0: [number, number, number];
    o1: [number, number, number];
  }>({
    paths: null,
    upper: upperVisible,
    o0: [NaN, NaN, NaN],
    o1: [NaN, NaN, NaN],
  });

  const tmp = useMemo(() => new THREE.Object3D(), []);
  const a = useMemo(() => new THREE.Vector3(), []);
  const b = useMemo(() => new THREE.Vector3(), []);
  const mid = useMemo(() => new THREE.Vector3(), []);
  const imp = useMemo(() => new THREE.Vector3(), []);

  const pos = (p: Path["points"][number], out: THREE.Vector3): boolean => {
    if (p.fixed) { out.copy(p.fixed); return true; }
    const dp = posById[p.device!];
    if (!dp) return false;
    if (dp.floor === 1 && !upperVisible) return false;
    const o = offsets.current[dp.floor];
    out.set(dp.x + o[0], dp.y + o[1], dp.z + o[2]);
    return true;
  };

  useFrame(({ clock }) => {
    const fm = focusMesh.current;
    const dm = dimMesh.current;
    const im = impactMesh.current;
    if (!fm || !dm || !im) return;

    // 1. Rebuild batched arc geometries only when flows, focus, or floor offsets change.
    const o0 = offsets.current[0];
    const o1 = offsets.current[1];
    const st = arcState.current;
    const moved =
      Math.abs(o0[0] - st.o0[0]) > 1e-4 || Math.abs(o0[1] - st.o0[1]) > 1e-4 || Math.abs(o0[2] - st.o0[2]) > 1e-4 ||
      Math.abs(o1[0] - st.o1[0]) > 1e-4 || Math.abs(o1[1] - st.o1[1]) > 1e-4 || Math.abs(o1[2] - st.o1[2]) > 1e-4;

    if (st.paths !== paths || st.upper !== upperVisible || moved) {
      st.paths = paths;
      st.upper = upperVisible;
      st.o0[0] = o0[0]; st.o0[1] = o0[1]; st.o0[2] = o0[2];
      st.o1[0] = o1[0]; st.o1[1] = o1[1]; st.o1[2] = o1[2];

      const fPos = focusArcGeo.attributes.position as THREE.BufferAttribute;
      const fCol = focusArcGeo.attributes.color as THREE.BufferAttribute;
      const dPos = dimArcGeo.attributes.position as THREE.BufferAttribute;
      const dCol = dimArcGeo.attributes.color as THREE.BufferAttribute;
      const fP = fPos.array as Float32Array;
      const fC = fCol.array as Float32Array;
      const dP = dPos.array as Float32Array;
      const dC = dCol.array as Float32Array;

      let fv = 0;
      let dv = 0;

      for (const p of paths) {
        const segs = p.points.length - 1;
        const arrP = p.inFocus ? fP : dP;
        const arrC = p.inFocus ? fC : dC;
        const col = p.inFocus ? p.color : p.dimColor;

        for (let s = 0; s < segs; s++) {
          const curVerts = p.inFocus ? fv : dv;
          if (curVerts + ARC_STEPS * 2 > MAX_ARC_VERTS) break;
          if (!pos(p.points[s], a) || !pos(p.points[s + 1], b)) continue;

          mid.copy(a).lerp(b, 0.5);
          mid.y += 0.6 + a.distanceTo(b) * 0.12;

          let vi = curVerts * 3;
          let prevX = a.x, prevY = a.y, prevZ = a.z;
          for (let step = 1; step <= ARC_STEPS; step++) {
            const v = step / ARC_STEPS;
            const w = 1 - v;
            const nx = w * w * a.x + 2 * w * v * mid.x + v * v * b.x;
            const ny = w * w * a.y + 2 * w * v * mid.y + v * v * b.y;
            const nz = w * w * a.z + 2 * w * v * mid.z + v * v * b.z;

            arrP[vi] = prevX; arrP[vi + 1] = prevY; arrP[vi + 2] = prevZ;
            arrC[vi] = col.r; arrC[vi + 1] = col.g; arrC[vi + 2] = col.b;
            vi += 3;

            arrP[vi] = nx; arrP[vi + 1] = ny; arrP[vi + 2] = nz;
            arrC[vi] = col.r; arrC[vi + 1] = col.g; arrC[vi + 2] = col.b;
            vi += 3;

            prevX = nx; prevY = ny; prevZ = nz;
          }

          if (p.inFocus) fv += ARC_STEPS * 2;
          else dv += ARC_STEPS * 2;
        }
      }

      focusArcGeo.setDrawRange(0, fv);
      fPos.needsUpdate = true;
      fCol.needsUpdate = true;

      dimArcGeo.setDrawRange(0, dv);
      dPos.needsUpdate = true;
      dCol.needsUpdate = true;
    }

    // 2. Animate particles along arcs + short impact flashes at the firewall for denied flows.
    let fk = 0;
    let dk = 0;
    let ik = 0;
    const t0 = clock.elapsedTime * SPEED;

    for (const p of paths) {
      const segs = p.points.length - 1;
      for (let j = 0; j < p.n; j++) {
        if (p.inFocus && fk >= MAX_PARTICLES) break;
        if (!p.inFocus && dk >= MAX_PARTICLES) break;

        const u = (t0 + p.phase + j / p.n) % 1; // 0..1 along the whole path
        const s = Math.min(segs - 1, Math.floor(u * segs));
        const v = u * segs - s;
        if (!pos(p.points[s], a) || !pos(p.points[s + 1], b)) continue;

        mid.copy(a).lerp(b, 0.5);
        mid.y += 0.6 + a.distanceTo(b) * 0.12;
        const w = 1 - v;
        tmp.position.set(
          w * w * a.x + 2 * w * v * mid.x + v * v * b.x,
          w * w * a.y + 2 * w * v * mid.y + v * v * b.y,
          w * w * a.z + 2 * w * v * mid.z + v * v * b.z,
        );

        const isImpactWindow = p.denied && s === segs - 1 && v >= 0.84;
        const fade = p.denied && s === segs - 1 ? 1 - v * 0.5 : 1;

        if (p.inFocus) {
          tmp.scale.setScalar(fade);
          tmp.updateMatrix();
          fm.setMatrixAt(fk, tmp.matrix);
          fm.setColorAt(fk, p.color);
          fk++;

          if (isImpactWindow && ik < MAX_IMPACTS) {
            const e = (v - 0.84) / 0.16;
            const burst = Math.sin(e * Math.PI);
            imp.copy(mid).sub(b);
            const len = imp.length();
            if (len > 1e-3) imp.multiplyScalar(Math.min(0.75, len * 0.25) / len);
            imp.add(b);
            tmp.position.copy(imp);
            tmp.scale.setScalar(0.35 + burst * 1.15);
            tmp.updateMatrix();
            im.setMatrixAt(ik, tmp.matrix);
            im.setColorAt(ik, IMPACT_COLOR);
            ik++;
          }
        } else {
          tmp.scale.setScalar(fade * 0.58);
          tmp.updateMatrix();
          dm.setMatrixAt(dk, tmp.matrix);
          dm.setColorAt(dk, p.dimColor);
          dk++;
        }
      }
    }

    fm.count = fk;
    fm.instanceMatrix.needsUpdate = true;
    if (fm.instanceColor) fm.instanceColor.needsUpdate = true;

    dm.count = dk;
    dm.instanceMatrix.needsUpdate = true;
    if (dm.instanceColor) dm.instanceColor.needsUpdate = true;

    im.count = ik;
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
  });

  const anyWan = flows.some((f) => f.dst.startsWith("wan:") || f.src.startsWith("wan:"));
  const rogue = flows.find((f) => f.src.startsWith("unknown:"));
  const anyDenied = flows.some((f) => f.action === "deny");
  const routerSpec = byId.router;
  const routerPos = routerSpec ? devicePosition(routerSpec, house) : null;
  const routerFloor = routerSpec ? deviceFloor(routerSpec, house) : 0;

  return (
    <>
      {/* Batched curved arc lines (in-focus and dimmed) */}
      <lineSegments geometry={focusArcGeo} frustumCulled={false} renderOrder={2}>
        <lineBasicMaterial vertexColors transparent opacity={0.38} depthWrite={false} toneMapped={false} />
      </lineSegments>
      <lineSegments geometry={dimArcGeo} frustumCulled={false} renderOrder={1}>
        <lineBasicMaterial vertexColors transparent opacity={0.07} depthWrite={false} toneMapped={false} />
      </lineSegments>

      {/* Instanced particles (in-focus bright + out-of-focus dimmed/shrunk) */}
      <instancedMesh ref={focusMesh} args={[undefined, undefined, MAX_PARTICLES]} frustumCulled={false} renderOrder={3}>
        <sphereGeometry args={[0.07, 8, 6]} />
        <instancedBufferAttribute attach="instanceColor" args={[focusColors, 3]} />
        <meshBasicMaterial toneMapped={false} />
      </instancedMesh>
      <instancedMesh ref={dimMesh} args={[undefined, undefined, MAX_PARTICLES]} frustumCulled={false} renderOrder={2}>
        <sphereGeometry args={[0.07, 8, 6]} />
        <instancedBufferAttribute attach="instanceColor" args={[dimColors, 3]} />
        <meshBasicMaterial transparent opacity={0.16} depthWrite={false} toneMapped={false} />
      </instancedMesh>

      {/* Short red impact flashes at the firewall for denied flows */}
      <instancedMesh ref={impactMesh} args={[undefined, undefined, MAX_IMPACTS]} frustumCulled={false} renderOrder={4}>
        <sphereGeometry args={[0.16, 10, 8]} />
        <instancedBufferAttribute attach="instanceColor" args={[impactColors, 3]} />
        <meshBasicMaterial
          transparent
          opacity={0.85}
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          toneMapped={false}
        />
      </instancedMesh>

      <group position={INTERNET} visible={anyWan} userData={{ dynamic: true }}>
        <mesh>
          <icosahedronGeometry args={[0.7, 1]} />
          <meshStandardMaterial color="#64748b" emissive="#38bdf8" emissiveIntensity={0.4} wireframe />
        </mesh>
        <Html center position={[0, 1.2, 0]} distanceFactor={18} zIndexRange={[25, 21]} style={anyWan ? undefined : HIDDEN_HTML_STYLE}>
          {anyWan ? <span className="net-tag">🌐 Internet</span> : null}
        </Html>
      </group>
      <group position={ROGUE} visible={Boolean(rogue)} userData={{ dynamic: true }}>
        <mesh>
          <octahedronGeometry args={[0.28]} />
          <meshStandardMaterial color="#ef4444" emissive="#ef4444" emissiveIntensity={2} />
        </mesh>
        <Html center position={[0, 0.8, 0]} distanceFactor={16} zIndexRange={[25, 21]} style={rogue ? undefined : HIDDEN_HTML_STYLE}>
          {rogue ? <span className="net-tag rogue">❓ Unknown device {rogue.src.slice(8)}</span> : null}
        </Html>
      </group>
      {routerPos && (
        <Firewall position={routerPos} offsets={offsets} floor={routerFloor} blocking={anyDenied} />
      )}
    </>
  );
}
