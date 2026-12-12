import { useGLTF } from "@react-three/drei";
import { Component, memo, useEffect, useLayoutEffect, useMemo, type ReactNode } from "react";
import * as THREE from "three";

export type FitMode = "contain" | "width" | "height" | "footprint";

interface ModelMetrics {
  size: THREE.Vector3;
  center: THREE.Vector3;
  minY: number;
  /** +1 if named front parts have greater Z than back/rear parts, -1 if opposite, 0 if unknown. */
  frontZSign: number;
}

const SHADOW_SIZE_THRESHOLD = 0.4;
const FLAT_SHADOW_HEIGHT_THRESHOLD = 0.08;
const ORIGIN: [number, number, number] = [0, 0, 0];

const metricsCache = new Map<string, ModelMetrics>();
const styledMaterials = new WeakSet<THREE.Material>();
const fabricOverrideCache = new WeakMap<THREE.Material, Map<string, THREE.Material>>();
const _tmpBox = new THREE.Box3();
const _tmpCenter = new THREE.Vector3();
const _hsl = { h: 0, s: 0, l: 0 };

type FabricVariant = "main" | "dark" | "light";

const FABRIC_PALETTE: Record<string, [string, string, string]> = {
  loungeSofa: ["#b9b2a7", "#9f988d", "#dbd5cb"],
  loungeChair: ["#4a4d52", "#3b3e42", "#5d6168"],
  loungeChairRelax: ["#e7e2d8", "#d6d0c4", "#efece6"],
  chairDesk: ["#4a4d52", "#3b3e42", "#5d6168"],
  chairCushion: ["#b9b2a7", "#9f988d", "#e7e2d8"],
  bedDouble: ["#c4beb4", "#969086", "#efece6"],
  bedSingle: ["#c4beb4", "#969086", "#efece6"],
  rugRectangle: ["#ada599", "#8c8478", "#dbd5cb"],
  rugRound: ["#ada599", "#8c8478", "#dbd5cb"],
};

const TREE_FOLIAGE_PALETTE: Record<string, [string, string]> = {
  tree_oak: ["#56853e", "#477033"],
  tree_default: ["#639445", "#4f7d3a"],
  tree_detailed: ["#4f7d3a", "#5f8e42"],
};

function assetBaseName(url: string): string {
  const slash = url.lastIndexOf("/");
  const file = slash >= 0 ? url.slice(slash + 1) : url;
  const dot = file.lastIndexOf(".");
  return dot >= 0 ? file.slice(0, dot) : file;
}

function styleNatureMaterial(mat: THREE.MeshStandardMaterial, asset: string) {
  const name = (mat.name || "").toLowerCase();
  mat.color.getHSL(_hsl);

  if (asset.startsWith("tree_")) {
    const isLeafNamed =
      name.includes("leaf") ||
      name.includes("foliage") ||
      name.includes("green") ||
      name.includes("crown") ||
      name.includes("canopy");
    const isTrunk =
      !isLeafNamed &&
      (name.includes("wood") ||
        name.includes("bark") ||
        name.includes("trunk") ||
        name.includes("log") ||
        name.includes("branch") ||
        name.includes("brown") ||
        (_hsl.h <= 0.14 && _hsl.s > 0.08));

    if (isTrunk) {
      mat.color.set(name.includes("dark") ? "#5d412b" : "#6e4e35");
      mat.roughness = 0.9;
      mat.metalness = 0;
    } else {
      const [primary, secondary] = TREE_FOLIAGE_PALETTE[asset] ?? ["#588840", "#4b7636"];
      mat.color.set(name.includes("dark") || _hsl.l < 0.4 ? secondary : primary);
      mat.roughness = 0.85;
      mat.metalness = 0;
    }
    mat.needsUpdate = true;
    return;
  }

  if (asset.startsWith("plant_bush")) {
    const isWood =
      name.includes("wood") ||
      name.includes("bark") ||
      name.includes("trunk") ||
      name.includes("branch") ||
      name.includes("brown") ||
      (_hsl.h <= 0.14 && _hsl.s > 0.12 && _hsl.l < 0.45);
    if (isWood) {
      mat.color.set("#5e422c");
    } else {
      // Natural green slightly darker than the lawn (#78a86a), matte so facets never gleam like crystals.
      mat.color.set(name.includes("dark") ? "#3c5f2e" : "#466e35");
    }
    mat.roughness = 0.9;
    mat.metalness = 0;
    mat.needsUpdate = true;
    return;
  }

  if (asset.startsWith("flower_")) {
    const isFoliage =
      name.includes("leaf") ||
      name.includes("foliage") ||
      name.includes("stem") ||
      name.includes("green") ||
      name.includes("plant") ||
      name.includes("grass") ||
      (_hsl.h >= 0.19 && _hsl.h <= 0.52 && _hsl.s > 0.08);
    if (isFoliage) {
      mat.color.set("#4d783c");
      mat.roughness = 0.85;
    } else if (name.includes("center") || name.includes("yellow") || (_hsl.h >= 0.1 && _hsl.h < 0.19)) {
      mat.color.set("#d9aa36");
      mat.roughness = 0.8;
    } else if (name.includes("red") || asset.includes("red")) {
      mat.color.set("#be4246");
      mat.roughness = 0.8;
    } else if (name.includes("purple") || asset.includes("purple")) {
      mat.color.set("#7d589c");
      mat.roughness = 0.8;
    } else if (asset.includes("yellow")) {
      mat.color.set("#d9aa36");
      mat.roughness = 0.8;
    } else {
      _hsl.l = THREE.MathUtils.clamp(_hsl.l, 0.22, 0.65);
      mat.color.setHSL(_hsl.h, _hsl.s, _hsl.l);
      mat.roughness = 0.8;
    }
    mat.metalness = 0;
    mat.needsUpdate = true;
  }
}

function styleFurnitureMaterial(mat: THREE.MeshStandardMaterial, asset: string) {
  const name = (mat.name || "").toLowerCase();
  const assetLower = asset.toLowerCase();
  mat.color.getHSL(_hsl);

  // Mirrors
  if (name.includes("mirror")) {
    mat.color.set("#d0d8e0");
    mat.roughness = 0.1;
    mat.metalness = 0.75;
    mat.needsUpdate = true;
    return;
  }

  // Translucent glass
  if (name.includes("glass") || name.includes("window") || (mat.transparent && mat.opacity < 0.95)) {
    mat.roughness = 0.1;
    mat.metalness = 0.15;
    mat.needsUpdate = true;
    return;
  }

  // Indoor plant leaves
  if (
    name.includes("leaf") ||
    name.includes("plant") ||
    name.includes("foliage") ||
    (assetLower.includes("plant") && _hsl.h >= 0.19 && _hsl.h <= 0.52 && _hsl.s > 0.08)
  ) {
    mat.color.set("#4c7a3e");
    mat.roughness = 0.85;
    mat.metalness = 0;
    mat.needsUpdate = true;
    return;
  }

  // Metals -> clean light grey (or dark grey for dark metal accents)
  if (
    name.includes("metal") ||
    name.includes("steel") ||
    name.includes("chrome") ||
    name.includes("iron") ||
    name.includes("silver") ||
    mat.metalness > 0.35
  ) {
    if (name.includes("dark") || _hsl.l < 0.32) {
      mat.color.set("#4b5058");
      mat.roughness = 0.45;
      mat.metalness = 0.45;
    } else {
      mat.color.set("#b8bec5");
      mat.roughness = 0.4;
      mat.metalness = 0.45;
    }
    mat.needsUpdate = true;
    return;
  }

  // Woods -> natural oak / walnut
  if (
    name.includes("wood") ||
    name.includes("oak") ||
    name.includes("walnut") ||
    name.includes("bark") ||
    name.includes("timber")
  ) {
    if (name.includes("dark") || _hsl.l < 0.38) {
      mat.color.set("#6e4f37");
    } else if (name.includes("light") || _hsl.l > 0.62) {
      mat.color.set("#c29b70");
    } else {
      mat.color.set("#a67b52");
    }
    mat.roughness = 0.75;
    mat.metalness = 0;
    mat.needsUpdate = true;
    return;
  }

  // Fabrics, carpets, cushions & any pinkish/salmon upholstery
  const isNamedFabric =
    name.includes("carpet") ||
    name.includes("fabric") ||
    name.includes("cloth") ||
    name.includes("cushion") ||
    name.includes("pillow") ||
    name.includes("blanket") ||
    name.includes("linen") ||
    name.includes("seat") ||
    name.includes("upholster");
  const isPinkish =
    _hsl.s > 0.1 &&
    (_hsl.h < 0.06 || _hsl.h > 0.84) &&
    _hsl.l > 0.28 &&
    _hsl.l < 0.88;

  if (isNamedFabric || (isPinkish && !assetLower.includes("book") && !assetLower.includes("plant"))) {
    const [mainHex, darkHex, lightHex] = FABRIC_PALETTE[asset] ?? ["#b9b2a7", "#9f988d", "#efece6"];
    let variant: FabricVariant = "main";
    if (name.includes("white") || name.includes("pillow") || name.includes("sheet")) {
      variant = "light";
      mat.color.set(lightHex);
    } else if (name.includes("dark")) {
      variant = "dark";
      mat.color.set(darkHex);
    } else {
      mat.color.set(mainHex);
    }
    mat.roughness = 0.85;
    mat.metalness = 0;
    mat.userData.isFabric = true;
    mat.userData.fabricVariant = variant;
    mat.needsUpdate = true;
    return;
  }

  // Whites & ceramics -> soft warm white
  if (
    name.includes("white") ||
    name.includes("ceramic") ||
    name.includes("porcelain") ||
    (_hsl.s < 0.12 && _hsl.l >= 0.78)
  ) {
    mat.color.set("#efece6");
    mat.roughness = 0.7;
    mat.metalness = 0;
    mat.needsUpdate = true;
    return;
  }

  // Blacks & dark bezels / screens
  if (name.includes("black") || (_hsl.s < 0.15 && _hsl.l <= 0.18)) {
    mat.color.set("#262a30");
    mat.roughness = 0.5;
    mat.metalness = 0.1;
    mat.needsUpdate = true;
    return;
  }

  // Unnamed warm wood-brown furniture tones
  if (_hsl.h >= 0.04 && _hsl.h <= 0.13 && _hsl.s > 0.15 && !assetLower.includes("book")) {
    if (_hsl.l < 0.38) {
      mat.color.set("#6e4f37");
    } else if (_hsl.l > 0.62) {
      mat.color.set("#c29b70");
    } else {
      mat.color.set("#a67b52");
    }
    mat.roughness = 0.75;
    mat.metalness = 0;
    mat.needsUpdate = true;
    return;
  }

  // Keep remaining accent colours saturated and natural (no global desaturation)
  if (_hsl.l > 0.84) {
    _hsl.l = 0.84;
    mat.color.setHSL(_hsl.h, _hsl.s, _hsl.l);
  }
  mat.roughness = 0.75;
  mat.metalness = 0;
  mat.needsUpdate = true;
}

function styleSharedMaterial(mat: THREE.Material, url: string) {
  if (!(mat instanceof THREE.MeshStandardMaterial)) return;
  if (styledMaterials.has(mat)) return;
  styledMaterials.add(mat);

  if (mat.map) {
    mat.roughness = THREE.MathUtils.clamp(mat.roughness, 0.35, 0.55);
    mat.metalness = THREE.MathUtils.clamp(mat.metalness, 0.15, 0.3);
    mat.needsUpdate = true;
    return;
  }

  const asset = assetBaseName(url);
  if (url.includes("/nature/")) {
    styleNatureMaterial(mat, asset);
    return;
  }
  if (url.includes("/furniture/")) {
    styleFurnitureMaterial(mat, asset);
    return;
  }

  // Fallback for other flat-colour models
  const isMetal = mat.metalness > 0.35;
  const rough = isMetal
    ? THREE.MathUtils.clamp(mat.roughness, 0.35, 0.55)
    : THREE.MathUtils.clamp(Math.max(mat.roughness, 0.7), 0.7, 0.9);
  mat.roughness = Math.round(rough * 20) / 20;
  mat.metalness = Math.round(THREE.MathUtils.clamp(mat.metalness, 0, 0.55) * 20) / 20;
  mat.needsUpdate = true;
}

function getFabricOverrideMaterial(orig: THREE.Material, hex: string): THREE.Material {
  const variant = (orig.userData?.fabricVariant as FabricVariant | undefined) ?? "main";
  const key = `${hex}|${variant}`;
  let byKey = fabricOverrideCache.get(orig);
  if (!byKey) {
    byKey = new Map();
    fabricOverrideCache.set(orig, byKey);
  }
  let cached = byKey.get(key);
  if (!cached) {
    cached = orig.clone();
    if (cached instanceof THREE.MeshStandardMaterial) {
      if (variant === "light") {
        cached.color.set("#efece6");
      } else if (variant === "dark") {
        cached.color.set(hex).multiplyScalar(0.9);
      } else {
        cached.color.set(hex);
      }
      cached.roughness = 0.85;
      cached.metalness = 0;
      cached.needsUpdate = true;
    }
    byKey.set(key, cached);
  }
  return cached;
}

function cloneCarMaterialWithPaint(mat: THREE.Material, paintHex: string): THREE.Material {
  if (!(mat instanceof THREE.MeshStandardMaterial)) return mat;

  if (mat.map) {
    const cloned = mat.clone();
    cloned.color.set("#ffffff");
    cloned.roughness = 0.35;
    cloned.metalness = 0.25;
    const paintColor = new THREE.Color(paintHex);
    cloned.onBeforeCompile = (shader) => {
      shader.uniforms.uCarPaintColor = { value: paintColor };
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform vec3 uCarPaintColor;")
        .replace(
          "#include <map_fragment>",
          `#ifdef USE_MAP
            vec4 sampledDiffuseColor = texture2D( map, vMapUv );
            float cMax = max( sampledDiffuseColor.r, max( sampledDiffuseColor.g, sampledDiffuseColor.b ) );
            float cMin = min( sampledDiffuseColor.r, min( sampledDiffuseColor.g, sampledDiffuseColor.b ) );
            float chroma = cMax - cMin;
            float warmBias = smoothstep( 0.08, 0.22, sampledDiffuseColor.r - sampledDiffuseColor.b );
            float lowBlue = 1.0 - smoothstep( 0.28, 0.52, sampledDiffuseColor.b / max( sampledDiffuseColor.r, 0.001 ) );
            float notPureRed = smoothstep( 0.05, 0.14, sampledDiffuseColor.g / max( sampledDiffuseColor.r, 0.001 ) );
            float hasChroma = smoothstep( 0.08, 0.18, chroma );
            float isPaint = warmBias * lowBlue * notPureRed * hasChroma;
            float luma = dot( sampledDiffuseColor.rgb, vec3( 0.299, 0.587, 0.114 ) );
            float shade = clamp( luma / 0.52, 0.6, 1.15 );
            sampledDiffuseColor.rgb = mix( sampledDiffuseColor.rgb, uCarPaintColor * shade, isPaint );
            diffuseColor *= sampledDiffuseColor;
          #endif`,
        );
    };
    cloned.customProgramCacheKey = () => `car-paint-${paintHex}`;
    cloned.needsUpdate = true;
    return cloned;
  }

  const name = (mat.name || "").toLowerCase();
  const skip =
    name.includes("glass") ||
    name.includes("window") ||
    name.includes("tire") ||
    name.includes("wheel") ||
    name.includes("light") ||
    name.includes("chrome") ||
    name.includes("metal") ||
    name.includes("black") ||
    name.includes("grey") ||
    name.includes("gray");
  mat.color.getHSL(_hsl);
  const isWarmBody =
    !skip &&
    (name.includes("paint") ||
      name.includes("body") ||
      name.includes("car") ||
      name.includes("yellow") ||
      name.includes("orange") ||
      (_hsl.s > 0.22 && _hsl.h >= 0.02 && _hsl.h <= 0.19));

  if (!isWarmBody) return mat;

  const cloned = mat.clone();
  cloned.color.set(paintHex);
  cloned.roughness = 0.35;
  cloned.metalness = 0.25;
  cloned.needsUpdate = true;
  return cloned;
}

function getModelMetrics(url: string, scene: THREE.Object3D): ModelMetrics {
  const cached = metricsCache.get(url);
  if (cached) return cached;

  scene.updateMatrixWorld(true);

  let frontZ = 0;
  let frontN = 0;
  let backZ = 0;
  let backN = 0;

  scene.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      if (Array.isArray(obj.material)) {
        for (let i = 0; i < obj.material.length; i++) styleSharedMaterial(obj.material[i], url);
      } else if (obj.material) {
        styleSharedMaterial(obj.material, url);
      }
    }
    const name = obj.name.toLowerCase();
    if (!name) return;
    if (name.includes("front")) {
      _tmpBox.setFromObject(obj);
      if (!_tmpBox.isEmpty()) {
        _tmpBox.getCenter(_tmpCenter);
        frontZ += _tmpCenter.z;
        frontN++;
      }
    } else if (name.includes("back") || name.includes("rear")) {
      _tmpBox.setFromObject(obj);
      if (!_tmpBox.isEmpty()) {
        _tmpBox.getCenter(_tmpCenter);
        backZ += _tmpCenter.z;
        backN++;
      }
    }
  });

  const box = new THREE.Box3().setFromObject(scene);
  const size = new THREE.Vector3(1, 1, 1);
  const center = new THREE.Vector3(0, 0, 0);
  let minY = 0;
  if (!box.isEmpty()) {
    box.getSize(size);
    box.getCenter(center);
    minY = box.min.y;
    size.set(Math.max(size.x, 1e-4), Math.max(size.y, 1e-4), Math.max(size.z, 1e-4));
  }

  const frontZSign = frontN > 0 && backN > 0 ? Math.sign(frontZ / frontN - backZ / backN) : 0;
  const metrics: ModelMetrics = { size, center, minY, frontZSign };
  metricsCache.set(url, metrics);
  return metrics;
}

export interface ModelProps {
  url: string;
  /** Target [width, height, depth] in metres in the model's local rotated frame. */
  fit: [number, number, number];
  /** How uniform scaling is derived from `fit`. Defaults to "contain". */
  fitMode?: FitMode;
  /** Optional cap on horizontal XZ span in metres (preserves target height while capping wide canopies). */
  maxWidth?: number;
  /** Optional cached override hex for fabric materials on this instance. */
  fabricColor?: string;
  /** Optional body paint hex for a single vehicle instance (clones the car material once). */
  carPaintColor?: string;
  position?: [number, number, number];
  rotationY?: number;
  /** Rotate 90° around Y if the model's XZ aspect ratio is perpendicular to [fit[0], fit[2]]. */
  autoAlignLongAxis?: boolean;
  /** For vehicles: orient detected front parts toward -Z before applying `rotationY`. */
  faceFrontNegZ?: boolean;
  castShadow?: boolean;
  receiveShadow?: boolean;
  userData?: Record<string, unknown>;
  /** Optional children placed at the exact top surface (y = fitted height) of this model. */
  children?: ReactNode;
}

export const Model = memo(function Model({
  url,
  fit,
  fitMode = "contain",
  maxWidth,
  fabricColor,
  carPaintColor,
  position = ORIGIN,
  rotationY = 0,
  autoAlignLongAxis = false,
  faceFrontNegZ = false,
  castShadow = true,
  receiveShadow = true,
  userData,
  children,
}: ModelProps) {
  const gltf = useGLTF(url);
  const metrics = getModelMetrics(url, gltf.scene);

  let extraRotY = 0;
  let effX = metrics.size.x;
  let effZ = metrics.size.z;

  if (autoAlignLongAxis) {
    const modelRatio = Math.max(effX, effZ) / Math.min(effX, effZ);
    const fitRatio = Math.max(fit[0], fit[2]) / Math.min(fit[0], fit[2]);
    if (modelRatio > 1.15 && fitRatio > 1.15 && (effX > effZ) !== (fit[0] > fit[2])) {
      extraRotY += Math.PI / 2;
      const tmp = effX;
      effX = effZ;
      effZ = tmp;
    }
  }

  if (faceFrontNegZ) {
    // Default Kenney car forward is +Z; rotate 180° unless detected front is already -Z.
    if (metrics.frontZSign >= 0) {
      extraRotY += Math.PI;
    }
  }

  const [fw, fh, fd] = fit;
  let scale: number;
  if (fitMode === "height") {
    scale = fh / metrics.size.y;
  } else if (fitMode === "width") {
    scale = fw / effX;
  } else if (fitMode === "footprint") {
    scale = Math.min(fw / effX, fd / effZ);
  } else {
    scale = Math.min(fw / effX, fh / metrics.size.y, fd / effZ);
  }

  const scaleXZ = maxWidth != null ? Math.min(scale, maxWidth / Math.max(effX, effZ)) : scale;
  const fittedW = effX * scaleXZ;
  const fittedH = metrics.size.y * scale;
  const fittedD = effZ * scaleXZ;
  const maxDim = Math.max(fittedW, fittedH, fittedD);
  const shouldCast = castShadow && maxDim >= SHADOW_SIZE_THRESHOLD && fittedH >= FLAT_SHADOW_HEIGHT_THRESHOLD;

  const { cloned, ownedMaterials } = useMemo(() => {
    const c = gltf.scene.clone(true);
    const carMatMap = carPaintColor ? new Map<THREE.Material, THREE.Material>() : null;
    const owned: THREE.Material[] = [];

    const resolveMat = (mat: THREE.Material): THREE.Material => {
      if (carMatMap && carPaintColor) {
        let mapped = carMatMap.get(mat);
        if (!mapped) {
          mapped = cloneCarMaterialWithPaint(mat, carPaintColor);
          carMatMap.set(mat, mapped);
          if (mapped !== mat) owned.push(mapped);
        }
        return mapped;
      }
      if (fabricColor && mat.userData?.isFabric) {
        return getFabricOverrideMaterial(mat, fabricColor);
      }
      return mat;
    };

    c.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = shouldCast;
        obj.receiveShadow = receiveShadow;
        if (carMatMap || fabricColor) {
          if (Array.isArray(obj.material)) {
            obj.material = obj.material.map(resolveMat);
          } else if (obj.material) {
            obj.material = resolveMat(obj.material);
          }
        }
      }
    });
    return { cloned: c, ownedMaterials: owned };
  }, [gltf.scene, shouldCast, receiveShadow, fabricColor, carPaintColor]);

  useEffect(() => () => {
    for (let i = 0; i < ownedMaterials.length; i++) {
      ownedMaterials[i].dispose();
    }
  }, [ownedMaterials]);

  return (
    <group position={position} rotation={[0, rotationY, 0]} userData={userData}>
      <group rotation={[0, extraRotY, 0]} scale={[scaleXZ, scale, scaleXZ]}>
        <group position={[-metrics.center.x, -metrics.minY, -metrics.center.z]}>
          <primitive object={cloned} />
        </group>
      </group>
      {children ? <group position={[0, fittedH, 0]}>{children}</group> : null}
    </group>
  );
});

/** Returns the fitted [width, height, depth] in metres for a loaded GLB with the given fit parameters. */
export function useFittedSize(
  url: string,
  fit: [number, number, number],
  fitMode: FitMode = "contain",
): [number, number, number] {
  const gltf = useGLTF(url);
  const metrics = getModelMetrics(url, gltf.scene);
  const [fw, fh, fd] = fit;
  let scale: number;
  if (fitMode === "height") {
    scale = fh / metrics.size.y;
  } else if (fitMode === "width") {
    scale = fw / metrics.size.x;
  } else if (fitMode === "footprint") {
    scale = Math.min(fw / metrics.size.x, fd / metrics.size.z);
  } else {
    scale = Math.min(fw / metrics.size.x, fh / metrics.size.y, fd / metrics.size.z);
  }
  return [metrics.size.x * scale, metrics.size.y * scale, metrics.size.z * scale];
}

/** Fires `onReady` synchronously after a Suspense group's models have committed. */
export function ReadySignal({ onReady }: { onReady?: () => void }) {
  useLayoutEffect(() => {
    onReady?.();
  }, [onReady]);
  return null;
}

interface BoundaryProps {
  fallback: ReactNode;
  children: ReactNode;
}

interface BoundaryState {
  failed: boolean;
}

/** Keeps the procedural box fallback visible if a GLB request fails. */
export class ModelErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { failed: false };

  static getDerivedStateFromError(): BoundaryState {
    return { failed: true };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export const USED_MODEL_URLS = [
  // Car
  "/models/car/suv-luxury.glb",
  // Furniture
  "/models/furniture/bedDouble.glb",
  "/models/furniture/bedSingle.glb",
  "/models/furniture/cabinetBed.glb",
  "/models/furniture/cabinetBedDrawer.glb",
  "/models/furniture/bathtub.glb",
  "/models/furniture/shower.glb",
  "/models/furniture/toilet.glb",
  "/models/furniture/bathroomSink.glb",
  "/models/furniture/bathroomCabinet.glb",
  "/models/furniture/bathroomMirror.glb",
  "/models/furniture/kitchenCabinet.glb",
  "/models/furniture/kitchenCabinetDrawer.glb",
  "/models/furniture/kitchenSink.glb",
  "/models/furniture/kitchenStoveElectric.glb",
  "/models/furniture/kitchenFridgeLarge.glb",
  "/models/furniture/kitchenCoffeeMachine.glb",
  "/models/furniture/hoodModern.glb",
  "/models/furniture/kitchenBar.glb",
  "/models/furniture/stoolBar.glb",
  "/models/furniture/loungeSofa.glb",
  "/models/furniture/loungeChair.glb",
  "/models/furniture/loungeChairRelax.glb",
  "/models/furniture/tableCoffee.glb",
  "/models/furniture/table.glb",
  "/models/furniture/chairCushion.glb",
  "/models/furniture/chairDesk.glb",
  "/models/furniture/desk.glb",
  "/models/furniture/computerScreen.glb",
  "/models/furniture/computerKeyboard.glb",
  "/models/furniture/laptop.glb",
  "/models/furniture/televisionModern.glb",
  "/models/furniture/cabinetTelevision.glb",
  "/models/furniture/bookcaseOpen.glb",
  "/models/furniture/bookcaseClosedWide.glb",
  "/models/furniture/sideTable.glb",
  "/models/furniture/lampRoundFloor.glb",
  "/models/furniture/lampSquareTable.glb",
  "/models/furniture/pottedPlant.glb",
  "/models/furniture/plantSmall1.glb",
  "/models/furniture/rugRectangle.glb",
  "/models/furniture/rugRound.glb",
  "/models/furniture/washer.glb",
  "/models/furniture/dryer.glb",
  "/models/furniture/coatRackStanding.glb",
  "/models/furniture/speaker.glb",
  "/models/furniture/trashcan.glb",
  "/models/furniture/books.glb",
  // Nature
  "/models/nature/tree_oak.glb",
  "/models/nature/tree_default.glb",
  "/models/nature/tree_detailed.glb",
  "/models/nature/plant_bush.glb",
  "/models/nature/plant_bushLarge.glb",
  "/models/nature/plant_bushDetailed.glb",
  "/models/nature/plant_bushSmall.glb",
  "/models/nature/flower_redA.glb",
  "/models/nature/flower_yellowA.glb",
  "/models/nature/flower_purpleA.glb",
] as const;

for (const url of USED_MODEL_URLS) {
  useGLTF.preload(url);
}
