// Tractor beams: emitters lock debris and pull it toward a hopper point with a force-limited
// spring-damper (a velocity servo). Several emitters on one target pool their max force.
// Manual emitters take targets from player commands; automated arrays pick targets by a score.
import { hypot } from '../../core/dmath.ts';
import { STATE_STRIDE, type PhysicsWorld } from '../physics/physicsWorld.ts';
import type { DebrisField } from './debrisField.ts';
import type { SalvageTuning } from './tuning.ts';
import { shapeRadius, type BeamBreakReason, type DebrisInstance, type SalvageEvent } from './types.ts';

export type BeamMode = 'manual' | 'auto';

export interface EmitterConfig {
  x: number;
  z: number;
  range: number;
  /** Max force (N) this emitter contributes. */
  maxForce: number;
  /** Max pull speed (m/s). */
  maxPullSpeed: number;
  /** Number of simultaneous targets. */
  capacity: number;
  mode: BeamMode;
  /** Point the beam pulls toward (usually a hopper). Defaults to the emitter position. */
  hopperX?: number;
  hopperZ?: number;
  /** Current pull speed setting (<= maxPullSpeed). Defaults to maxPullSpeed. */
  pullSpeed?: number;
  /**
   * Targets are pulled to a ring of this radius around the hopper point instead of the point
   * itself (e.g. a Core inside hull walls catches debris just outside the hull). Default 0.
   */
  hopperStandoff?: number;
}

export interface Emitter {
  readonly id: number;
  x: number;
  z: number;
  range: number;
  maxForce: number;
  maxPullSpeed: number;
  capacity: number;
  mode: BeamMode;
  hopperX: number;
  hopperZ: number;
  pullSpeed: number;
  hopperStandoff: number;
  /** Locked target entity ids. */
  readonly targets: number[];
}

/** Shared state for every target with at least one beam on it. */
export interface TargetLock {
  readonly targetId: number;
  /** Emitter ids, in lock order; the first is the lead (its hopper point is used). */
  readonly emitterIds: number[];
  /** Seconds of accumulated overload. */
  overload: number;
  /** |required force| / available force last tick (>1 = straining). For beam visuals. */
  strain: number;
  /** Seconds the target has been held by at least one beam (drives the pull ramp). */
  held: number;
}

/** Higher is better; -Infinity = never pick. */
export type AutoScoreFn = (
  emitter: Readonly<Emitter>,
  debris: Readonly<DebrisInstance>,
  dist: number,
  beamsOnTarget: number,
  tuning: SalvageTuning,
) => number;

export const defaultAutoScore: AutoScoreFn = (emitter, debris, dist, beamsOnTarget, t) => {
  const def = debris.def;
  if (def.wreck) return -Infinity; // special wrecks are the player's job
  if (beamsOnTarget > 0) return -Infinity; // don't steal / double up on routine debris
  if (def.volatile && emitter.pullSpeed > def.volatile.maxPullSpeed) return -Infinity; // would set it off
  const hazard = def.volatile ? 1 : 0;
  return def.value * t.autoScoreValue - dist * t.autoScoreDistance - hazard * t.autoScoreHazard;
};

export class TractorSystem {
  readonly emitters: Emitter[] = [];
  readonly locks = new Map<number, TargetLock>();
  /** Multiplier on all beam max forces (research efficiency hook). */
  forceMultiplier = 1;
  /** Multiplier on all pull speeds (research efficiency hook). */
  speedMultiplier = 1;
  scoreFn: AutoScoreFn = defaultAutoScore;

  private nextEmitterId = 1;
  private readonly byId = new Map<number, Emitter>();

  private readonly physics: PhysicsWorld;
  private readonly field: DebrisField;
  private readonly tuning: SalvageTuning;
  private readonly events: SalvageEvent[];

  constructor(physics: PhysicsWorld, field: DebrisField, tuning: SalvageTuning, events: SalvageEvent[]) {
    this.physics = physics;
    this.field = field;
    this.tuning = tuning;
    this.events = events;
  }

  addEmitter(cfg: EmitterConfig): number {
    const e: Emitter = {
      id: this.nextEmitterId++,
      x: cfg.x,
      z: cfg.z,
      range: cfg.range,
      maxForce: cfg.maxForce,
      maxPullSpeed: cfg.maxPullSpeed,
      capacity: cfg.capacity,
      mode: cfg.mode,
      hopperX: cfg.hopperX ?? cfg.x,
      hopperZ: cfg.hopperZ ?? cfg.z,
      pullSpeed: Math.min(cfg.pullSpeed ?? cfg.maxPullSpeed, cfg.maxPullSpeed),
      hopperStandoff: cfg.hopperStandoff ?? 0,
      targets: [],
    };
    this.emitters.push(e);
    this.byId.set(e.id, e);
    return e.id;
  }

  removeEmitter(emitterId: number): void {
    const e = this.byId.get(emitterId);
    if (!e) return;
    while (e.targets.length) this.detach(e, e.targets[e.targets.length - 1]);
    this.byId.delete(emitterId);
    this.emitters.splice(this.emitters.indexOf(e), 1);
  }

  getState(): { nextEmitterId: number; forceMultiplier: number; speedMultiplier: number; emitters: Emitter[]; locks: TargetLock[] } {
    return {
      nextEmitterId: this.nextEmitterId,
      forceMultiplier: this.forceMultiplier,
      speedMultiplier: this.speedMultiplier,
      emitters: this.emitters.map((e) => ({ ...e, targets: [...e.targets] })),
      locks: [...this.locks.values()].map((l) => ({ ...l, strain: Number.isFinite(l.strain) ? l.strain : 0, emitterIds: [...l.emitterIds] })),
    };
  }

  setState(s: ReturnType<TractorSystem['getState']>): void {
    this.nextEmitterId = s.nextEmitterId;
    this.forceMultiplier = s.forceMultiplier;
    this.speedMultiplier = s.speedMultiplier;
    this.emitters.length = 0;
    this.byId.clear();
    for (const e of s.emitters) {
      const copy: Emitter = { ...e, targets: [...e.targets] };
      this.emitters.push(copy);
      this.byId.set(copy.id, copy);
    }
    this.locks.clear();
    for (const l of s.locks) this.locks.set(l.targetId, { ...l, held: l.held ?? 0, emitterIds: [...l.emitterIds] });
  }

  getEmitter(emitterId: number): Emitter | undefined {
    return this.byId.get(emitterId);
  }

  /** Player throttle: set pull speed (clamped to the emitter's max). */
  setPullSpeed(emitterId: number, speed: number): void {
    const e = this.byId.get(emitterId);
    if (e) e.pullSpeed = Math.max(0, Math.min(speed, e.maxPullSpeed));
  }

  /** Lock a target. Fails if out of range, at capacity, already locked by this emitter or not debris. */
  lock(emitterId: number, targetId: number): boolean {
    const e = this.byId.get(emitterId);
    if (!e || e.targets.length >= e.capacity || e.targets.includes(targetId)) return false;
    if (!this.field.get(targetId)) return false;
    const slot = this.physics.slotOf(targetId);
    const s = this.physics.state;
    const dx = s[slot * STATE_STRIDE] - e.x;
    const dz = s[slot * STATE_STRIDE + 1] - e.z;
    if (dx * dx + dz * dz > e.range * e.range) return false;
    e.targets.push(targetId);
    let lock = this.locks.get(targetId);
    if (!lock) {
      lock = { targetId, emitterIds: [], overload: 0, strain: 0, held: 0 };
      this.locks.set(targetId, lock);
    }
    lock.emitterIds.push(emitterId);
    return true;
  }

  /** Voluntary release (no event). */
  release(emitterId: number, targetId: number): void {
    const e = this.byId.get(emitterId);
    if (e) this.detach(e, targetId);
  }

  releaseAll(emitterId: number): void {
    const e = this.byId.get(emitterId);
    if (!e) return;
    while (e.targets.length) this.detach(e, e.targets[e.targets.length - 1]);
  }

  /** Call when a target entity is removed. Emits beamBroken('destroyed') if `reason` given. */
  onTargetRemoved(targetId: number, tick: number, reason?: BeamBreakReason): void {
    const lock = this.locks.get(targetId);
    if (!lock) return;
    for (const eid of lock.emitterIds.slice()) {
      const e = this.byId.get(eid);
      if (e) this.detach(e, targetId);
      if (reason) this.events.push({ type: 'beamBroken', tick, emitterId: eid, entityId: targetId, reason });
    }
    this.locks.delete(targetId);
  }

  /** Lead emitter of a target, if beamed. */
  leadEmitter(targetId: number): Emitter | undefined {
    const lock = this.locks.get(targetId);
    return lock ? this.byId.get(lock.emitterIds[0]) : undefined;
  }

  /** Apply beam impulses for this tick (call before physics.step). */
  update(dt: number, tick: number): void {
    const t = this.tuning;
    const s = this.physics.state;
    const breakR = 1 + t.beamRangeSlack;

    for (const lock of this.locks.values()) {
      const id = lock.targetId;
      const slot = this.physics.slotOf(id);
      if (slot < 0) {
        this.onTargetRemoved(id, tick);
        continue;
      }
      const o = slot * STATE_STRIDE;
      const x = s[o], z = s[o + 1], vx = s[o + 3], vz = s[o + 4], w = s[o + 5];

      // Range check per beam.
      for (let i = lock.emitterIds.length - 1; i >= 0; i--) {
        const e = this.byId.get(lock.emitterIds[i])!;
        const dx = x - e.x, dz = z - e.z;
        const r = e.range * breakR;
        if (dx * dx + dz * dz > r * r) this.breakBeam(e, lock, i, tick, 'range');
      }
      if (lock.emitterIds.length === 0) {
        this.locks.delete(id);
        continue;
      }

      // Pool force; gentlest pull speed wins (so a careful manual beam isn't overridden).
      let avail = 0;
      let pullSpeed = Infinity;
      for (const eid of lock.emitterIds) {
        const e = this.byId.get(eid)!;
        avail += e.maxForce;
        if (e.pullSpeed < pullSpeed) pullSpeed = e.pullSpeed;
      }
      avail *= this.forceMultiplier;
      pullSpeed *= this.speedMultiplier;

      // Pull ramp: the longer a target is held, the harder and faster the beam pulls. A fresh
      // grab first bleeds off the target's drift, then builds speed toward the hopper.
      lock.held += dt;
      const ramp = t.beamRampTime > 0 ? Math.min(1, lock.held / t.beamRampTime) : 1;
      pullSpeed *= t.beamRampStartSpeed + (1 - t.beamRampStartSpeed) * ramp;
      const pullForce = avail * (t.beamRampStartForce + (1 - t.beamRampStartForce) * ramp);
      const lead = this.byId.get(lock.emitterIds[0])!;
      const mass = this.physics.mass(id);

      // Velocity servo == spring-damper toward the hopper, force-limited.
      const hx = lead.hopperX - x, hz = lead.hopperZ - z;
      const dist = hypot(hx, hz);
      // With a standoff, the target stops on a ring (standoff + its own radius) around the hopper point.
      const stop = lead.hopperStandoff > 0 ? lead.hopperStandoff + this.targetRadius(id) : 0;
      const desired = Math.min(pullSpeed, t.beamApproachGain * Math.max(0, dist - stop));
      const inv = dist > 1e-6 ? desired / dist : 0;
      const k = mass / t.beamResponseTime;
      let fx = k * (hx * inv - vx);
      let fz = k * (hz * inv - vz);
      const fmag = hypot(fx, fz);
      lock.strain = avail > 0 ? fmag / avail : Infinity;
      if (fmag > pullForce) {
        const sc = pullForce / fmag;
        fx *= sc;
        fz *= sc;
      }

      // Hold check: can the pooled beams accelerate this mass meaningfully?
      if (mass * t.beamHoldAccel > avail) lock.overload += dt;
      else lock.overload = Math.max(0, lock.overload - dt * t.beamOverloadRecovery);
      if (lock.overload > t.beamBreakTime) {
        for (let i = lock.emitterIds.length - 1; i >= 0; i--) {
          this.breakBeam(this.byId.get(lock.emitterIds[i])!, lock, i, tick, 'overload');
        }
        this.locks.delete(id);
        continue;
      }

      this.physics.applyImpulse(id, fx * dt, fz * dt);
      // Calm the spin a little so caught debris settles (visual + gameplay readability).
      if (w !== 0) {
        this.physics.setAngularVelocity(id, w * Math.max(0, 1 - t.beamSpinDamping * dt));
      }
    }

    if (tick % t.autoRetargetTicks === 0) this.autoSelect();
  }

  private targetRadius(id: number): number {
    const d = this.field.get(id);
    return d ? shapeRadius(d.def.shape) : 0;
  }

  private autoSelect(): void {
    const s = this.physics.state;
    const list = this.field.list;
    for (const e of this.emitters) {
      if (e.mode !== 'auto') continue;
      while (e.targets.length < e.capacity) {
        let best = -1;
        let bestScore = -Infinity;
        for (let i = 0; i < list.length; i++) {
          const d = list[i];
          // Glinting pieces are the player's; a piece being tugged is on its way to the Core.
          if (d.prize || d.tug || e.targets.includes(d.id)) continue;
          // One automatic array per piece: never pile onto a piece another collector already pulls.
          if (this.locks.get(d.id)?.emitterIds.some((id) => this.byId.get(id)?.mode === 'auto')) continue;
          const slot = this.physics.slotOf(d.id);
          const dx = s[slot * STATE_STRIDE] - e.x;
          const dz = s[slot * STATE_STRIDE + 1] - e.z;
          const d2 = dx * dx + dz * dz;
          if (d2 > e.range * e.range) continue;
          const beams = this.locks.get(d.id)?.emitterIds.length ?? 0;
          const score = this.scoreFn(e, d, Math.sqrt(d2), beams, this.tuning);
          if (score > bestScore) {
            bestScore = score;
            best = d.id;
          }
        }
        if (best < 0 || !this.lock(e.id, best)) break;
      }
    }
  }

  private breakBeam(e: Emitter, lock: TargetLock, index: number, tick: number, reason: BeamBreakReason): void {
    lock.emitterIds.splice(index, 1);
    const ti = e.targets.indexOf(lock.targetId);
    if (ti >= 0) e.targets.splice(ti, 1);
    this.events.push({ type: 'beamBroken', tick, emitterId: e.id, entityId: lock.targetId, reason });
  }

  private detach(e: Emitter, targetId: number): void {
    const ti = e.targets.indexOf(targetId);
    if (ti >= 0) e.targets.splice(ti, 1);
    const lock = this.locks.get(targetId);
    if (!lock) return;
    const li = lock.emitterIds.indexOf(e.id);
    if (li >= 0) lock.emitterIds.splice(li, 1);
    if (lock.emitterIds.length === 0) this.locks.delete(targetId);
  }
}
