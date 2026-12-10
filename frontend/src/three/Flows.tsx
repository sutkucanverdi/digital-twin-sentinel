/**
 * The router's connection log as moving light: every connection of the last
 * minute becomes a stream of particles. Traffic between zones goes through the
 * router/firewall in the garage (that is where segmentation happens); traffic
 * to the internet leaves through it to a cloud above the house. Blocked
 * connections stop at the firewall in red.
 */
import { Html } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import { ZONE_COLOR } from "../devices";
import type { Flow, House } from "../types";
import { deviceFloor, devicePosition } from "./placement";

const MAX = 1400;
const INTERNET = new THREE.Vector3(9, 13, -9);
const ROGUE = new THREE.Vector3(12.5, 0.6, -3.2); // an unknown client, out by the front door
const THREAT = new THREE.Color("#f43f5e");
const SPEED = 0.32; // path fractions per second

interface Path {
  points: { device?: string; fixed?: THREE.Vector3 }[];
  color: THREE.Color;
  n: number;
  denied: boolean;
  phase: number;
}

export function Flows({ house, flows, offsets, upperVisible, threats }: {
  house: House; flows: Flow[]; offsets: { current: [number, number, number][] }; upperVisible: boolean;
  threats: Set<string>;
}) {
  const mesh = useRef<THREE.InstancedMesh>(null);
  const byId = useMemo(() => Object.fromEntries(house.devices.map((d) => [d.id, d])), [house]);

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
      if (!sameRack && src !== "router" && dst !== "router") pts.push({ device: "router" });
      if (f.action === "allow") pts.push(dstWan ? { fixed: INTERNET } : { device: dst });
      if (pts.length < 2) return;
      const n = Math.max(1, Math.min(10, Math.round(1 + Math.log10(1 + f.kbps) * 2)));
      out.push({
        points: pts,
        color: f.action === "deny" ? new THREE.Color("#ef4444")
          : rogue || threats.has(src) ? THREAT : new THREE.Color(ZONE_COLOR[zone]),
        n,
        denied: f.action === "deny",
        phase: (i * 0.137) % 1,
      });
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flows, byId, [...threats].sort().join()]);

  const tmp = useMemo(() => new THREE.Object3D(), []);
  const a = useMemo(() => new THREE.Vector3(), []);
  const b = useMemo(() => new THREE.Vector3(), []);
  const mid = useMemo(() => new THREE.Vector3(), []);

  const pos = (p: Path["points"][number], out: THREE.Vector3): boolean => {
    if (p.fixed) { out.copy(p.fixed); return true; }
    const d = byId[p.device!];
    if (!d) return false;
    const f = deviceFloor(d, house);
    if (f === 1 && !upperVisible) return false;
    const [x, y, z] = devicePosition(d, house);
    const o = offsets.current[f];
    out.set(x + o[0], y + o[1], z + o[2]);
    return true;
  };

  useFrame(({ clock }) => {
    const m = mesh.current;
    if (!m) return;
    let k = 0;
    const t0 = clock.elapsedTime * SPEED;
    for (const p of paths) {
      const segs = p.points.length - 1;
      for (let j = 0; j < p.n && k < MAX; j++) {
        const u = (t0 + p.phase + j / p.n) % 1; // 0..1 along the whole path
        const s = Math.min(segs - 1, Math.floor(u * segs));
        const v = u * segs - s;
        if (!pos(p.points[s], a) || !pos(p.points[s + 1], b)) continue;
        // a gentle arc above the straight line
        mid.copy(a).lerp(b, 0.5);
        mid.y += 0.6 + a.distanceTo(b) * 0.12;
        const w = 1 - v;
        tmp.position.set(
          w * w * a.x + 2 * w * v * mid.x + v * v * b.x,
          w * w * a.y + 2 * w * v * mid.y + v * v * b.y,
          w * w * a.z + 2 * w * v * mid.z + v * v * b.z,
        );
        const fade = p.denied && s === segs - 1 ? 1 - v * 0.6 : 1;
        tmp.scale.setScalar(fade);
        tmp.updateMatrix();
        m.setMatrixAt(k, tmp.matrix);
        m.setColorAt(k, p.color);
        k++;
      }
    }
    m.count = k;
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
  });

  const anyWan = flows.some((f) => f.dst.startsWith("wan:") || f.src.startsWith("wan:"));
  const rogue = flows.find((f) => f.src.startsWith("unknown:"));
  const router = byId.router ? devicePosition(byId.router, house) : null;
  return (
    <>
      <instancedMesh ref={mesh} args={[undefined, undefined, MAX]} frustumCulled={false}>
        <sphereGeometry args={[0.07, 8, 6]} />
        <instancedBufferAttribute attach="instanceColor" args={[new Float32Array(MAX * 3), 3]} />
        <meshBasicMaterial toneMapped={false} />
      </instancedMesh>
      {anyWan && (
        <group position={INTERNET}>
          <mesh>
            <icosahedronGeometry args={[0.7, 1]} />
            <meshStandardMaterial color="#64748b" emissive="#38bdf8" emissiveIntensity={0.4} wireframe />
          </mesh>
          <Html center position={[0, 1.2, 0]} distanceFactor={18} zIndexRange={[25, 21]}><span className="net-tag">🌐 Internet</span></Html>
        </group>
      )}
      {rogue && (
        <group position={ROGUE}>
          <mesh>
            <octahedronGeometry args={[0.28]} />
            <meshStandardMaterial color="#ef4444" emissive="#ef4444" emissiveIntensity={2} />
          </mesh>
          <Html center position={[0, 0.8, 0]} distanceFactor={16} zIndexRange={[25, 21]}>
            <span className="net-tag rogue">❓ Unknown device {rogue.src.slice(8)}</span>
          </Html>
        </group>
      )}
      {router && (
        <Html center position={[router[0], router[1] + 1.1, router[2]]} distanceFactor={16} zIndexRange={[25, 21]}>
          <span className="net-tag fw">🛡 Firewall</span>
        </Html>
      )}
    </>
  );
}
