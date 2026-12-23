/**
 * Debris rendering: one instanced batch per model variant, filled each frame from the physics
 * render snapshot, interpolated prev -> current with the loop alpha (shortest-arc rotation).
 * Each piece gets a fixed per-entity tilt so identical models read as different rocks.
 */
import * as THREE from 'three';
import type { ContentRegistry } from '../../content/registry';
import type { RenderSnapshot } from '../../sim/physics/physicsWorld';
import type { DebrisField } from '../../sim/salvage/debrisField';
import { bakeParts, loadModel, normalizedClone, placeholderRoot } from '../assets';

const CAP = 160;

interface Batch {
  meshes: THREE.InstancedMesh[];
  count: number;
}

export interface DebrisPose {
  x: number;
  z: number;
  rot: number;
}

/** Hash an entity into [0, 1). */
export function hash01(n: number): number {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

export function lerpAngle(a: number, b: number, t: number): number {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

export class DebrisView {
  readonly group = new THREE.Group();
  /** Interpolated pose per debris id this frame (for beams, rings, picking). */
  readonly poses = new Map<number, DebrisPose>();
  /** Instance colour multipliers per id (hover/locked brighten). Reset each frame by the caller. */
  readonly tint = new Map<number, number>();

  /** Pose objects reused frame to frame (no per-frame garbage: GC pauses read as stutter). */
  private readonly posePool: DebrisPose[] = [];
  private readonly batches = new Map<string, Batch>();
  private readonly pending = new Set<string>();
  private readonly registry: ContentRegistry;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly qTilt = new THREE.Quaternion();
  private readonly e = new THREE.Euler();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly col = new THREE.Color();
  private readonly yAxis = new THREE.Vector3(0, 1, 0);

  constructor(scene: THREE.Scene, registry: ContentRegistry) {
    this.registry = registry;
    scene.add(this.group);
  }

  /** Start loading every debris model so the first frames don't pop. */
  preload(): Promise<void> {
    const jobs: Promise<void>[] = [];
    for (const d of this.registry.debris.all()) {
      const models = d.models?.length ? d.models : [''];
      for (const path of models) jobs.push(this.ensureBatch(d.id, path));
    }
    return Promise.all(jobs).then(() => undefined);
  }

  private key(defId: string, path: string): string {
    return `${defId}|${path}`;
  }

  private async ensureBatch(defId: string, path: string): Promise<void> {
    const key = this.key(defId, path);
    if (this.batches.has(key) || this.pending.has(key)) return;
    this.pending.add(key);
    const def = this.registry.debris.get(defId);
    const src = (path ? await loadModel(path) : null) ?? placeholderRoot();
    const shape = def.shape;
    const isBox = shape?.kind === 'box';
    const size = isBox ? 2 * Math.max(shape.halfX, shape.halfZ) : 2 * def.radius * 1.05;
    // Long axis along X for boxes (wrecks/hull chunks).
    const probe = new THREE.Box3().setFromObject(src);
    const ext = probe.getSize(new THREE.Vector3());
    const yaw = isBox && ext.z > ext.x ? Math.PI / 2 : 0;
    const root = normalizedClone(src, { size, anchor: 'middle', yaw });
    const parts = bakeParts(root);
    const meshes = parts.map((part) => {
      const im = new THREE.InstancedMesh(part.geometry, part.material, CAP);
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.setColorAt(0, new THREE.Color(1, 1, 1));
      im.count = 0;
      im.frustumCulled = false;
      this.group.add(im);
      return im;
    });
    this.batches.set(key, { meshes, count: 0 });
    this.pending.delete(key);
  }

  update(snap: RenderSnapshot, alpha: number, field: DebrisField): void {
    for (const b of this.batches.values()) b.count = 0;
    this.poses.clear();
    const d = snap.data;
    for (let i = 0; i < snap.count; i++) {
      const o = i * snap.stride;
      const id = d[o];
      const inst = field.get(id);
      if (!inst) continue;
      const x = d[o + 1] + (d[o + 4] - d[o + 1]) * alpha;
      const z = d[o + 2] + (d[o + 5] - d[o + 2]) * alpha;
      const rot = lerpAngle(d[o + 3], d[o + 6], alpha);
      let pose = this.posePool[this.poses.size];
      if (!pose) this.posePool.push((pose = { x: 0, z: 0, rot: 0 }));
      pose.x = x;
      pose.z = z;
      pose.rot = rot;
      this.poses.set(id, pose);

      const def = this.registry.debris.tryGet(inst.def.id);
      const models = def?.models?.length ? def.models : [''];
      const h = hash01(id * 31 + inst.spawnTick);
      const path = models[Math.floor(h * models.length) % models.length];
      const key = this.key(inst.def.id, path);
      const batch = this.batches.get(key);
      if (!batch) {
        void this.ensureBatch(inst.def.id, path);
        continue;
      }
      if (batch.count >= CAP) continue;

      // Fixed tilt per entity (wrecks stay level).
      const tiltAmt = inst.def.wreck ? 0.08 : 0.5;
      this.e.set((hash01(id + 7) - 0.5) * tiltAmt, 0, (hash01(id + 13) - 0.5) * tiltAmt);
      this.qTilt.setFromEuler(this.e);
      // Physics yaw is about +Y; three.js yaw sign matches (rotation about Y).
      this.q.setFromAxisAngle(this.yAxis, rot).multiply(this.qTilt);
      this.p.set(x, 0, z);
      this.s.setScalar(1);
      this.m.compose(this.p, this.q, this.s);
      const k = this.tint.get(id) ?? 1;
      this.col.setRGB(k, k, k * (k > 1 ? 1.15 : 1));
      for (const im of batch.meshes) {
        im.setMatrixAt(batch.count, this.m);
        im.setColorAt(batch.count, this.col);
      }
      batch.count++;
    }
    for (const b of this.batches.values()) {
      for (const im of b.meshes) {
        im.count = b.count;
        if (b.count === 0) continue; // nothing drawn: don't re-upload the buffers of every unused model
        im.instanceMatrix.needsUpdate = true;
        if (im.instanceColor) im.instanceColor.needsUpdate = true;
      }
    }
  }
}
