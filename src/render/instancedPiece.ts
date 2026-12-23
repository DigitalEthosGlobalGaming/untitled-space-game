/**
 * One model drawn many times: an InstancedMesh per baked part (geometry + material), fitted to a
 * unit box (x, z in [-0.5, 0.5], y in [0, 1]) so each instance matrix carries the real size.
 * Capacity grows by doubling; `reset` + `push` + `commit` rebuild the list, `setColor` /
 * `setMatrix` patch single instances.
 */
import * as THREE from 'three';
import { bakeParts, type InstancePart } from './assets';
import { levelsOf } from './modelLevels';

/** Bake `root` into parts whose bounds fill the unit box (measured, not guessed). */
export function unitParts(root: THREE.Object3D): InstancePart[] {
  const parts = bakeParts(root);
  const box = new THREE.Box3();
  for (const p of parts) {
    p.geometry.computeBoundingBox();
    box.union(p.geometry.boundingBox!);
  }
  const size = box.getSize(new THREE.Vector3());
  const c = box.getCenter(new THREE.Vector3());
  const fit = new THREE.Matrix4()
    .makeScale(1 / Math.max(1e-6, size.x), 1 / Math.max(1e-6, size.y), 1 / Math.max(1e-6, size.z))
    .multiply(new THREE.Matrix4().makeTranslation(-c.x, -box.min.y, -c.z));
  // Every level by the finest one's bounds.
  for (const p of parts) for (const g of new Set(levelsOf(p.geometry))) g.applyMatrix4(fit);
  return parts;
}

export interface PieceOptions {
  castShadow?: boolean;
  receiveShadow?: boolean;
  /** Replace each part's material (e.g. a clone with shader tweaks). */
  material?: (m: THREE.Material) => THREE.Material;
}

const WHITE = new THREE.Color(1, 1, 1);

export class InstancedPiece {
  meshes: THREE.InstancedMesh[] = [];
  count = 0;
  private capacity = 0;
  private readonly parent: THREE.Object3D;
  private readonly parts: InstancePart[];
  private readonly opts: PieceOptions;

  constructor(parent: THREE.Object3D, parts: InstancePart[], opts: PieceOptions = {}) {
    this.parent = parent;
    this.opts = opts;
    this.parts = parts.map((p) => ({
      geometry: p.geometry,
      material: opts.material ? (Array.isArray(p.material) ? p.material.map(opts.material) : opts.material(p.material)) : p.material,
    }));
    this.grow(16);
  }

  reset(): void {
    this.count = 0;
  }

  push(m: THREE.Matrix4, color: THREE.Color = WHITE): number {
    if (this.count >= this.capacity) this.grow(this.capacity * 2);
    const i = this.count++;
    for (const mesh of this.meshes) {
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, color);
    }
    return i;
  }

  setMatrix(i: number, m: THREE.Matrix4): void {
    for (const mesh of this.meshes) {
      mesh.setMatrixAt(i, m);
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  setColor(i: number, c: THREE.Color): void {
    for (const mesh of this.meshes) {
      mesh.setColorAt(i, c);
      mesh.instanceColor!.needsUpdate = true;
    }
  }

  commit(): void {
    for (const mesh of this.meshes) {
      mesh.count = this.count;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor!.needsUpdate = true;
    }
  }

  set visible(v: boolean) {
    for (const m of this.meshes) m.visible = v;
  }

  private grow(capacity: number): void {
    const old = this.meshes;
    this.meshes = this.parts.map((p, k) => {
      const prev = old[k];
      // The old mesh may show another level of detail.
      const mesh = new THREE.InstancedMesh(prev?.geometry ?? p.geometry, p.material, capacity);
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
      if (prev) {
        mesh.instanceMatrix.array.set(prev.instanceMatrix.array.subarray(0, this.capacity * 16));
        mesh.instanceColor.array.set(prev.instanceColor!.array.subarray(0, this.capacity * 3));
        this.parent.remove(prev);
        prev.dispose();
      }
      mesh.count = this.count;
      // The station spans the view; per-instance bounds aren't worth recomputing on every change.
      mesh.frustumCulled = false;
      mesh.castShadow = !!this.opts.castShadow;
      mesh.receiveShadow = !!this.opts.receiveShadow;
      this.parent.add(mesh);
      return mesh;
    });
    this.capacity = capacity;
  }
}
