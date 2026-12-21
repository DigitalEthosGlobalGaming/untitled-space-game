// Hand tug (T115): a short, strong yank toward a catch ring, without a beam lock. A tugged piece
// coasts and slows by itself, then rejoins the stream; if the yank carries it to the ring it is
// braked and settles there, so it is caught instead of slamming into the hull. The remaining time
// lives on the piece (`DebrisInstance.tug`), so it is saved with the field.
import { hypot } from '../../core/dmath.ts';
import { STATE_STRIDE, type PhysicsWorld } from '../physics/physicsWorld.ts';
import type { DebrisField } from './debrisField.ts';
import type { SalvageTuning } from './tuning.ts';
import { shapeRadius, type DebrisInstance } from './types.ts';

/** Catch ring tugs pull to: pieces stop at `standoff` + their own radius from (x, z). */
export interface TugTarget {
  x: number;
  z: number;
  standoff: number;
}

export class TugSystem {
  /** Set by the owner before use (derived from the Core, so not saved). */
  target: TugTarget | undefined;

  private readonly physics: PhysicsWorld;
  private readonly field: DebrisField;
  private readonly tuning: SalvageTuning;

  constructor(physics: PhysicsWorld, field: DebrisField, tuning: SalvageTuning) {
    this.physics = physics;
    this.field = field;
    this.tuning = tuning;
  }

  /** Yank a piece: add speed toward the ring (less the heavier it is), up to `tugMaxSpeed`. */
  start(d: DebrisInstance): boolean {
    const g = this.approach(d);
    if (!g) return false;
    const t = this.tuning;
    const m = this.physics.mass(d.id);
    const dv = Math.min(t.tugImpulse / m, t.tugMaxSpeed - g.speed);
    if (dv > 0) this.physics.applyImpulse(d.id, g.ux * dv * m, g.uz * dv * m);
    d.tug = Math.max(1, Math.round(t.tugDuration / this.physics.dt));
    return true;
  }

  /** Coast, slow down and brake every tugged piece (call before physics.step). */
  update(dt: number, held: (id: number) => boolean): void {
    const t = this.tuning;
    const s = this.physics.state;
    for (const d of this.field.list) {
      if (!d.tug) continue;
      // A beam took over, or there is nowhere to pull to.
      const g = held(d.id) ? undefined : this.approach(d);
      if (!g) {
        d.tug = undefined;
        continue;
      }
      // Wrecks only get the nudge: a tug can neither brake nor land them.
      const landing = !d.def.wreck && g.left <= t.tugCatchBand;
      d.tug--;
      if (d.tug <= 0 && !landing) {
        d.tug = undefined;
        continue;
      }
      d.tug = Math.max(1, d.tug);
      const o = this.physics.slotOf(d.id) * STATE_STRIDE;
      let vx = s[o + 3];
      let vz = s[o + 4];
      const cap = t.tugBrakeGain * Math.max(0, g.left);
      if (landing) {
        const k = Math.min(1, dt / t.tugBrakeTime);
        vx += (g.ux * cap - vx) * k;
        vz += (g.uz * cap - vz) * k;
      } else {
        const k = Math.min(1, dt / t.tugDecayTime);
        vx += (d.driftVx - vx) * k;
        vz += (d.driftVz - vz) * k;
      }
      const over = vx * g.ux + vz * g.uz - cap;
      if (over > 0 && !d.def.wreck) {
        vx -= g.ux * over;
        vz -= g.uz * over;
      }
      const m = this.physics.mass(d.id);
      this.physics.applyImpulse(d.id, m * (vx - s[o + 3]), m * (vz - s[o + 4]));
    }
  }

  /** Unit direction to the ring centre, speed along it, and distance left to the piece's stop point. */
  approach(d: DebrisInstance): { ux: number; uz: number; speed: number; left: number } | undefined {
    const c = this.target;
    const slot = this.physics.slotOf(d.id);
    if (!c || slot < 0) return undefined;
    const s = this.physics.state;
    const o = slot * STATE_STRIDE;
    const dx = c.x - s[o];
    const dz = c.z - s[o + 1];
    const dist = hypot(dx, dz);
    if (dist < 1e-6) return undefined;
    const ux = dx / dist;
    const uz = dz / dist;
    return { ux, uz, speed: s[o + 3] * ux + s[o + 4] * uz, left: dist - c.standoff - shapeRadius(d.def.shape) };
  }
}
