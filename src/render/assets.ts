/**
 * GLTF loading with a promise cache, bounds-based normalisation, and baking a model into
 * instanceable parts (one geometry+material per mesh, node transforms baked in).
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { assetUrl } from './assetUrl';
import { mapLevels, prepareModel } from './modelLevels';

const loader = new GLTFLoader();
const cache = new Map<string, Promise<THREE.Object3D | null>>();

/** Load a model (path relative to the assets root). Resolves null (and warns) if missing. */
export function loadModel(path: string): Promise<THREE.Object3D | null> {
  let p = cache.get(path);
  if (!p) {
    p = loader
      .loadAsync(assetUrl(path))
      .then(prepareModel)
      .catch((e: unknown) => {
        console.warn(`model '${path}' failed to load`, e);
        return null;
      });
    cache.set(path, p);
  }
  return p;
}

export interface NormalizeOptions {
  /** Target size of the largest horizontal (XZ) extent, or of the largest extent if `axis` = 'max'. */
  size: number;
  axis?: 'xz' | 'max';
  /** 'base' = bottom at y=0, 'middle' = vertical centre at y=0. */
  anchor?: 'base' | 'middle';
  /** Extra yaw (radians) applied before measuring (e.g. to align a long axis with X). */
  yaw?: number;
  /** Extra per-axis scale after normalising. */
  stretch?: [number, number, number];
}

/** Clone `src` into a new group scaled/centred per `opts`. Materials are shared with the source. */
export function normalizedClone(src: THREE.Object3D, opts: NormalizeOptions): THREE.Group {
  const inner = src.clone(true);
  inner.rotation.y = opts.yaw ?? 0;
  const pivot = new THREE.Group();
  pivot.add(inner);
  pivot.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(inner);
  const size = box.getSize(new THREE.Vector3());
  const extent = opts.axis === 'max' ? Math.max(size.x, size.y, size.z) : Math.max(size.x, size.z);
  const s = extent > 1e-6 ? opts.size / extent : 1;
  const center = box.getCenter(new THREE.Vector3());
  const y = (opts.anchor ?? 'base') === 'base' ? box.min.y : center.y;
  inner.position.set(-center.x, -y, -center.z);
  const st = opts.stretch ?? [1, 1, 1];
  pivot.scale.set(s * st[0], s * st[1], s * st[2]);
  const out = new THREE.Group();
  out.add(pivot);
  return out;
}

export interface InstancePart {
  geometry: THREE.BufferGeometry;
  material: THREE.Material | THREE.Material[];
}

/** Bake every mesh of `root` (with its transform relative to root) into standalone parts, at all their levels of detail. */
export function bakeParts(root: THREE.Object3D): InstancePart[] {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const parts: InstancePart[] = [];
  const m = new THREE.Matrix4();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    m.multiplyMatrices(inv, mesh.matrixWorld);
    parts.push({ geometry: mapLevels(mesh.geometry, (g) => g.clone().applyMatrix4(m)), material: mesh.material });
  });
  return parts;
}

/** Placeholder when a model is missing: a faceted rock. */
export function placeholderRoot(color = 0x6b6f78): THREE.Object3D {
  const g = new THREE.IcosahedronGeometry(0.5, 0);
  const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color, flatShading: true, roughness: 0.9 }));
  const root = new THREE.Group();
  root.add(mesh);
  return root;
}
