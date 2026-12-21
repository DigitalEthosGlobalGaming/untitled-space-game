// Orchestrates the salvage loop for one fixed tick:
//   preStep  : stream spawning, beam forces
//   (physics.step)
//   postStep : wall hits -> hullHit / impact detonations, over-pull detonations, hopper capture,
//              structure strikes -> wrecked, out-of-bounds despawn
// Events are plain objects, drained once per tick via drainEvents().
import { hypot, sq } from '../../core/dmath.ts';
import { STATE_STRIDE, type PhysicsWorld } from '../physics/physicsWorld.ts';
import { DebrisField, DEFAULT_STREAM, type StreamConfig } from './debrisField.ts';
import { HopperSystem } from './hopper.ts';
import { TractorSystem } from './tractorBeam.ts';
import { TugSystem } from './tug.ts';
import { resolveTuning, type SalvageTuning } from './tuning.ts';
import { shapeRadius, type DebrisDef, type DebrisInstance, type LootTable, type Rng, type SalvageEvent, type WreckCause } from './types.ts';

export interface SalvageSimOptions {
  physics: PhysicsWorld;
  defs: readonly DebrisDef[];
  lootTables: readonly LootTable[];
  rng: Rng;
  stream?: Partial<StreamConfig>;
  tuning?: Partial<SalvageTuning>;
  /** Entity id allocator (ECS). Defaults to an internal counter starting at 1_000_000. */
  allocId?: (defId: string) => number;
}

export interface SalvageSimState {
  tick: number;
  tuning: SalvageTuning;
  stream: StreamConfig;
  field: ReturnType<DebrisField['getState']>;
  tractor: ReturnType<TractorSystem['getState']>;
  hoppers: ReturnType<HopperSystem['getState']>;
}

export class SalvageSim {
  readonly physics: PhysicsWorld;
  readonly tuning: SalvageTuning;
  readonly field: DebrisField;
  readonly tractor: TractorSystem;
  readonly hoppers: HopperSystem;
  readonly tugs: TugSystem;
  readonly rng: Rng;
  tick = 0;
  /**
   * Station platform test: does a circle (world x, z, radius) overlap a platform tile? Set by the
   * game. Platforms are static colliders (see PhysicsWorld.setFloorChunk); without this hook
   * debris never ghosts back to colliding and drift doesn't steer around them.
   */
  floorOverlap: ((x: number, z: number, r: number) => boolean) | undefined;
  /**
   * Station building test: index of a tile holding a building that a circle (world x, z, radius)
   * touches, or -1. Set by the game; free debris touching one is wrecked.
   */
  structureContact: ((x: number, z: number, r: number) => number) | undefined;

  private events: SalvageEvent[] = [];
  private drained: SalvageEvent[] = [];
  private readonly pendingExplosions: { id: number; cause: 'overpull' | 'impact' }[] = [];
  /** Debris that struck a hull wall this tick -> the wall id (wrecked after hopper capture). */
  private readonly struck = new Map<number, number>();

  constructor(opts: SalvageSimOptions) {
    this.physics = opts.physics;
    this.rng = opts.rng;
    this.tuning = resolveTuning(opts.tuning);
    const stream: StreamConfig = { ...DEFAULT_STREAM, ...opts.stream };
    this.field = new DebrisField(this.physics, opts.defs, stream, this.rng, this.tuning.despawnMargin, opts.allocId);
    this.tractor = new TractorSystem(this.physics, this.field, this.tuning, this.events);
    this.tugs = new TugSystem(this.physics, this.field, this.tuning);
    const tables = new Map(opts.lootTables.map((t) => [t.id, t] as const));
    this.hoppers = new HopperSystem(this.physics, this.field, this.tractor, tables, this.rng, this.tuning, this.events);
  }

  /** Convenience: preStep + physics.step + postStep. Use the split form if other systems share the world. */
  step(): void {
    this.preStep();
    this.physics.step();
    this.postStep();
  }

  preStep(): void {
    const dt = this.physics.dt;
    this.field.update(dt, this.tick);
    this.tractor.update(dt, this.tick);
    this.tugs.update(dt, (id) => this.tractor.locks.has(id));
    this.updateFloorCollision();
    this.applyStreamDrift(dt);
  }

  /**
   * Hand tug (T115): yank a piece toward `tugs.target`. An automated beam on it lets go; a piece a
   * player holds can't be tugged.
   */
  tug(entityId: number): boolean {
    const d = this.field.get(entityId);
    if (!d) return false;
    const holders = [...(this.tractor.locks.get(entityId)?.emitterIds ?? [])];
    if (holders.some((id) => this.tractor.getEmitter(id)?.mode === 'manual')) return false;
    if (!this.tugs.start(d)) return false;
    for (const id of holders) this.tractor.release(id, entityId);
    return true;
  }

  /**
   * Beam-held (or tugged) debris passes over platforms (so it still reaches its hopper); free debris collides
   * with them again once it no longer overlaps any.
   */
  private updateFloorCollision(): void {
    const s = this.physics.state;
    for (const d of this.field.list) {
      if (d.tug || this.tractor.locks.has(d.id)) {
        if (!d.ghost) this.setGhost(d, true);
        continue;
      }
      if (!d.ghost) continue;
      const o = this.physics.slotOf(d.id) * STATE_STRIDE;
      if (!this.floorOverlap?.(s[o], s[o + 1], shapeRadius(d.def.shape))) this.setGhost(d, false);
    }
  }

  /** Let debris pass over platforms (true) or collide with them (false). */
  setGhost(d: DebrisInstance, ghost: boolean): void {
    d.ghost = ghost;
    this.physics.setFloorCollision(d.id, !ghost);
  }

  /** Debris no beam is holding eases back to its cruising velocity, so a dropped piece rejoins
   *  the stream instead of hanging in space. */
  private applyStreamDrift(dt: number): void {
    const tau = this.tuning.driftReturnTime;
    if (tau <= 0) return;
    const k = Math.min(1, dt / tau);
    const s = this.physics.state;
    for (const d of this.field.list) {
      if (d.tug || this.tractor.locks.has(d.id)) continue;
      const slot = this.physics.slotOf(d.id);
      if (slot < 0) continue;
      const o = slot * STATE_STRIDE;
      const m = this.physics.mass(d.id);
      let tvx = d.driftVx;
      let tvz = d.driftVz;
      if (!d.ghost && !d.direct && this.floorOverlap) [tvx, tvz] = this.deflect(d, s[o], s[o + 1], s[o + 3], s[o + 4], tvx, tvz);
      this.physics.applyImpulse(d.id, m * (tvx - s[o + 3]) * k, m * (tvz - s[o + 4]) * k);
    }
  }

  /**
   * Drift target for a piece whose path runs into a platform: slide sideways along the edge, to
   * the side that's open (on a tie, the side it's already moving to, else a fixed side).
   */
  private deflect(d: DebrisInstance, x: number, z: number, vx: number, vz: number, tvx: number, tvz: number): [number, number] {
    const speed = hypot(tvx, tvz);
    if (speed < 1e-6) return [tvx, tvz];
    const ux = tvx / speed;
    const uz = tvz / speed;
    const r = shapeRadius(d.def.shape);
    const ahead = r + this.tuning.stationDeflectLookahead;
    const hit = this.floorOverlap!;
    if (!hit(x + ux * ahead, z + uz * ahead, r)) return [tvx, tvz];
    // Perpendicular to the drift; probe diagonally ahead on both sides.
    const lx = uz;
    const lz = -ux;
    const leftOpen = !hit(x + (lx + ux) * ahead, z + (lz + uz) * ahead, r);
    const rightOpen = !hit(x + (ux - lx) * ahead, z + (uz - lz) * ahead, r);
    let side = 1;
    if (leftOpen !== rightOpen) side = leftOpen ? 1 : -1;
    else if (Math.abs(vx * lx + vz * lz) > 0.05) side = vx * lx + vz * lz > 0 ? 1 : -1;
    return [lx * side * speed, lz * side * speed];
  }

  postStep(): void {
    const tick = this.tick;
    const s = this.physics.state;

    // Wall impacts.
    this.physics.forEachWallHit((entityId, wallId, tileX, tileZ, impulse) => {
      this.events.push({ type: 'hullHit', tick, entityId, wallId, tileX, tileZ, impulse, source: 'impact' });
      const d = this.field.get(entityId);
      if (d?.def.volatile && impulse > d.def.volatile.impactImpulse) this.queueExplosion(entityId, 'impact');
      else if (d && !this.struck.has(entityId)) this.struck.set(entityId, wallId);
    });

    // Over-pulled volatiles: approach speed toward the lead beam's hopper point.
    for (const lock of this.tractor.locks.values()) {
      const d = this.field.get(lock.targetId);
      const vol = d?.def.volatile;
      if (!d || !vol) continue;
      const lead = this.tractor.leadEmitter(lock.targetId)!;
      const o = this.physics.slotOf(lock.targetId) * STATE_STRIDE;
      const hx = lead.hopperX - s[o], hz = lead.hopperZ - s[o + 1];
      const dist = hypot(hx, hz);
      if (dist < 1e-6) continue;
      const approach = (s[o + 3] * hx + s[o + 4] * hz) / dist;
      if (approach > vol.maxPullSpeed) {
        d.overpull += this.physics.dt;
        if (d.overpull >= (vol.fuse ?? 0)) this.queueExplosion(lock.targetId, 'overpull');
      } else d.overpull = Math.max(0, d.overpull - this.physics.dt);
    }
    // Tugs burn the same fuse: one is safe, a quick series sets a volatile off.
    for (const d of this.field.list) {
      const vol = d.def.volatile;
      if (!d.tug || !vol) continue;
      if ((this.tugs.approach(d)?.speed ?? 0) > vol.maxPullSpeed) {
        d.overpull += this.physics.dt;
        if (d.overpull >= (vol.fuse ?? 0)) this.queueExplosion(d.id, 'overpull');
      } else d.overpull = Math.max(0, d.overpull - this.physics.dt);
    }
    for (const e of this.pendingExplosions) this.explode(e.id, e.cause);
    this.pendingExplosions.length = 0;

    this.wreckHullStrikes();
    this.hoppers.update(tick);
    this.wreckBuildingContacts();

    // Despawn anything that drifted out of the play area.
    const list = this.field.list;
    for (let i = list.length - 1; i >= 0; i--) {
      const d = list[i];
      const o = this.physics.slotOf(d.id) * STATE_STRIDE;
      if (this.field.isOutOfBounds(s[o], s[o + 1])) {
        this.tractor.onTargetRemoved(d.id, tick, 'range');
        this.field.remove(d.id);
        this.events.push({ type: 'despawned', tick, entityId: d.id, defId: d.def.id });
      }
    }

    this.tick++;
  }

  /** Detonate a volatile debris piece now (also usable by other systems, e.g. fire). */
  explode(entityId: number, cause: 'overpull' | 'impact'): boolean {
    const d = this.field.get(entityId);
    const vol = d?.def.volatile;
    if (!d || !vol) return false;
    const tick = this.tick;
    const x = this.physics.x(entityId);
    const z = this.physics.z(entityId);
    this.tractor.onTargetRemoved(entityId, tick, 'destroyed');
    this.field.remove(entityId);
    this.physics.applyRadialImpulse(x, z, vol.radius, vol.impulse);
    this.events.push({ type: 'exploded', tick, entityId, defId: d.def.id, x, z, radius: vol.radius, cause });
    this.physics.forEachWallTileInRadius(x, z, vol.radius, (wallId, tileX, tileZ, dist) => {
      const dmg = vol.wallDamage * (1 - dist / vol.radius);
      if (dmg > 0) {
        this.events.push({ type: 'hullHit', tick, entityId, wallId, tileX, tileZ, impulse: dmg, source: 'explosion' });
      }
    });
    return true;
  }

  /**
   * Debris that hit a hull wall this tick breaks up, before hopper capture (so a free piece that
   * bounces to a stop inside the Core ring is not caught). A piece a beam is bringing in is spared
   * while it is inside its destination's catch zone (the Core's hull sits inside the Core ring; a
   * collector beside a wall): the hopper catches it instead.
   */
  private wreckHullStrikes(): void {
    const struck = this.struck;
    if (this.tuning.wreckOnStructureHit) {
      for (const [id, wallId] of struck) {
        const d = this.field.get(id);
        if (d && !this.arriving(d)) this.wreck(d, 'hull', wallId);
      }
    }
    struck.clear();
  }

  /** After capture: free debris touching a platform tile that holds a building breaks up. */
  private wreckBuildingContacts(): void {
    const hit = this.structureContact;
    if (!hit || !this.tuning.wreckOnStructureHit) return;
    const s = this.physics.state;
    const margin = this.tuning.structureContactMargin;
    const list = this.field.list;
    for (let i = list.length - 1; i >= 0; i--) {
      const d = list[i];
      // Beam-held (and still-ghosted) pieces pass over platforms and the buildings on them.
      if (d.ghost || this.tractor.locks.has(d.id)) continue;
      const o = this.physics.slotOf(d.id) * STATE_STRIDE;
      const tile = hit(s[o], s[o + 1], shapeRadius(d.def.shape) + margin);
      if (tile >= 0) this.wreck(d, 'building', tile);
    }
  }

  /** A beam (or tug) is pulling this piece and it is already inside the catch zone it is being pulled to. */
  private arriving(d: DebrisInstance): boolean {
    const lead = this.tractor.leadEmitter(d.id);
    const to = lead ? { x: lead.hopperX, z: lead.hopperZ } : d.tug ? this.tugs.target : undefined;
    if (!to) return false;
    const x = this.physics.x(d.id);
    const z = this.physics.z(d.id);
    const r = shapeRadius(d.def.shape);
    for (const h of this.hoppers.hoppers) {
      if (h.disabled || h.x !== to.x || h.z !== to.z) continue;
      const reach = h.radius + (h.addTargetRadius || h.instant ? r : 0);
      if (sq(x - h.x) + sq(z - h.z) <= reach * reach) return true;
    }
    return false;
  }

  /** Break a debris piece up against station structure: gone, no loot. */
  private wreck(d: DebrisInstance, cause: WreckCause, tile: number): void {
    const tick = this.tick;
    const x = this.physics.x(d.id);
    const z = this.physics.z(d.id);
    this.tractor.onTargetRemoved(d.id, tick, 'destroyed');
    this.field.remove(d.id);
    this.events.push({ type: 'wrecked', tick, entityId: d.id, defId: d.def.id, x, z, radius: shapeRadius(d.def.shape), cause, tile });
  }

  /** Storyteller "derelict signal" hook: spawn a rare wreck on the stream. Returns its entity id. */
  spawnWreck(defId: string, laneT?: number): number {
    return this.field.spawnWreck(defId, this.tick, this.tuning.wreckSpeedMultiplier, laneT);
  }

  /** Serializable salvage state (bodies themselves are saved with the physics snapshot). */
  getState(): SalvageSimState {
    return {
      tick: this.tick,
      tuning: { ...this.tuning },
      stream: structuredClone(this.field.config),
      field: this.field.getState(),
      tractor: this.tractor.getState(),
      hoppers: this.hoppers.getState(),
    };
  }

  setState(s: SalvageSimState): void {
    this.tick = s.tick;
    Object.assign(this.tuning, s.tuning);
    this.field.config = structuredClone(s.stream);
    this.field.setState(s.field);
    this.tractor.setState(s.tractor);
    this.hoppers.setState(s.hoppers);
    this.events.length = 0;
    this.drained.length = 0;
    this.pendingExplosions.length = 0;
    this.struck.clear();
  }

  /** Events produced since the last drain. The returned array is reused: copy if you keep it. */
  drainEvents(): readonly SalvageEvent[] {
    const out = this.events;
    // Swap buffers; subsystems hold a reference to `events`, so swap contents instead of arrays.
    this.drained.length = 0;
    for (let i = 0; i < out.length; i++) this.drained.push(out[i]);
    out.length = 0;
    return this.drained;
  }

  private queueExplosion(id: number, cause: 'overpull' | 'impact'): void {
    for (const e of this.pendingExplosions) if (e.id === id) return;
    this.pendingExplosions.push({ id, cause });
  }
}
