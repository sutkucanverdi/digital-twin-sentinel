import { useThree } from "@react-three/fiber";
import { useEffect, useState, type RefObject } from "react";
import * as THREE from "three";

export type PbrTextureKind = "wood" | "tile" | "concrete" | "grass";

export interface PbrTextureSet {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  roughnessMap: THREE.Texture;
}

const TEXTURE_PATHS: Record<PbrTextureKind, { diff: string; nor: string; rough: string }> = {
  wood: {
    diff: "/textures/laminate_floor_02_diff_1k.jpg",
    nor: "/textures/laminate_floor_02_nor_gl_1k.jpg",
    rough: "/textures/laminate_floor_02_rough_1k.jpg",
  },
  tile: {
    diff: "/textures/interior_tiles_diff_1k.jpg",
    nor: "/textures/interior_tiles_nor_gl_1k.jpg",
    rough: "/textures/interior_tiles_rough_1k.jpg",
  },
  concrete: {
    diff: "/textures/concrete_floor_02_diff_1k.jpg",
    nor: "/textures/concrete_floor_02_nor_gl_1k.jpg",
    rough: "/textures/concrete_floor_02_rough_1k.jpg",
  },
  grass: {
    diff: "/textures/aerial_grass_rock_diff_1k.jpg",
    nor: "/textures/aerial_grass_rock_nor_gl_1k.jpg",
    rough: "/textures/aerial_grass_rock_rough_1k.jpg",
  },
};

const loader = new THREE.TextureLoader();

interface CacheEntry {
  set: PbrTextureSet | null;
  started: boolean;
  listeners: Set<(set: PbrTextureSet) => void>;
}

const cache = new Map<PbrTextureKind, CacheEntry>();

function getEntry(kind: PbrTextureKind): CacheEntry {
  let entry = cache.get(kind);
  if (!entry) {
    entry = { set: null, started: false, listeners: new Set() };
    cache.set(kind, entry);
  }
  return entry;
}

function configureTexture(tex: THREE.Texture, isDiffuse: boolean, anisotropy: number): THREE.Texture {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = anisotropy;
  tex.colorSpace = isDiffuse ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function startLoading(kind: PbrTextureKind, maxAnisotropy: number) {
  const entry = getEntry(kind);
  if (entry.started) return;
  entry.started = true;

  const anisotropy = Math.min(8, Math.max(1, maxAnisotropy));
  const paths = TEXTURE_PATHS[kind];
  let map: THREE.Texture | null = null;
  let normalMap: THREE.Texture | null = null;
  let roughnessMap: THREE.Texture | null = null;
  let failed = false;

  const checkDone = () => {
    if (failed || !map || !normalMap || !roughnessMap) return;
    const set: PbrTextureSet = { map, normalMap, roughnessMap };
    entry.set = set;
    for (const listener of entry.listeners) {
      listener(set);
    }
    entry.listeners.clear();
  };

  const onError = () => {
    failed = true;
    map?.dispose();
    normalMap?.dispose();
    roughnessMap?.dispose();
    entry.listeners.clear();
  };

  loader.load(
    paths.diff,
    (t) => { map = configureTexture(t, true, anisotropy); checkDone(); },
    undefined,
    onError,
  );
  loader.load(
    paths.nor,
    (t) => { normalMap = configureTexture(t, false, anisotropy); checkDone(); },
    undefined,
    onError,
  );
  loader.load(
    paths.rough,
    (t) => { roughnessMap = configureTexture(t, false, anisotropy); checkDone(); },
    undefined,
    onError,
  );
}

/** Returns the shared PBR texture set once loaded, or null while loading (no suspense). */
export function usePbrTextureSet(kind: PbrTextureKind | null): PbrTextureSet | null {
  const gl = useThree((s) => s.gl);
  const [set, setSet] = useState<PbrTextureSet | null>(() => (kind ? getEntry(kind).set : null));

  useEffect(() => {
    if (!kind) {
      setSet(null);
      return;
    }
    const entry = getEntry(kind);
    if (entry.set) {
      setSet(entry.set);
      return;
    }
    const listener = (loaded: PbrTextureSet) => setSet(loaded);
    entry.listeners.add(listener);
    startLoading(kind, gl.capabilities.getMaxAnisotropy());
    return () => {
      entry.listeners.delete(listener);
    };
  }, [kind, gl]);

  return set;
}

export interface StaticPbrOptions {
  /** Base colour applied once textures are bound (replaces plain fallback colour). */
  loadedColor: THREE.Color;
  /** Roughness multiplier applied alongside roughnessMap. */
  loadedRoughness?: number;
  /** Normal map strength. */
  normalScale?: number;
  /** Diffuse map blend strength (0 = flat colour, 1 = full texture contrast). */
  mapStrength?: number;
  /** Diffuse map desaturation factor (0 = original hue, 1 = neutral luminance). */
  mapDesat?: number;
  /** Called after textures bind so tone/shadow state can refresh. */
  onApplied?: () => void;
}

/**
 * Imperatively binds a shared PBR texture set onto a static MeshStandardMaterial
 * once loaded, keeping the mesh mounted (and merged) with zero layout jump.
 */
export function useApplyStaticPbr(
  matRef: RefObject<THREE.MeshStandardMaterial | null>,
  kind: PbrTextureKind,
  {
    loadedColor,
    loadedRoughness = 1.0,
    normalScale = 0.45,
    mapStrength = 1.0,
    mapDesat = 0.0,
    onApplied,
  }: StaticPbrOptions,
) {
  const texSet = usePbrTextureSet(kind);

  useEffect(() => {
    const mat = matRef.current;
    if (!mat || !texSet) return;
    mat.map = texSet.map;
    mat.normalMap = texSet.normalMap;
    mat.roughnessMap = texSet.roughnessMap;
    mat.roughness = loadedRoughness;
    mat.normalScale.set(normalScale, normalScale);
    mat.color.copy(loadedColor);

    if (mapStrength < 0.999 || mapDesat > 0.001) {
      let uniforms = mat.userData.staticPbrUniforms as
        | { uMapStrength: { value: number }; uMapDesat: { value: number } }
        | undefined;
      if (!uniforms) {
        uniforms = {
          uMapStrength: { value: mapStrength },
          uMapDesat: { value: mapDesat },
        };
        mat.userData.staticPbrUniforms = uniforms;
        const bound = uniforms;
        mat.onBeforeCompile = (shader) => {
          shader.uniforms.uMapStrength = bound.uMapStrength;
          shader.uniforms.uMapDesat = bound.uMapDesat;
          shader.fragmentShader = shader.fragmentShader
            .replace("#include <common>", "#include <common>\nuniform float uMapStrength;\nuniform float uMapDesat;")
            .replace(
              "#include <map_fragment>",
              `#ifdef USE_MAP
                vec4 sampledDiffuseColor = texture2D( map, vMapUv );
                float mapLuma = dot( sampledDiffuseColor.rgb, vec3( 0.299, 0.587, 0.114 ) );
                vec3 tonedMap = mix( sampledDiffuseColor.rgb, vec3( mapLuma ), uMapDesat );
                diffuseColor.rgb *= mix( vec3( 1.0 ), tonedMap, uMapStrength );
                diffuseColor.a *= sampledDiffuseColor.a;
              #endif`,
            );
        };
        mat.customProgramCacheKey = () => "static-pbr-toned-map";
      } else {
        uniforms.uMapStrength.value = mapStrength;
        uniforms.uMapDesat.value = mapDesat;
      }
    }

    // Clear cached baseTone so mode-tone system re-captures the textured base colour.
    delete mat.userData.baseTone;
    mat.needsUpdate = true;
    onApplied?.();
  }, [matRef, texSet, loadedColor, loadedRoughness, normalScale, mapStrength, mapDesat, onApplied]);
}

/**
 * Builds a BoxGeometry whose UVs are scaled to real-world metres (1 repeat per `tileMeters`),
 * optionally anchored to world (offsetX, offsetZ) so adjacent floors align seamlessly.
 */
export function createTiledBoxGeometry(
  w: number,
  h: number,
  d: number,
  tileMeters: number,
  offsetX = 0,
  offsetZ = 0,
): THREE.BoxGeometry {
  const geo = new THREE.BoxGeometry(w, h, d);
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  const uv = geo.attributes.uv;
  const inv = 1 / tileMeters;

  for (let i = 0; i < pos.count; i++) {
    const nx = Math.abs(norm.getX(i));
    const ny = Math.abs(norm.getY(i));
    const px = pos.getX(i);
    const py = pos.getY(i);
    const pz = pos.getZ(i);

    if (ny > 0.5) {
      // Top / bottom faces: world-aligned X and -Z (matching Three.js BoxGeometry +Y V orientation)
      uv.setXY(i, (offsetX + w * 0.5 + px) * inv, -(offsetZ + d * 0.5 + pz) * inv);
    } else if (nx > 0.5) {
      // East / west side faces: Z and Y
      uv.setXY(i, (offsetZ + d * 0.5 + pz) * inv, (py + h * 0.5) * inv);
    } else {
      // North / south side faces: X and Y
      uv.setXY(i, (offsetX + w * 0.5 + px) * inv, (py + h * 0.5) * inv);
    }
  }
  uv.needsUpdate = true;
  return geo;
}
