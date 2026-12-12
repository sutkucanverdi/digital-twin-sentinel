import { useLayoutEffect, type DependencyList, type RefObject } from "react";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

const SMALL_SHADOW_THRESHOLD = 0.4;

const _invGroup = new THREE.Matrix4();
const _relMatrix = new THREE.Matrix4();
const _boxSize = new THREE.Vector3();

interface BucketEntry {
  mesh: THREE.Mesh;
  parent: THREE.Object3D;
  origCastShadow: boolean;
}

interface Bucket {
  material: THREE.Material;
  castShadow: boolean;
  receiveShadow: boolean;
  renderOrder: number;
  toneKind?: string;
  toneSkip?: boolean;
  entries: BucketEntry[];
}

function materialSignature(mat: THREE.Material): string {
  if (mat instanceof THREE.MeshStandardMaterial) {
    const matKey = typeof mat.userData?.matKey === "string" ? mat.userData.matKey : "";
    return [
      "std",
      matKey,
      mat.color.getHexString(),
      mat.emissive.getHexString(),
      mat.emissiveIntensity.toFixed(3),
      mat.roughness.toFixed(3),
      mat.metalness.toFixed(3),
      mat.transparent ? 1 : 0,
      mat.opacity.toFixed(3),
      mat.depthWrite ? 1 : 0,
      mat.side,
      mat.wireframe ? 1 : 0,
      mat.toneMapped ? 1 : 0,
      mat.vertexColors ? 1 : 0,
      mat.map?.uuid ?? "",
      mat.normalMap?.uuid ?? "",
      mat.roughnessMap?.uuid ?? "",
    ].join("|");
  }
  return `mat|${mat.uuid}`;
}

function isDescendantOrSelf(node: THREE.Object3D, ancestor: THREE.Object3D): boolean {
  let cur: THREE.Object3D | null = node;
  while (cur) {
    if (cur === ancestor) return true;
    cur = cur.parent;
  }
  return false;
}

function isStaticCandidate(obj: THREE.Object3D): obj is THREE.Mesh {
  if (!(obj instanceof THREE.Mesh)) return false;
  if (obj instanceof THREE.InstancedMesh || obj instanceof THREE.SkinnedMesh) return false;
  if (obj.userData?.mergedStatic) return false;
  if (Array.isArray(obj.material)) return false;
  if (!obj.geometry || !obj.material) return false;
  return true;
}

function collectStaticMeshes(root: THREE.Object3D, out: THREE.Mesh[]) {
  const children = root.children;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (!child.visible) continue;
    if (child.userData?.dynamic || child.userData?.mergedStatic) continue;
    if (isStaticCandidate(child)) {
      out.push(child);
    }
    if (child.children.length > 0) {
      collectStaticMeshes(child, out);
    }
  }
}

function flipGeometryWinding(g: THREE.BufferGeometry) {
  const idx = g.index;
  if (idx) {
    for (let i = 0; i < idx.count; i += 3) {
      const b = idx.getX(i + 1);
      const c = idx.getX(i + 2);
      idx.setX(i + 1, c);
      idx.setX(i + 2, b);
    }
    idx.needsUpdate = true;
  } else {
    const pos = g.attributes.position;
    if (!pos) return;
    for (const attr of Object.values(g.attributes)) {
      if (!(attr instanceof THREE.BufferAttribute)) continue;
      const itemSize = attr.itemSize;
      const arr = attr.array as Float32Array;
      for (let i = 0; i < attr.count; i += 3) {
        const o1 = (i + 1) * itemSize;
        const o2 = (i + 2) * itemSize;
        for (let k = 0; k < itemSize; k++) {
          const tmp = arr[o1 + k];
          arr[o1 + k] = arr[o2 + k];
          arr[o2 + k] = tmp;
        }
      }
      attr.needsUpdate = true;
    }
  }
}

function normalizeAndMerge(entries: BucketEntry[], invGroup: THREE.Matrix4): THREE.BufferGeometry | null {
  const geoms: THREE.BufferGeometry[] = [];
  let allIndexed = true;
  let anyIndexed = false;

  for (let i = 0; i < entries.length; i++) {
    const mesh = entries[i].mesh;
    const g = mesh.geometry.clone();
    g.clearGroups();
    _relMatrix.multiplyMatrices(invGroup, mesh.matrixWorld);
    g.applyMatrix4(_relMatrix);
    if (_relMatrix.determinant() < 0) {
      flipGeometryWinding(g);
    }
    if (!g.attributes.normal) {
      g.computeVertexNormals();
    }
    if (g.index) anyIndexed = true;
    else allIndexed = false;
    geoms.push(g);
  }

  // Ensure every geometry in the batch shares identical index-ness.
  if (anyIndexed && !allIndexed) {
    for (let i = 0; i < geoms.length; i++) {
      if (geoms[i].index) {
        const nonIndexed = geoms[i].toNonIndexed();
        geoms[i].dispose();
        geoms[i] = nonIndexed;
      }
    }
  }

  // Keep only the compatible attribute intersection across the batch so mergeGeometries never rejects.
  const firstAttrs = geoms[0].attributes;
  const commonAttrs = new Set(Object.keys(firstAttrs));
  for (let i = 1; i < geoms.length; i++) {
    const attrs = geoms[i].attributes;
    for (const name of commonAttrs) {
      const a = firstAttrs[name];
      const b = attrs[name];
      if (
        !b ||
        a.itemSize !== b.itemSize ||
        a.normalized !== b.normalized ||
        a.array.constructor !== b.array.constructor
      ) {
        commonAttrs.delete(name);
      }
    }
  }
  for (let i = 0; i < geoms.length; i++) {
    const attrs = geoms[i].attributes;
    for (const name of Object.keys(attrs)) {
      if (!commonAttrs.has(name)) geoms[i].deleteAttribute(name);
    }
  }

  const merged = mergeGeometries(geoms, false);
  for (let i = 0; i < geoms.length; i++) geoms[i].dispose();

  if (merged) {
    merged.computeBoundingBox();
    merged.computeBoundingSphere();
  }
  return merged;
}

/**
 * Merges static meshes under `groupRef` by material signature + shadow/tone flags,
 * baking each mesh's transform relative to the group. Meshes (or ancestor groups)
 * marked with `userData.dynamic = true` are skipped. Small objects (< 0.4 m) are
 * automatically excluded from shadow casting.
 */
export function useMergedStatic(
  groupRef: RefObject<THREE.Group | null>,
  deps: DependencyList,
  onMerged?: () => void,
) {
  useLayoutEffect(() => {
    const group = groupRef.current;
    if (!group) return;

    group.updateWorldMatrix(true, true);
    _invGroup.copy(group.matrixWorld).invert();

    const meshes: THREE.Mesh[] = [];
    collectStaticMeshes(group, meshes);
    if (meshes.length === 0) return;

    const buckets = new Map<string, Bucket>();

    for (let i = 0; i < meshes.length; i++) {
      const mesh = meshes[i];
      const parent = mesh.parent;
      if (!parent) continue;

      const mat = mesh.material as THREE.Material;
      const origCastShadow = mesh.castShadow;
      let castShadow = origCastShadow;

      if (castShadow) {
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        if (mesh.geometry.boundingBox) {
          mesh.geometry.boundingBox.getSize(_boxSize);
          // Account for local/group scale on the mesh.
          _relMatrix.multiplyMatrices(_invGroup, mesh.matrixWorld);
          const e = _relMatrix.elements;
          const sx = Math.hypot(e[0], e[1], e[2]);
          const sy = Math.hypot(e[4], e[5], e[6]);
          const sz = Math.hypot(e[8], e[9], e[10]);
          const maxDim = Math.max(_boxSize.x * sx, _boxSize.y * sy, _boxSize.z * sz);
          if (maxDim < SMALL_SHADOW_THRESHOLD) {
            castShadow = false;
          }
        }
      }

      const toneKind = typeof mesh.userData?.toneKind === "string" ? mesh.userData.toneKind : undefined;
      const toneSkip = Boolean(mesh.userData?.toneSkip);
      const key = [
        materialSignature(mat),
        toneKind ?? "",
        toneSkip ? 1 : 0,
        castShadow ? 1 : 0,
        mesh.receiveShadow ? 1 : 0,
        mesh.renderOrder,
      ].join("#");

      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = {
          material: mat,
          castShadow,
          receiveShadow: mesh.receiveShadow,
          renderOrder: mesh.renderOrder,
          toneKind,
          toneSkip,
          entries: [],
        };
        buckets.set(key, bucket);
      }
      bucket.entries.push({ mesh, parent, origCastShadow });
    }

    const addedMeshes: THREE.Mesh[] = [];
    const detached: BucketEntry[] = [];
    const shadowPatched: BucketEntry[] = [];

    for (const bucket of buckets.values()) {
      if (bucket.entries.length === 1) {
        const entry = bucket.entries[0];
        if (entry.mesh.castShadow !== bucket.castShadow) {
          entry.mesh.castShadow = bucket.castShadow;
          shadowPatched.push(entry);
        }
        continue;
      }

      const mergedGeo = normalizeAndMerge(bucket.entries, _invGroup);
      if (!mergedGeo) continue;

      const mergedMesh = new THREE.Mesh(mergedGeo, bucket.material);
      mergedMesh.castShadow = bucket.castShadow;
      mergedMesh.receiveShadow = bucket.receiveShadow;
      mergedMesh.renderOrder = bucket.renderOrder;
      mergedMesh.userData.mergedStatic = true;
      if (bucket.toneKind) mergedMesh.userData.toneKind = bucket.toneKind;
      if (bucket.toneSkip) mergedMesh.userData.toneSkip = true;

      group.add(mergedMesh);
      addedMeshes.push(mergedMesh);

      for (let i = 0; i < bucket.entries.length; i++) {
        const entry = bucket.entries[i];
        entry.parent.remove(entry.mesh);
        detached.push(entry);
      }
    }

    onMerged?.();

    return () => {
      for (let i = 0; i < addedMeshes.length; i++) {
        const m = addedMeshes[i];
        group.remove(m);
        m.geometry.dispose();
      }
      for (let i = 0; i < shadowPatched.length; i++) {
        shadowPatched[i].mesh.castShadow = shadowPatched[i].origCastShadow;
      }
      for (let i = 0; i < detached.length; i++) {
        const rec = detached[i];
        rec.mesh.castShadow = rec.origCastShadow;
        if (!rec.mesh.parent && isDescendantOrSelf(rec.parent, group)) {
          const r3f = (rec.mesh as unknown as { __r3f?: { parent?: unknown } }).__r3f;
          if (!r3f || r3f.parent !== null) {
            rec.parent.add(rec.mesh);
          }
        }
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
