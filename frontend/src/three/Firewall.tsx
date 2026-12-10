/**
 * 3D firewall shield rendered around the garage router/gateway.
 * Calm translucent emerald dome + slowly rotating orbital ring during normal
 * operation; pulses red with repeating expanding ripple rings whenever the
 * latest flow window contains denied connections.
 */
import { Html } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";

const CALM_COLOR = new THREE.Color("#10b981");
const ALERT_COLOR = new THREE.Color("#ef4444");
const DOME_RADIUS = 0.9;

export function Firewall({ position, offsets, floor, blocking }: {
  position: [number, number, number];
  offsets: { current: [number, number, number][] };
  floor: number;
  blocking: boolean;
}) {
  const rootRef = useRef<THREE.Group>(null);
  const ringGroupRef = useRef<THREE.Group>(null);
  const domeMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const wireMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const ringMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const arcMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const arc2MatRef = useRef<THREE.MeshBasicMaterial>(null);
  const ripple0Ref = useRef<THREE.Mesh>(null);
  const ripple1Ref = useRef<THREE.Mesh>(null);
  const ripple0MatRef = useRef<THREE.MeshBasicMaterial>(null);
  const ripple1MatRef = useRef<THREE.MeshBasicMaterial>(null);

  const alertLevel = useRef(blocking ? 1 : 0);
  const workColor = useMemo(() => new THREE.Color(), []);

  useFrame(({ clock }, dt) => {
    const t = clock.elapsedTime;
    const o = offsets.current[floor];
    if (rootRef.current && o) {
      rootRef.current.position.set(position[0] + o[0], position[1] + o[1], position[2] + o[2]);
    }

    const k = 1 - Math.exp(-dt * 6);
    alertLevel.current += ((blocking ? 1 : 0) - alertLevel.current) * k;
    const a = alertLevel.current;

    workColor.copy(CALM_COLOR).lerp(ALERT_COLOR, a);
    const pulse = 0.5 + 0.5 * Math.sin(t * 7.5);
    const breathe = 0.5 + 0.5 * Math.sin(t * 1.8);

    if (domeMatRef.current) {
      domeMatRef.current.color.copy(workColor);
      const calmOp = 0.11 + breathe * 0.03;
      const alertOp = 0.18 + pulse * 0.16;
      domeMatRef.current.opacity = THREE.MathUtils.lerp(calmOp, alertOp, a);
    }

    if (wireMatRef.current) {
      wireMatRef.current.color.copy(workColor);
      wireMatRef.current.opacity = THREE.MathUtils.lerp(0.14, 0.28 + pulse * 0.16, a);
    }

    if (ringGroupRef.current) {
      ringGroupRef.current.rotation.y += dt * THREE.MathUtils.lerp(0.55, 1.75, a);
    }
    if (ringMatRef.current) {
      ringMatRef.current.color.copy(workColor);
      ringMatRef.current.opacity = THREE.MathUtils.lerp(0.55, 0.88, a);
    }
    if (arcMatRef.current) {
      arcMatRef.current.color.copy(workColor);
      arcMatRef.current.opacity = THREE.MathUtils.lerp(0.75, 0.95, a);
    }
    if (arc2MatRef.current) {
      arc2MatRef.current.color.copy(workColor);
      arc2MatRef.current.opacity = THREE.MathUtils.lerp(0.75, 0.95, a);
    }

    // Expanding ripple rings while blocking continues.
    const ripples: [THREE.Mesh | null, THREE.MeshBasicMaterial | null, number][] = [
      [ripple0Ref.current, ripple0MatRef.current, 0],
      [ripple1Ref.current, ripple1MatRef.current, 0.5],
    ];
    for (const [mesh, mat, offset] of ripples) {
      if (!mesh || !mat) continue;
      if (a < 0.02) {
        mesh.visible = false;
        continue;
      }
      mesh.visible = true;
      const u = (t * 0.85 + offset) % 1;
      mesh.scale.setScalar(1 + u * 1.55);
      mat.opacity = 0.72 * (1 - u) * a;
    }
  });

  return (
    <group ref={rootRef} position={position}>
      {/* Translucent protective dome */}
      <mesh position={[0, -0.15, 0]} renderOrder={2}>
        <sphereGeometry args={[DOME_RADIUS, 32, 18, 0, Math.PI * 2, 0, Math.PI * 0.56]} />
        <meshBasicMaterial
          ref={domeMatRef}
          color="#10b981"
          transparent
          opacity={0.12}
          side={THREE.DoubleSide}
          depthWrite={false}
          toneMapped={false}
        />
      </mesh>

      {/* Subtle geodesic wireframe lattice */}
      <mesh position={[0, -0.15, 0]} renderOrder={2}>
        <sphereGeometry args={[DOME_RADIUS + 0.01, 16, 8, 0, Math.PI * 2, 0, Math.PI * 0.56]} />
        <meshBasicMaterial
          ref={wireMatRef}
          color="#10b981"
          wireframe
          transparent
          opacity={0.14}
          depthWrite={false}
          toneMapped={false}
        />
      </mesh>

      {/* Slowly rotating base ring & orbital arc accents */}
      <group ref={ringGroupRef} position={[0, -0.12, 0]}>
        <mesh rotation={[Math.PI / 2, 0, 0]} renderOrder={3}>
          <torusGeometry args={[DOME_RADIUS, 0.022, 8, 48]} />
          <meshBasicMaterial
            ref={ringMatRef}
            color="#10b981"
            transparent
            opacity={0.55}
            depthWrite={false}
            toneMapped={false}
          />
        </mesh>
        <mesh rotation={[Math.PI / 2, 0, 0]} renderOrder={3}>
          <torusGeometry args={[DOME_RADIUS + 0.08, 0.018, 8, 32, Math.PI * 0.55]} />
          <meshBasicMaterial
            ref={arcMatRef}
            color="#10b981"
            transparent
            opacity={0.75}
            depthWrite={false}
            toneMapped={false}
          />
        </mesh>
        <mesh rotation={[Math.PI / 2, 0, Math.PI]} renderOrder={3}>
          <torusGeometry args={[DOME_RADIUS + 0.08, 0.018, 8, 32, Math.PI * 0.55]} />
          <meshBasicMaterial
            ref={arc2MatRef}
            color="#10b981"
            transparent
            opacity={0.75}
            depthWrite={false}
            toneMapped={false}
          />
        </mesh>
      </group>

      {/* Expanding red ripple rings when blocking */}
      <mesh ref={ripple0Ref} position={[0, -0.1, 0]} rotation={[-Math.PI / 2, 0, 0]} visible={false} renderOrder={3}>
        <ringGeometry args={[DOME_RADIUS * 0.88, DOME_RADIUS * 0.98, 48]} />
        <meshBasicMaterial
          ref={ripple0MatRef}
          color="#ef4444"
          transparent
          opacity={0}
          side={THREE.DoubleSide}
          depthWrite={false}
          toneMapped={false}
        />
      </mesh>
      <mesh ref={ripple1Ref} position={[0, -0.1, 0]} rotation={[-Math.PI / 2, 0, 0]} visible={false} renderOrder={3}>
        <ringGeometry args={[DOME_RADIUS * 0.88, DOME_RADIUS * 0.98, 48]} />
        <meshBasicMaterial
          ref={ripple1MatRef}
          color="#ef4444"
          transparent
          opacity={0}
          side={THREE.DoubleSide}
          depthWrite={false}
          toneMapped={false}
        />
      </mesh>

      <Html center position={[0, 1.12, 0]} distanceFactor={16} zIndexRange={[25, 21]}>
        <span className={`net-tag fw ${blocking ? "blocking" : ""}`}>🛡 Firewall</span>
      </Html>
    </group>
  );
}
