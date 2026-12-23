/**
 * Levels of detail of our models. A GLB from tools/models holds up to three versions of its model, finest
 * first (see tools/models/glb.ts). `prepareModel` reads them; from then on a geometry knows its family:
 * `levelsOf(geometry)`. Code that only wants a model uses the finest one and needs to know nothing of this.
 *
 * The camera sees the whole station from much the same distance, so one level serves the whole scene.
 * `ModelDetail` picks it from the zoom and swaps the geometry of every mesh that has a family. An
 * InstancedMesh keeps its instances through that, and shadows follow, since they draw the same meshes.
 */
import * as THREE from 'three';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';

export const DETAIL = {
  /**
   * Below this many screen pixels per tile (at the middle of the view), level 1 is drawn, then level 2. The
   * levels may be off by 0.022 and 0.05 tiles (tools/models/optimize.ts), so by about 1 pixel here.
   */
  below: [42, 24],
  /** A level lasts until this far past the threshold (fraction), so that it can't flicker between two. */
  slack: 0.06,
  /** How often to look for new meshes, which start at the finest level (seconds). */
  refresh: 0.5,
} as const;

export type Level = 0 | 1 | 2;

const families = new WeakMap<THREE.BufferGeometry, readonly THREE.BufferGeometry[]>();

/** All levels of a geometry, finest first; just itself if it has no others. */
export function levelsOf(g: THREE.BufferGeometry): readonly THREE.BufferGeometry[] {
  return families.get(g) ?? [g];
}

/** Make these geometries the levels of one model. A level may be the same one again. */
export function linkLevels(levels: readonly THREE.BufferGeometry[]): void {
  if (new Set(levels).size > 1) for (const g of levels) families.set(g, levels);
}

/** `make` applied to every level of `g`: returns the finest result, with its own family. */
export function mapLevels(g: THREE.BufferGeometry, make: (level: THREE.BufferGeometry) => THREE.BufferGeometry): THREE.BufferGeometry {
  const made = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
  const levels = levelsOf(g).map((l) => {
    if (!made.has(l)) made.set(l, make(l));
    return made.get(l)!;
  });
  linkLevels(levels);
  return levels[0]!;
}

/**
 * Our files store no normals: every face is flat. Splits the vertices so that each face has its own normal
 * (faces in one plane still share them) and drops the ones this level doesn't use.
 */
function flat(src: THREE.BufferGeometry): THREE.BufferGeometry {
  const index = src.index!.array;
  const position = src.getAttribute('position');
  const [from, normal]: number[][] = [[], []];
  const out = new Uint16Array(index.length);
  /** The first copy of each vertex, and the next copy of each copy (-1: none). */
  const first = new Int32Array(position.count).fill(-1);
  const next: number[] = [];
  const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  for (let i = 0; i < index.length; i += 3) {
    a.fromBufferAttribute(position, index[i]!);
    b.fromBufferAttribute(position, index[i + 1]!).sub(a);
    c.fromBufferAttribute(position, index[i + 2]!).sub(a);
    const n = b.cross(c).normalize();
    for (let k = i; k < i + 3; k++) {
      const v = index[k]!;
      let copy = first[v]!;
      while (copy >= 0 && normal[copy * 3]! * n.x + normal[copy * 3 + 1]! * n.y + normal[copy * 3 + 2]! * n.z < 0.99999) copy = next[copy]!;
      if (copy < 0) {
        copy = from.length;
        from.push(v);
        normal.push(n.x, n.y, n.z);
        next.push(first[v]!);
        first[v] = copy;
      }
      out[k] = copy;
    }
  }
  const g = new THREE.BufferGeometry();
  g.name = src.name;
  g.setIndex(new THREE.BufferAttribute(out, 1));
  for (const name of Object.keys(src.attributes)) {
    const old = src.getAttribute(name);
    const { itemSize } = old;
    const array = new (old.array.constructor as Float32ArrayConstructor)(from.length * itemSize);
    from.forEach((v, i) => {
      for (let k = 0; k < itemSize; k++) array[i * itemSize + k] = old.array[v * itemSize + k]!;
    });
    g.setAttribute(name, new THREE.BufferAttribute(array, itemSize, old.normalized));
  }
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(normal), 3));
  return g;
}

const meshesOf = (o: THREE.Object3D): THREE.Mesh[] => {
  const out: THREE.Mesh[] = [];
  o.traverse((m) => {
    if (m instanceof THREE.Mesh) out.push(m);
  });
  return out;
};

/** Reads a loaded GLB's levels of detail and gives its faces their normals. Returns its scene. */
export async function prepareModel(gltf: GLTF): Promise<THREE.Object3D> {
  const meshes = meshesOf(gltf.scene);
  // Files from elsewhere have their own normals, and no levels.
  if (meshes.some((m) => m.geometry.hasAttribute('normal') || !m.geometry.index)) return gltf.scene;
  const nodes = (gltf.parser.json as { nodes: { name?: string; extensions?: { MSFT_lod?: { ids: number[] } } }[] }).nodes;
  /** Meshes per level, matched by order: the body, then what glows. */
  const levels = [meshes, meshes, meshes];
  for (const id of nodes[0]?.extensions?.MSFT_lod?.ids ?? []) {
    const level = Number(/_lod(\d)$/.exec(nodes[id]!.name ?? '')?.[1]);
    const own = meshesOf((await gltf.parser.getDependency('node', id)) as THREE.Object3D);
    for (let k = level; k < levels.length; k++) levels[k] = own;
  }
  const done = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
  const flatOnce = (g: THREE.BufferGeometry): THREE.BufferGeometry => {
    if (!done.has(g)) done.set(g, flat(g));
    return done.get(g)!;
  };
  meshes.forEach((mesh, i) => {
    const family = levels.map((l) => flatOnce(l[i]!.geometry));
    linkLevels(family);
    mesh.geometry = family[0]!;
    // Without normals the loader has the shader work them out per pixel; no need for that now.
    for (const m of [mesh.material].flat()) (m as THREE.MeshStandardMaterial).flatShading = false;
  });
  return gltf.scene;
}

/** Which level to draw when a tile is this many pixels wide, coming from level `now`. */
export function pickLevel(pixelsPerTile: number, now: Level): Level {
  let level = 0;
  DETAIL.below.forEach((edge, i) => {
    // Coming from the fine side it lasts a little longer, and the same on the way back.
    if (pixelsPerTile < edge * (now > i ? 1 + DETAIL.slack : 1 - DETAIL.slack)) level = i + 1;
  });
  return level as Level;
}

/** Shows a scene's models at the level that fits the zoom. */
export class ModelDetail {
  /** Always show this level (the model viewer); null: by zoom. */
  fixed: Level | null = null;
  level: Level = 0;
  private wait = 0;
  private readonly scene: THREE.Object3D;

  constructor(scene: THREE.Object3D) {
    this.scene = scene;
  }

  /** Once per frame, before drawing. Costs nothing unless the level changes or it is time to look for new meshes. */
  update(dt: number, pixelsPerTile: number): void {
    const level = this.fixed ?? pickLevel(pixelsPerTile, this.level);
    this.wait -= dt;
    if (level === this.level && this.wait > 0) return;
    this.show(level);
  }

  show(level: Level): void {
    this.level = level;
    this.wait = DETAIL.refresh;
    this.scene.traverse(this.swap);
  }

  private readonly swap = (o: THREE.Object3D): void => {
    if (!(o instanceof THREE.Mesh)) return;
    const family = families.get(o.geometry);
    if (family) o.geometry = family[this.level]!;
  };
}
