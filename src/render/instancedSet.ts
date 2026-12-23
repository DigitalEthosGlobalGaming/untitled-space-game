/**
 * One model drawn for a changing set of owners (buildings, blueprints, pile chunks): an
 * InstancedMesh per baked part, slots kept packed by a SlotAllocator. `add` / `remove` /
 * `setMatrix` / `setColor` touch single instances; nothing is rewritten per frame. Meshes hide
 * while the set is empty (no draw call, no shadow pass). Capacity grows by doubling.
 */
import * as THREE from 'three';
import type { InstancePart } from './assets';
import { SlotAllocator } from './slotAllocator';

export interface InstancedSetOptions {
  castShadow?: boolean;
  receiveShadow?: boolean;
  /** Replace each part's material (e.g. a shared ghost material, dimmed clones). */
  material?: (m: THREE.Material) => THREE.Material;
  renderOrder?: number;
}

const WHITE = new THREE.Color(1, 1, 1);
const tmpM = new THREE.Matrix4();
const tmpC = new THREE.Color();

export class InstancedSet {
  meshes: THREE.InstancedMesh[] = [];
  private readonly slots = new SlotAllocator();
  private capacity = 0;
  private readonly parent: THREE.Object3D;
  private readonly parts: InstancePart[];
  private readonly opts: InstancedSetOptions;
  /** Show meshes even when empty (shader warm-up). */
  private forceShow = false;

  constructor(parent: THREE.Object3D, parts: readonly InstancePart[], opts: InstancedSetOptions = {}, capacity = 8) {
    this.parent = parent;
    this.opts = opts;
    const map = opts.material;
    this.parts = parts.map((p) => ({
      geometry: p.geometry,
      material: map ? (Array.isArray(p.material) ? p.material.map(map) : map(p.material)) : p.material,
    }));
    this.grow(Math.max(1, capacity));
  }

  get count(): number {
    return this.slots.count;
  }

  has(owner: number): boolean {
    return this.slots.has(owner);
  }

  add(owner: number, m: THREE.Matrix4, color: THREE.Color = WHITE): void {
    const had = this.slots.has(owner);
    if (!had && this.slots.count >= this.capacity) this.grow(this.capacity * 2);
    const i = this.slots.add(owner);
    for (const mesh of this.meshes) {
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, color);
    }
    this.dirty(true, true);
  }

  remove(owner: number): void {
    const mv = this.slots.remove(owner);
    if (!mv) return;
    if (mv.from >= 0)
      for (const mesh of this.meshes) {
        mesh.getMatrixAt(mv.from, tmpM);
        mesh.setMatrixAt(mv.slot, tmpM);
        mesh.getColorAt(mv.from, tmpC);
        mesh.setColorAt(mv.slot, tmpC);
      }
    this.dirty(mv.from >= 0, mv.from >= 0);
  }

  setMatrix(owner: number, m: THREE.Matrix4): void {
    const i = this.slots.slotOf(owner);
    if (i < 0) return;
    for (const mesh of this.meshes) mesh.setMatrixAt(i, m);
    this.dirty(true, false);
  }

  setColor(owner: number, c: THREE.Color): void {
    const i = this.slots.slotOf(owner);
    if (i < 0) return;
    for (const mesh of this.meshes) mesh.setColorAt(i, c);
    this.dirty(false, true);
  }

  /** Read back an owner's matrix (false if it has no slot). */
  getMatrix(owner: number, out: THREE.Matrix4): boolean {
    const i = this.slots.slotOf(owner);
    if (i < 0 || this.meshes.length === 0) return false;
    this.meshes[0]!.getMatrixAt(i, out);
    return true;
  }

  clear(): void {
    this.slots.clear();
    this.dirty(false, false);
  }

  /** Keep the meshes in the scene graph while empty (so `renderer.compile` sees them). */
  set warm(on: boolean) {
    this.forceShow = on;
    this.dirty(false, false);
  }

  dispose(): void {
    for (const mesh of this.meshes) {
      this.parent.remove(mesh);
      mesh.dispose();
    }
    this.meshes = [];
  }

  private dirty(matrices: boolean, colors: boolean): void {
    const n = this.slots.count;
    for (const mesh of this.meshes) {
      mesh.count = n;
      mesh.visible = n > 0 || this.forceShow;
      if (matrices) mesh.instanceMatrix.needsUpdate = true;
      if (colors) mesh.instanceColor!.needsUpdate = true;
    }
  }

  private grow(capacity: number): void {
    const old = this.meshes;
    const n = this.slots.count;
    this.meshes = this.parts.map((p, k) => {
      const prev = old[k];
      // The old mesh may show another level of detail.
      const mesh = new THREE.InstancedMesh(prev?.geometry ?? p.geometry, p.material, capacity);
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3).fill(1), 3);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      if (prev) {
        mesh.instanceMatrix.array.set(prev.instanceMatrix.array.subarray(0, n * 16));
        mesh.instanceColor.array.set(prev.instanceColor!.array.subarray(0, n * 3));
        this.parent.remove(prev);
        prev.dispose();
      }
      mesh.count = n;
      mesh.visible = n > 0 || this.forceShow;
      // Instances spread over the station; per-instance bounds aren't worth recomputing.
      mesh.frustumCulled = false;
      mesh.castShadow = !!this.opts.castShadow;
      mesh.receiveShadow = !!this.opts.receiveShadow;
      if (this.opts.renderOrder !== undefined) mesh.renderOrder = this.opts.renderOrder;
      // Static unless an instance changes: the scene's per-frame matrix walk skips it.
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.parent.add(mesh);
      return mesh;
    });
    this.capacity = capacity;
  }
}
