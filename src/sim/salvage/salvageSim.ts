// Orchestrates the salvage loop for one fixed tick:
//   preStep  : stream spawning, beam forces
//   (physics.step)
//   postStep : wall hits -> hullHit / impact detonations, over-pull detonations, hopper capture,
//              out-of-bounds despawn
// Events are plain objects, drained once per tick via drainEvents().
import { STATE_STRIDE, type PhysicsWorld } from '../physics/physicsWorld.ts';
import { DebrisField, DEFAULT_STREAM, type StreamConfig } from './debrisField.ts';
import { HopperSystem } from './hopper.ts';
import { TractorSystem } from './tractorBeam.ts';
import { resolveTuning, type SalvageTuning } from './tuning.ts';
import type { DebrisDef, LootTable, Rng, SalvageEvent } from './types.ts';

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
  readonly rng: Rng;
  tick = 0;

  private events: SalvageEvent[] = [];
  private drained: SalvageEvent[] = [];
  private readonly pendingExplosions: { id: number; cause: 'overpull' | 'impact' }[] = [];

  constructor(opts: SalvageSimOptions) {
    this.physics = opts.physics;
    this.rng = opts.rng;
    this.tuning = resolveTuning(opts.tuning);
    const stream: StreamConfig = { ...DEFAULT_STREAM, ...opts.stream };
    this.field = new DebrisField(this.physics, opts.defs, stream, this.rng, this.tuning.despawnMargin, opts.allocId);
    this.tractor = new TractorSystem(this.physics, this.field, this.tuning, this.events);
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
    this.applyStreamDrift(dt);
  }

  /** Debris no beam is holding eases back to its cruising velocity, so a dropped piece rejoins
   *  the stream instead of hanging in space. */
  private applyStreamDrift(dt: number): void {
    const tau = this.tuning.driftReturnTime;
    if (tau <= 0) return;
    const k = Math.min(1, dt / tau);
    const s = this.physics.state;
    for (const d of this.field.list) {
      if (this.tractor.locks.has(d.id)) continue;
      const slot = this.physics.slotOf(d.id);
      if (slot < 0) continue;
      const o = slot * STATE_STRIDE;
      const m = this.physics.mass(d.id);
      this.physics.applyImpulse(d.id, m * (d.driftVx - s[o + 3]) * k, m * (d.driftVz - s[o + 4]) * k);
    }
  }

  postStep(): void {
    const tick = this.tick;
    const s = this.physics.state;

    // Wall impacts.
    this.physics.forEachWallHit((entityId, wallId, tileX, tileZ, impulse) => {
      this.events.push({ type: 'hullHit', tick, entityId, wallId, tileX, tileZ, impulse, source: 'impact' });
      const d = this.field.get(entityId);
      if (d?.def.volatile && impulse > d.def.volatile.impactImpulse) this.queueExplosion(entityId, 'impact');
    });

    // Over-pulled volatiles: approach speed toward the lead beam's hopper point.
    for (const lock of this.tractor.locks.values()) {
      const d = this.field.get(lock.targetId);
      const vol = d?.def.volatile;
      if (!d || !vol) continue;
      const lead = this.tractor.leadEmitter(lock.targetId)!;
      const o = this.physics.slotOf(lock.targetId) * STATE_STRIDE;
      const hx = lead.hopperX - s[o], hz = lead.hopperZ - s[o + 1];
      const dist = Math.hypot(hx, hz);
      if (dist < 1e-6) continue;
      const approach = (s[o + 3] * hx + s[o + 4] * hz) / dist;
      if (approach > vol.maxPullSpeed) {
        d.overpull += this.physics.dt;
        if (d.overpull >= (vol.fuse ?? 0)) this.queueExplosion(lock.targetId, 'overpull');
      } else d.overpull = Math.max(0, d.overpull - this.physics.dt);
    }
    for (const e of this.pendingExplosions) this.explode(e.id, e.cause);
    this.pendingExplosions.length = 0;

    this.hoppers.update(tick);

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
