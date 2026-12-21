// Plane-locked, zero-g Rapier wrapper for the fixed-tick sim.
// - Bodies are keyed by numeric entity id; all gameplay is on the XZ plane (Y translation and X/Z
//   rotation locked, so bodies only spin around Y).
// - Hull walls are static cuboid colliders built from tile rects.
// - Contact-force events between bodies and walls are drained every step into flat typed arrays.
// - State is read back into Float64 arrays after each step (sim reads these, never Rapier objects),
//   and a Float32 prev+current snapshot is produced for the renderer to interpolate.
// Never imports three.js.
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import { initRapier, rapierSync, type Rapier } from './rapier.ts';

type World = RAPIER_NS.World;
type RigidBody = RAPIER_NS.RigidBody;
type EventQueue = RAPIER_NS.EventQueue;
type TempContactForceEvent = RAPIER_NS.TempContactForceEvent;

/** Default physics tuning. Override per world via PhysicsOptions. */
export const PHYSICS_DEFAULTS = {
  /** Fixed sim tick (seconds). The whole sim runs at 20 Hz. */
  dt: 1 / 20,
  /** Rapier sub-steps per tick (improves contact quality for fast debris). */
  substeps: 2,
  /** Tile size in world units for hull walls. */
  tileSize: 1,
  /** Wall collider half-height (Y). Bodies live at y = 0. */
  wallHalfHeight: 1,
  /** Minimum impulse (N·s) of a body→wall contact (per sub-step) to be reported as a wall hit. */
  minWallHitImpulse: 1.5,
  /** Initial body capacity of the state arrays (grows by doubling). */
  initialCapacity: 256,
} as const;

export interface PhysicsOptions {
  dt?: number;
  substeps?: number;
  tileSize?: number;
  /** World position of tile (0,0)'s min corner. */
  originX?: number;
  originZ?: number;
  wallHalfHeight?: number;
  minWallHitImpulse?: number;
  initialCapacity?: number;
}

export type BodyShape =
  | { kind: 'ball'; radius: number }
  | { kind: 'box'; halfX: number; halfZ: number; halfY?: number };

export interface BodySpec {
  x: number;
  z: number;
  rotY?: number;
  vx?: number;
  vz?: number;
  angVel?: number;
  shape: BodyShape;
  mass: number;
  linearDamping?: number;
  angularDamping?: number;
  restitution?: number;
  friction?: number;
  /** Report contact-force events for this body (wall hits). Default true. */
  reportWallHits?: boolean;
  ccd?: boolean;
}

/** A rectangle of wall tiles (tile coordinates, inclusive min, size in tiles). */
export interface WallRect {
  /** Caller-defined id (e.g. wall entity id); reported back in wall hits. */
  id: number;
  tx: number;
  tz: number;
  w?: number;
  h?: number;
}

/** A rectangle of station floor (platform) tiles: static, no hit reports. Tile coordinates. */
export interface FloorRect {
  tx: number;
  tz: number;
  w: number;
  h: number;
}

/**
 * Collision groups ((memberships << 16) | filter). Floor colliders are in their own group; a body
 * set to ignore the floor (held by a beam, or still overlapping a just-built tile) drops it from
 * its filter. Groups live on the colliders, so they're in the Rapier snapshot.
 */
const FLOOR_GROUP = 0x0002;
const FLOOR_GROUPS = (FLOOR_GROUP << 16) | 0xffff;
const BODY_SOLID = 0xffffffff;
const BODY_NO_FLOOR = 0xffff0000 + (0xffff & ~FLOOR_GROUP);

/** Stride of the internal Float64 state arrays: x, z, rotY, vx, vz, angVel. */
export const STATE_STRIDE = 6;
/**
 * Stride of the render snapshot (Float32):
 * [entityId, prevX, prevZ, prevRot, x, z, rot, vx, vz, angVel].
 * Rotations are raw angles in (-PI, PI]; interpolate with shortest-arc wrap.
 */
export const RENDER_STRIDE = 10;

export interface RenderSnapshot {
  data: Float32Array;
  count: number;
  stride: typeof RENDER_STRIDE;
}

export class PhysicsWorld {
  readonly R: Rapier;
  /** Replaced by `importState` (restore from a save). */
  world: World;
  readonly dt: number;
  readonly substeps: number;
  readonly tileSize: number;
  readonly originX: number;
  readonly originZ: number;
  readonly wallHalfHeight: number;
  readonly minWallHitImpulse: number;

  private readonly queue: EventQueue;

  // Dense body storage (swap-remove).
  private count = 0;
  private ids: Int32Array;
  private bodies: RigidBody[] = [];
  private masses: Float64Array;
  private cur: Float64Array;
  private prev: Float64Array;
  private readonly slotById = new Map<number, number>();
  private readonly entityByCollider = new Map<number, number>();
  private readonly colliderByEntity = new Map<number, number>();

  // Walls.
  private walls: WallRect[] = [];
  private wallBodies: RigidBody[] = [];
  private readonly wallIndexByCollider = new Map<number, number>();

  // Station floor: one fixed body per chunk key, one cuboid collider per merged rect.
  private floorChunks = new Map<number, { rects: FloorRect[]; body: RigidBody }>();

  // Wall hits for the last step (flat arrays, reused).
  private hitCount = 0;
  private hitEntity: Int32Array;
  private hitWall: Int32Array;
  private hitTileX: Int32Array;
  private hitTileZ: Int32Array;
  private hitImpulse: Float64Array;

  private renderData: Float32Array;
  private readonly snapshot: RenderSnapshot;
  private readonly onForceEvent = (e: TempContactForceEvent) => this.handleForceEvent(e);

  static async create(opts: PhysicsOptions = {}): Promise<PhysicsWorld> {
    await initRapier();
    return new PhysicsWorld(opts);
  }

  /** Requires `initRapier()` to have resolved. Prefer `PhysicsWorld.create`. */
  constructor(opts: PhysicsOptions = {}) {
    const R = rapierSync();
    this.R = R;
    this.dt = opts.dt ?? PHYSICS_DEFAULTS.dt;
    this.substeps = Math.max(1, Math.floor(opts.substeps ?? PHYSICS_DEFAULTS.substeps));
    this.tileSize = opts.tileSize ?? PHYSICS_DEFAULTS.tileSize;
    this.originX = opts.originX ?? 0;
    this.originZ = opts.originZ ?? 0;
    this.wallHalfHeight = opts.wallHalfHeight ?? PHYSICS_DEFAULTS.wallHalfHeight;
    this.minWallHitImpulse = opts.minWallHitImpulse ?? PHYSICS_DEFAULTS.minWallHitImpulse;
    this.world = new R.World({ x: 0, y: 0, z: 0 });
    this.world.timestep = this.dt / this.substeps;
    this.queue = new R.EventQueue(true);

    const cap = Math.max(8, opts.initialCapacity ?? PHYSICS_DEFAULTS.initialCapacity);
    this.ids = new Int32Array(cap);
    this.masses = new Float64Array(cap);
    this.cur = new Float64Array(cap * STATE_STRIDE);
    this.prev = new Float64Array(cap * STATE_STRIDE);
    this.renderData = new Float32Array(cap * RENDER_STRIDE);
    this.snapshot = { data: this.renderData, count: 0, stride: RENDER_STRIDE };
    const hcap = 64;
    this.hitEntity = new Int32Array(hcap);
    this.hitWall = new Int32Array(hcap);
    this.hitTileX = new Int32Array(hcap);
    this.hitTileZ = new Int32Array(hcap);
    this.hitImpulse = new Float64Array(hcap);
  }

  get bodyCount(): number {
    return this.count;
  }

  has(entityId: number): boolean {
    return this.slotById.has(entityId);
  }

  // ---------------------------------------------------------------- bodies

  addBody(entityId: number, spec: BodySpec): void {
    if (this.slotById.has(entityId)) throw new Error(`body ${entityId} already exists`);
    const R = this.R;
    const rot = spec.rotY ?? 0;
    const desc = R.RigidBodyDesc.dynamic()
      .setTranslation(spec.x, 0, spec.z)
      .setRotation({ x: 0, y: Math.sin(rot / 2), z: 0, w: Math.cos(rot / 2) })
      .setLinvel(spec.vx ?? 0, 0, spec.vz ?? 0)
      .setAngvel({ x: 0, y: spec.angVel ?? 0, z: 0 })
      .enabledTranslations(true, false, true)
      .enabledRotations(false, true, false)
      .setLinearDamping(spec.linearDamping ?? 0)
      .setAngularDamping(spec.angularDamping ?? 0.05)
      .setCanSleep(false)
      .setCcdEnabled(spec.ccd ?? false);
    const body = this.world.createRigidBody(desc);
    const sh = spec.shape;
    const cdesc =
      sh.kind === 'ball'
        ? R.ColliderDesc.ball(sh.radius)
        : R.ColliderDesc.cuboid(sh.halfX, sh.halfY ?? Math.min(sh.halfX, sh.halfZ), sh.halfZ);
    cdesc
      .setMass(spec.mass)
      .setRestitution(spec.restitution ?? 0.3)
      .setFriction(spec.friction ?? 0.4);
    if (spec.reportWallHits ?? true) {
      cdesc
        .setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS)
        .setContactForceEventThreshold(this.minWallHitImpulse / this.world.timestep);
    }
    const collider = this.world.createCollider(cdesc, body);

    if (this.count === this.ids.length) this.grow();
    const slot = this.count++;
    this.ids[slot] = entityId;
    this.bodies[slot] = body;
    this.masses[slot] = spec.mass;
    this.slotById.set(entityId, slot);
    this.entityByCollider.set(collider.handle, entityId);
    this.colliderByEntity.set(entityId, collider.handle);
    this.readBack(slot);
    this.prev.set(this.cur.subarray(slot * STATE_STRIDE, slot * STATE_STRIDE + STATE_STRIDE), slot * STATE_STRIDE);
  }

  /** Remove a body. Returns false if it didn't exist. */
  remove(entityId: number): boolean {
    const slot = this.slotById.get(entityId);
    if (slot === undefined) return false;
    const body = this.bodies[slot];
    const ch = this.colliderByEntity.get(entityId);
    if (ch !== undefined) this.entityByCollider.delete(ch);
    this.colliderByEntity.delete(entityId);
    this.world.removeRigidBody(body);
    this.slotById.delete(entityId);
    const last = --this.count;
    if (slot !== last) {
      const movedId = this.ids[last];
      this.ids[slot] = movedId;
      this.bodies[slot] = this.bodies[last];
      this.masses[slot] = this.masses[last];
      this.cur.copyWithin(slot * STATE_STRIDE, last * STATE_STRIDE, last * STATE_STRIDE + STATE_STRIDE);
      this.prev.copyWithin(slot * STATE_STRIDE, last * STATE_STRIDE, last * STATE_STRIDE + STATE_STRIDE);
      this.slotById.set(movedId, slot);
    }
    this.bodies.length = this.count;
    return true;
  }

  /** Dense slot of an entity (changes when other bodies are removed). -1 if absent. */
  slotOf(entityId: number): number {
    const s = this.slotById.get(entityId);
    return s === undefined ? -1 : s;
  }

  entityAt(slot: number): number {
    return this.ids[slot];
  }

  /** Read-only view of the post-step state (stride STATE_STRIDE: x, z, rotY, vx, vz, angVel). */
  get state(): Float64Array {
    return this.cur;
  }

  x(entityId: number): number {
    return this.cur[this.slotOrThrow(entityId) * STATE_STRIDE];
  }
  z(entityId: number): number {
    return this.cur[this.slotOrThrow(entityId) * STATE_STRIDE + 1];
  }
  mass(entityId: number): number {
    return this.masses[this.slotOrThrow(entityId)];
  }

  /** Apply an instantaneous impulse (N·s) on the XZ plane. Velocity in `state` updates after the next step. */
  applyImpulse(entityId: number, ix: number, iz: number): void {
    const slot = this.slotById.get(entityId);
    if (slot === undefined) return;
    this.bodies[slot].applyImpulse({ x: ix, y: 0, z: iz }, true);
  }

  applyAngularImpulse(entityId: number, iy: number): void {
    const slot = this.slotById.get(entityId);
    if (slot === undefined) return;
    this.bodies[slot].applyTorqueImpulse({ x: 0, y: iy, z: 0 }, true);
  }

  setVelocity(entityId: number, vx: number, vz: number): void {
    const slot = this.slotById.get(entityId);
    if (slot === undefined) return;
    this.bodies[slot].setLinvel({ x: vx, y: 0, z: vz }, true);
    this.cur[slot * STATE_STRIDE + 3] = vx;
    this.cur[slot * STATE_STRIDE + 4] = vz;
  }

  /** Move a body instantly (also resets its interpolation history). */
  teleport(entityId: number, x: number, z: number): void {
    const slot = this.slotById.get(entityId);
    if (slot === undefined) return;
    this.bodies[slot].setTranslation({ x, y: 0, z }, true);
    const o = slot * STATE_STRIDE;
    this.cur[o] = this.prev[o] = x;
    this.cur[o + 1] = this.prev[o + 1] = z;
  }

  setAngularVelocity(entityId: number, w: number): void {
    const slot = this.slotById.get(entityId);
    if (slot === undefined) return;
    this.bodies[slot].setAngvel({ x: 0, y: w, z: 0 }, true);
    this.cur[slot * STATE_STRIDE + 5] = w;
  }

  /**
   * Radial impulse to every body within `radius` of (cx, cz), linear falloff.
   * Positive strength pushes away (explosions); negative pulls toward the point (hull-breach suction).
   */
  applyRadialImpulse(cx: number, cz: number, radius: number, strength: number, excludeId = -1): void {
    const r2 = radius * radius;
    for (let s = 0; s < this.count; s++) {
      if (this.ids[s] === excludeId) continue;
      const o = s * STATE_STRIDE;
      const dx = this.cur[o] - cx;
      const dz = this.cur[o + 1] - cz;
      const d2 = dx * dx + dz * dz;
      if (d2 >= r2) continue;
      const d = Math.sqrt(d2);
      const k = (strength * (1 - d / radius)) / (d > 1e-6 ? d : 1);
      const nx = d > 1e-6 ? dx : 1;
      this.bodies[s].applyImpulse({ x: nx * k, y: 0, z: dz * k }, true);
    }
  }

  // ---------------------------------------------------------------- walls

  /** Replace all hull-wall colliders with one cuboid per rect. */
  setWalls(rects: readonly WallRect[]): void {
    for (const b of this.wallBodies) this.world.removeRigidBody(b);
    this.wallBodies = [];
    this.wallIndexByCollider.clear();
    this.walls = rects.map((r) => ({ id: r.id, tx: r.tx, tz: r.tz, w: r.w ?? 1, h: r.h ?? 1 }));
    const R = this.R;
    const ts = this.tileSize;
    for (let i = 0; i < this.walls.length; i++) {
      const r = this.walls[i];
      const hx = (r.w! * ts) / 2;
      const hz = (r.h! * ts) / 2;
      const body = this.world.createRigidBody(
        R.RigidBodyDesc.fixed().setTranslation(this.originX + r.tx * ts + hx, 0, this.originZ + r.tz * ts + hz),
      );
      const col = this.world.createCollider(
        R.ColliderDesc.cuboid(hx, this.wallHalfHeight, hz).setRestitution(0.2).setFriction(0.6),
        body,
      );
      this.wallBodies.push(body);
      this.wallIndexByCollider.set(col.handle, i);
    }
  }

  /**
   * Replace the floor colliders of one chunk (`key` is the caller's chunk id). Empty `rects`
   * removes the chunk. Floor contacts are never reported as wall hits.
   */
  setFloorChunk(key: number, rects: readonly FloorRect[]): void {
    const old = this.floorChunks.get(key);
    if (old) {
      this.world.removeRigidBody(old.body);
      this.floorChunks.delete(key);
    }
    if (rects.length === 0) return;
    const R = this.R;
    const ts = this.tileSize;
    const body = this.world.createRigidBody(R.RigidBodyDesc.fixed());
    for (const r of rects) {
      const hx = (r.w * ts) / 2;
      const hz = (r.h * ts) / 2;
      this.world.createCollider(
        R.ColliderDesc.cuboid(hx, this.wallHalfHeight, hz)
          .setTranslation(this.originX + r.tx * ts + hx, 0, this.originZ + r.tz * ts + hz)
          .setRestitution(0.3)
          .setFriction(0.1)
          .setCollisionGroups(FLOOR_GROUPS),
        body,
      );
    }
    this.floorChunks.set(key, { rects: rects.map((r) => ({ ...r })), body });
  }

  /** Remove every floor collider. */
  clearFloors(): void {
    for (const c of this.floorChunks.values()) this.world.removeRigidBody(c.body);
    this.floorChunks.clear();
  }

  /** Floor rects per chunk key (sorted by key). */
  floorChunkRects(): [number, readonly FloorRect[]][] {
    return [...this.floorChunks.entries()].sort((a, b) => a[0] - b[0]).map(([k, c]) => [k, c.rects]);
  }

  /** Whether a body collides with floor colliders (default true). */
  collidesWithFloor(entityId: number): boolean {
    const h = this.colliderByEntity.get(entityId);
    const c = h === undefined ? null : this.world.getCollider(h);
    return !c || c.collisionGroups() >>> 0 === BODY_SOLID;
  }

  /** Let a body pass over floor colliders (false) or collide with them (true). */
  setFloorCollision(entityId: number, on: boolean): void {
    const h = this.colliderByEntity.get(entityId);
    const c = h === undefined ? null : this.world.getCollider(h);
    c?.setCollisionGroups(on ? BODY_SOLID : BODY_NO_FLOOR);
  }

  get wallRects(): readonly WallRect[] {
    return this.walls;
  }

  /** Calls cb for every wall tile whose centre lies within `radius` of (cx, cz). */
  forEachWallTileInRadius(
    cx: number,
    cz: number,
    radius: number,
    cb: (wallId: number, tileX: number, tileZ: number, dist: number) => void,
  ): void {
    const ts = this.tileSize;
    const r2 = radius * radius;
    const minTx = Math.floor((cx - radius - this.originX) / ts);
    const maxTx = Math.floor((cx + radius - this.originX) / ts);
    const minTz = Math.floor((cz - radius - this.originZ) / ts);
    const maxTz = Math.floor((cz + radius - this.originZ) / ts);
    for (const r of this.walls) {
      const x0 = Math.max(r.tx, minTx);
      const x1 = Math.min(r.tx + r.w! - 1, maxTx);
      const z0 = Math.max(r.tz, minTz);
      const z1 = Math.min(r.tz + r.h! - 1, maxTz);
      for (let tz = z0; tz <= z1; tz++) {
        for (let tx = x0; tx <= x1; tx++) {
          const dx = this.originX + (tx + 0.5) * ts - cx;
          const dz = this.originZ + (tz + 0.5) * ts - cz;
          const d2 = dx * dx + dz * dz;
          if (d2 <= r2) cb(r.id, tx, tz, Math.sqrt(d2));
        }
      }
    }
  }

  // ---------------------------------------------------------------- stepping

  /** Advance one fixed tick (dt), running `substeps` Rapier steps and collecting wall hits. */
  step(): void {
    this.prev.set(this.cur.subarray(0, this.count * STATE_STRIDE));
    this.hitCount = 0;
    for (let i = 0; i < this.substeps; i++) {
      this.world.step(this.queue);
      this.queue.drainContactForceEvents(this.onForceEvent);
      this.queue.clear();
    }
    for (let s = 0; s < this.count; s++) this.readBack(s);
  }

  /** Number of wall hits recorded during the last step. */
  get wallHitCount(): number {
    return this.hitCount;
  }

  /** Iterate wall hits from the last step (not consumed; valid until the next step). */
  forEachWallHit(cb: (entityId: number, wallId: number, tileX: number, tileZ: number, impulse: number) => void): void {
    for (let i = 0; i < this.hitCount; i++) {
      cb(this.hitEntity[i], this.hitWall[i], this.hitTileX[i], this.hitTileZ[i], this.hitImpulse[i]);
    }
  }

  /** Prev + current snapshot for renderer interpolation. Returned object/array are reused. */
  getRenderSnapshot(): RenderSnapshot {
    const need = this.count * RENDER_STRIDE;
    if (this.renderData.length < need) {
      this.renderData = new Float32Array(this.ids.length * RENDER_STRIDE);
      this.snapshot.data = this.renderData;
    }
    const out = this.renderData;
    for (let s = 0; s < this.count; s++) {
      const o = s * RENDER_STRIDE;
      const c = s * STATE_STRIDE;
      out[o] = this.ids[s];
      out[o + 1] = this.prev[c];
      out[o + 2] = this.prev[c + 1];
      out[o + 3] = this.prev[c + 2];
      out[o + 4] = this.cur[c];
      out[o + 5] = this.cur[c + 1];
      out[o + 6] = this.cur[c + 2];
      out[o + 7] = this.cur[c + 3];
      out[o + 8] = this.cur[c + 4];
      out[o + 9] = this.cur[c + 5];
    }
    this.snapshot.count = this.count;
    return this.snapshot;
  }

  // ---------------------------------------------------------------- save / load

  /**
   * Full serializable state: a Rapier world snapshot (exact, including contact/solver caches so
   * a restored world continues bit-identically) plus the wrapper's id <-> handle bookkeeping.
   */
  exportState(): PhysicsState {
    const n = this.count * STATE_STRIDE;
    return {
      rapier: bytesToBase64(this.world.takeSnapshot()),
      bodies: Array.from({ length: this.count }, (_, s) => ({
        id: this.ids[s],
        handle: this.bodies[s].handle,
        collider: this.colliderByEntity.get(this.ids[s]) ?? -1,
        mass: this.masses[s],
      })),
      walls: this.walls.map((r, i) => ({ ...r, body: this.wallBodies[i].handle })),
      floors: [...this.floorChunks.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([key, c]) => ({ key, body: c.body.handle, rects: c.rects.map((r) => ({ ...r })) })),
      wallColliders: [...this.wallIndexByCollider.entries()],
      cur: Array.from(this.cur.subarray(0, n)),
      prev: Array.from(this.prev.subarray(0, n)),
    };
  }

  /** Replace the whole physics world with a saved state. */
  importState(st: PhysicsState): void {
    const restored = this.R.World.restoreSnapshot(base64ToBytes(st.rapier));
    if (!restored) throw new Error('physics: Rapier snapshot restore failed');
    this.queue.clear();
    this.world.free();
    this.world = restored;
    this.world.timestep = this.dt / this.substeps;

    this.count = 0;
    this.bodies = [];
    this.slotById.clear();
    this.entityByCollider.clear();
    this.colliderByEntity.clear();
    while (this.ids.length < st.bodies.length) this.grow();
    for (const b of st.bodies) {
      const body = this.world.getRigidBody(b.handle);
      if (!body) throw new Error(`physics: body ${b.id} missing from snapshot`);
      const slot = this.count++;
      this.ids[slot] = b.id;
      this.bodies[slot] = body;
      this.masses[slot] = b.mass;
      this.slotById.set(b.id, slot);
      if (b.collider >= 0) {
        this.entityByCollider.set(b.collider, b.id);
        this.colliderByEntity.set(b.id, b.collider);
      }
    }
    this.cur.set(st.cur);
    this.prev.set(st.prev);

    this.walls = st.walls.map((w) => ({ id: w.id, tx: w.tx, tz: w.tz, w: w.w ?? 1, h: w.h ?? 1 }));
    this.wallBodies = st.walls.map((w) => {
      const body = this.world.getRigidBody(w.body);
      if (!body) throw new Error('physics: wall body missing from snapshot');
      return body;
    });
    this.wallIndexByCollider.clear();
    for (const [h, i] of st.wallColliders) this.wallIndexByCollider.set(h, i);
    this.floorChunks.clear();
    for (const f of st.floors ?? []) {
      const body = this.world.getRigidBody(f.body);
      if (!body) throw new Error('physics: floor body missing from snapshot');
      this.floorChunks.set(f.key, { rects: f.rects.map((r) => ({ ...r })), body });
    }
    this.hitCount = 0;
  }

  dispose(): void {
    this.queue.free();
    this.world.free();
  }

  // ---------------------------------------------------------------- internals

  private slotOrThrow(entityId: number): number {
    const s = this.slotById.get(entityId);
    if (s === undefined) throw new Error(`no body for entity ${entityId}`);
    return s;
  }

  private readBack(slot: number): void {
    const b = this.bodies[slot];
    const t = b.translation();
    const q = b.rotation();
    const v = b.linvel();
    const w = b.angvel();
    const o = slot * STATE_STRIDE;
    this.cur[o] = t.x;
    this.cur[o + 1] = t.z;
    this.cur[o + 2] = 2 * Math.atan2(q.y, q.w);
    this.cur[o + 3] = v.x;
    this.cur[o + 4] = v.z;
    this.cur[o + 5] = w.y;
  }

  private handleForceEvent(e: TempContactForceEvent): void {
    const c1 = e.collider1();
    const c2 = e.collider2();
    let wallIdx = this.wallIndexByCollider.get(c1);
    let entityId = this.entityByCollider.get(c2);
    if (wallIdx === undefined || entityId === undefined) {
      wallIdx = this.wallIndexByCollider.get(c2);
      entityId = this.entityByCollider.get(c1);
    }
    if (wallIdx === undefined || entityId === undefined) return; // body-body contact
    const impulse = e.totalForceMagnitude() * this.world.timestep;
    if (impulse < this.minWallHitImpulse) return;
    const slot = this.slotById.get(entityId)!;
    const t = this.bodies[slot].translation();
    const r = this.walls[wallIdx];
    const ts = this.tileSize;
    const tx = clampInt(Math.floor((t.x - this.originX) / ts), r.tx, r.tx + r.w! - 1);
    const tz = clampInt(Math.floor((t.z - this.originZ) / ts), r.tz, r.tz + r.h! - 1);
    if (this.hitCount === this.hitEntity.length) this.growHits();
    const i = this.hitCount++;
    this.hitEntity[i] = entityId;
    this.hitWall[i] = r.id;
    this.hitTileX[i] = tx;
    this.hitTileZ[i] = tz;
    this.hitImpulse[i] = impulse;
  }

  private grow(): void {
    const cap = this.ids.length * 2;
    const ids = new Int32Array(cap);
    ids.set(this.ids);
    this.ids = ids;
    const m = new Float64Array(cap);
    m.set(this.masses);
    this.masses = m;
    const c = new Float64Array(cap * STATE_STRIDE);
    c.set(this.cur);
    this.cur = c;
    const p = new Float64Array(cap * STATE_STRIDE);
    p.set(this.prev);
    this.prev = p;
  }

  private growHits(): void {
    const cap = this.hitEntity.length * 2;
    const g32 = (a: Int32Array) => {
      const n = new Int32Array(cap);
      n.set(a);
      return n;
    };
    this.hitEntity = g32(this.hitEntity);
    this.hitWall = g32(this.hitWall);
    this.hitTileX = g32(this.hitTileX);
    this.hitTileZ = g32(this.hitTileZ);
    const imp = new Float64Array(cap);
    imp.set(this.hitImpulse);
    this.hitImpulse = imp;
  }
}

export interface PhysicsState {
  /** Base64 Rapier world snapshot. */
  rapier: string;
  bodies: { id: number; handle: number; collider: number; mass: number }[];
  walls: (WallRect & { body: number })[];
  /** Station floor chunks (absent in saves from before floors had colliders). */
  floors?: { key: number; body: number; rects: FloorRect[] }[];
  wallColliders: [number, number][];
  cur: number[];
  prev: number[];
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK) as unknown as number[]);
  }
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function clampInt(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
