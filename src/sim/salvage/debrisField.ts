// Orbital debris stream: spawns weighted debris along a spawn line drifting across the play area,
// despawns what leaves the bounds, enforces a global cap, and exposes a rare-wreck hook for the
// storyteller's "derelict signal" event.
import { atan2, cos, hypot, sin } from '../../core/dmath.ts';
import type { PhysicsWorld } from '../physics/physicsWorld.ts';
import { pickWeightedIndex, randRange } from './random.ts';
import type { DebrisDef, DebrisInstance, LootDrop, Rng } from './types.ts';

export interface StreamConfig {
  /** Play bounds (world units). Debris outside bounds + despawnMargin is removed. */
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  /** Spawn line endpoints (usually just outside the upstream edge of the bounds). */
  spawnLine: { ax: number; az: number; bx: number; bz: number };
  /** Mean drift velocity (m/s). */
  driftX: number;
  driftZ: number;
  /** Fractional speed jitter (0.25 = +/-25 %). */
  speedJitter: number;
  /** Heading jitter (radians, +/-). */
  angleJitter: number;
  /** Max spin (rad/s, +/-). */
  spinMax: number;
  /** Ambient spawns per second. */
  spawnRate: number;
  /** Global cap on stream debris (event wrecks may exceed it). */
  maxDebris: number;
}

/** How the stream grows with the Core's reach (T148). `reach` is in tiles beyond the starting range. */
export interface StreamGrowth {
  /** Core beam range at which the stream still has its base size. */
  fromRange: number;
  /** Extra half-width of the band per tile of extra reach. */
  width: number;
  /** Extra distance to the spawn line and to every play bound per tile of extra reach. */
  out: number;
}

export const DEFAULT_STREAM: StreamConfig = {
  bounds: { minX: -40, maxX: 40, minZ: -30, maxZ: 30 },
  spawnLine: { ax: -42, az: -28, bx: -42, bz: 28 },
  driftX: 2.5,
  driftZ: 0,
  speedJitter: 0.3,
  angleJitter: 0.12,
  spinMax: 0.8,
  spawnRate: 0.6,
  maxDebris: 120,
};

export class DebrisField {
  /** Dense list of live debris (order is deterministic; swap-removed). */
  readonly list: DebrisInstance[] = [];
  private readonly byId = new Map<number, DebrisInstance>();
  private readonly defs = new Map<string, DebrisDef>();
  private streamPicks: { weight: number; def: DebrisDef }[] = [];
  private spawnAcc = 0;
  private nextId: number;
  readonly physics: PhysicsWorld;
  config: StreamConfig;
  private grownWidth = 0;
  private grownOut = 0;
  private readonly rng: Rng;
  private readonly despawnMargin: number;
  private readonly allocId: ((defId: string) => number) | undefined;
  /** Called after a debris body is removed (e.g. to despawn its ECS entity). */
  onRemove: ((entityId: number) => void) | undefined;
  /** Called for each piece the ambient stream spawns (not storms, wrecks or ejecta). */
  onStreamSpawn: ((d: DebrisInstance) => void) | undefined;

  constructor(
    physics: PhysicsWorld,
    defs: readonly DebrisDef[],
    config: StreamConfig,
    rng: Rng,
    despawnMargin: number,
    allocId?: (defId: string) => number,
    firstId = 1_000_000,
  ) {
    this.physics = physics;
    this.config = config;
    this.rng = rng;
    this.despawnMargin = despawnMargin;
    this.allocId = allocId;
    this.nextId = firstId;
    this.setDefs(defs);
  }

  /**
   * Widen the stream (derived from research each tick, so not saved). Pieces stay as close together
   * as before: a wider band brings proportionally more of them.
   */
  grow(width: number, out: number): void {
    this.grownWidth = Math.max(0, width);
    this.grownOut = Math.max(0, out);
  }

  /** The spawn line as widened. */
  get spawnLine(): StreamConfig['spawnLine'] {
    const l = this.config.spawnLine;
    if (this.grownWidth === 0 && this.grownOut === 0) return l;
    const c = this.config;
    const len = hypot(l.bx - l.ax, l.bz - l.az) || 1;
    const wx = ((l.bx - l.ax) / len) * this.grownWidth;
    const wz = ((l.bz - l.az) / len) * this.grownWidth;
    const drift = hypot(c.driftX, c.driftZ) || 1;
    const ox = (c.driftX / drift) * this.grownOut;
    const oz = (c.driftZ / drift) * this.grownOut;
    return { ax: l.ax - wx - ox, az: l.az - wz - oz, bx: l.bx + wx - ox, bz: l.bz + wz - oz };
  }

  /** The play bounds as widened. */
  get bounds(): StreamConfig['bounds'] {
    const b = this.config.bounds;
    const o = this.grownOut;
    return o === 0 ? b : { minX: b.minX - o, maxX: b.maxX + o, minZ: b.minZ - o, maxZ: b.maxZ + o };
  }

  /** Band width compared with the base one: scales the spawn rate and the cap. */
  private get density(): number {
    const l = this.config.spawnLine;
    return 1 + (2 * this.grownWidth) / Math.max(1, hypot(l.bx - l.ax, l.bz - l.az));
  }

  setDefs(defs: readonly DebrisDef[]): void {
    this.defs.clear();
    for (const d of defs) this.defs.set(d.id, d);
    this.streamPicks = defs.filter((d) => d.spawnWeight > 0).map((def) => ({ weight: def.spawnWeight, def }));
  }

  getDef(id: string): DebrisDef | undefined {
    return this.defs.get(id);
  }

  get(entityId: number): DebrisInstance | undefined {
    return this.byId.get(entityId);
  }

  /** Internal state for saves (bodies live in the physics snapshot). */
  getState(): { spawnAcc: number; nextId: number; list: { id: number; def: string; spawnTick: number; hopperEntrySpeed: number | null; overpull?: number; driftVx?: number; driftVz?: number; ghost?: boolean; direct?: boolean; tug?: number; prize?: LootDrop }[] } {
    return {
      spawnAcc: this.spawnAcc,
      nextId: this.nextId,
      list: this.list.map((d) => ({
        id: d.id,
        def: d.def.id,
        spawnTick: d.spawnTick,
        hopperEntrySpeed: Number.isNaN(d.hopperEntrySpeed) ? null : d.hopperEntrySpeed,
        overpull: d.overpull,
        driftVx: d.driftVx,
        driftVz: d.driftVz,
        ...(d.ghost ? { ghost: true } : {}),
        ...(d.direct ? { direct: true } : {}),
        ...(d.tug ? { tug: d.tug } : {}),
        ...(d.prize ? { prize: { ...d.prize } } : {}),
      })),
    };
  }

  /** Restore records; the physics bodies must already exist (restored from the physics snapshot). */
  setState(s: ReturnType<DebrisField['getState']>): void {
    this.spawnAcc = s.spawnAcc;
    this.nextId = s.nextId;
    this.list.length = 0;
    this.byId.clear();
    for (const r of s.list) {
      const def = this.defs.get(r.def);
      if (!def) throw new Error(`unknown debris def ${r.def} in save`);
      if (!this.physics.has(r.id)) throw new Error(`debris ${r.id} has no physics body in save`);
      const inst: DebrisInstance = {
        id: r.id,
        def,
        spawnTick: r.spawnTick,
        hopperEntrySpeed: r.hopperEntrySpeed ?? NaN,
        overpull: r.overpull ?? 0,
        driftVx: r.driftVx ?? this.config.driftX,
        driftVz: r.driftVz ?? this.config.driftZ,
        ghost: r.ghost ?? false,
        ...(r.direct ? { direct: true } : {}),
        ...(r.tug ? { tug: r.tug } : {}),
        ...(r.prize ? { prize: { ...r.prize } } : {}),
      };
      this.list.push(inst);
      this.byId.set(r.id, inst);
    }
  }

  get count(): number {
    return this.list.length;
  }

  /** Ambient spawning for one tick. */
  update(dt: number, tick: number): void {
    const more = this.density;
    this.spawnAcc += this.config.spawnRate * more * dt;
    while (this.spawnAcc >= 1) {
      if (this.list.length >= this.config.maxDebris * more) {
        this.spawnAcc = 1; // hold one spawn pending until there's room
        break;
      }
      this.spawnAcc -= 1;
      const i = pickWeightedIndex(this.rng, this.streamPicks);
      if (i < 0) break;
      const d = this.byId.get(this.spawnOnStream(this.streamPicks[i].def, tick, 1));
      if (d) this.onStreamSpawn?.(d);
    }
  }

  /** Spawn one weighted-random stream def on the spawn line (ignores the spawn timer). */
  spawnRandomOnStream(tick: number): number {
    const i = pickWeightedIndex(this.rng, this.streamPicks);
    return i < 0 ? -1 : this.spawnOnStream(this.streamPicks[i].def, tick, 1);
  }

  /** Spawn a specific def somewhere on the spawn line with stream velocity. */
  spawnOnStream(def: DebrisDef, tick: number, speedMul: number, laneT?: number): number {
    const c = this.config;
    const t = laneT ?? this.rng();
    const line = this.spawnLine;
    const x = line.ax + (line.bx - line.ax) * t;
    const z = line.az + (line.bz - line.az) * t;
    const baseSpeed = hypot(c.driftX, c.driftZ);
    const heading = atan2(c.driftZ, c.driftX) + randRange(this.rng, -c.angleJitter, c.angleJitter);
    const speed = baseSpeed * speedMul * (1 + randRange(this.rng, -c.speedJitter, c.speedJitter));
    const spin = randRange(this.rng, -c.spinMax, c.spinMax);
    const rot = randRange(this.rng, -Math.PI, Math.PI);
    // Spawns with a little heading jitter, but cruises straight along the stream at its own speed.
    const dir = baseSpeed > 0 ? speed / baseSpeed : 0;
    return this.spawn(def.id, x, z, cos(heading) * speed, sin(heading) * speed, spin, tick, rot, c.driftX * dir, c.driftZ * dir);
  }

  /**
   * Storyteller hook ("derelict signal"): spawn a rare wreck on the stream, ignoring the cap.
   * Returns the entity id.
   */
  spawnWreck(defId: string, tick: number, speedMul: number, laneT?: number): number {
    const def = this.defs.get(defId);
    if (!def) throw new Error(`unknown debris def ${defId}`);
    return this.spawnOnStream(def, tick, speedMul, laneT);
  }

  /** Spawn at an explicit position/velocity (tests, scripted events, breach ejecta). */
  spawn(
    defId: string,
    x: number,
    z: number,
    vx: number,
    vz: number,
    angVel: number,
    tick: number,
    rotY = 0,
    driftVx = this.config.driftX,
    driftVz = this.config.driftZ,
  ): number {
    const def = this.defs.get(defId);
    if (!def) throw new Error(`unknown debris def ${defId}`);
    const id = this.allocId ? this.allocId(defId) : this.nextId++;
    this.physics.addBody(id, {
      x,
      z,
      rotY,
      vx,
      vz,
      angVel,
      shape: def.shape,
      mass: def.mass,
      restitution: def.restitution,
      ccd: def.wreck,
    });
    const inst: DebrisInstance = { id, def, spawnTick: tick, hopperEntrySpeed: NaN, overpull: 0, driftVx, driftVz, ghost: false };
    this.list.push(inst);
    this.byId.set(id, inst);
    return id;
  }

  /** Remove debris (body + record). */
  remove(entityId: number): DebrisInstance | undefined {
    const inst = this.byId.get(entityId);
    if (!inst) return undefined;
    this.byId.delete(entityId);
    const i = this.list.indexOf(inst);
    const last = this.list.pop()!;
    if (i < this.list.length) this.list[i] = last;
    this.physics.remove(entityId);
    this.onRemove?.(entityId);
    return inst;
  }

  isOutOfBounds(x: number, z: number): boolean {
    const b = this.bounds;
    const m = this.despawnMargin;
    return x < b.minX - m || x > b.maxX + m || z < b.minZ - m || z > b.maxZ + m;
  }
}
