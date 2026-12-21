// Hopper capture: debris inside a hopper's radius that has slowed below the capture speed is
// consumed and its loot table rolled. Catch quality comes from the impact (entry) speed.
import { STATE_STRIDE, type PhysicsWorld } from '../physics/physicsWorld.ts';
import type { DebrisField } from './debrisField.ts';
import { rollLoot } from './loot.ts';
import type { TractorSystem } from './tractorBeam.ts';
import type { SalvageTuning } from './tuning.ts';
import { shapeRadius, type CatchQuality, type LootTable, type Rng, type SalvageEvent } from './types.ts';

export interface Hopper {
  readonly id: number;
  x: number;
  z: number;
  radius: number;
  /** Per-hopper yield multiplier (upgrades). */
  yieldMultiplier: number;
  /** Add each target's bounding radius to `radius` (ring hoppers around a hull). */
  addTargetRadius: boolean;
  /** A disabled hopper catches nothing (e.g. an unpowered collector's catch zone). */
  disabled: boolean;
  /**
   * Collector zones: a piece a beam is pulling to this hopper is caught the moment it touches the
   * zone (its edge overlaps the radius), at any speed. Entry speed still sets quality. Pieces
   * nobody is beaming here use the normal rule (inside and slowed down).
   */
  instant: boolean;
}

export interface HopperConfig {
  x: number;
  z: number;
  radius: number;
  yieldMultiplier?: number;
  addTargetRadius?: boolean;
  instant?: boolean;
}

export function catchQuality(impactSpeed: number, t: SalvageTuning): CatchQuality {
  return impactSpeed <= t.cleanCatchSpeed ? 'clean' : 'rough';
}

export class HopperSystem {
  readonly hoppers: Hopper[] = [];
  private nextId = 1;
  private readonly physics: PhysicsWorld;
  private readonly field: DebrisField;
  private readonly tractor: TractorSystem;
  private readonly lootTables: ReadonlyMap<string, LootTable>;
  private readonly rng: Rng;
  private readonly tuning: SalvageTuning;
  private readonly events: SalvageEvent[];

  constructor(
    physics: PhysicsWorld,
    field: DebrisField,
    tractor: TractorSystem,
    lootTables: ReadonlyMap<string, LootTable>,
    rng: Rng,
    tuning: SalvageTuning,
    events: SalvageEvent[],
  ) {
    this.physics = physics;
    this.field = field;
    this.tractor = tractor;
    this.lootTables = lootTables;
    this.rng = rng;
    this.tuning = tuning;
    this.events = events;
  }

  addHopper(cfg: HopperConfig): number {
    const h: Hopper = {
      id: this.nextId++,
      x: cfg.x,
      z: cfg.z,
      radius: cfg.radius,
      yieldMultiplier: cfg.yieldMultiplier ?? 1,
      addTargetRadius: cfg.addTargetRadius ?? false,
      disabled: false,
      instant: cfg.instant ?? false,
    };
    this.hoppers.push(h);
    return h.id;
  }

  getState(): { nextId: number; hoppers: Hopper[] } {
    return { nextId: this.nextId, hoppers: this.hoppers.map((h) => ({ ...h })) };
  }

  setState(s: { nextId: number; hoppers: Hopper[] }): void {
    this.nextId = s.nextId;
    this.hoppers.length = 0;
    for (const h of s.hoppers) this.hoppers.push({ ...h, disabled: h.disabled ?? false, instant: h.instant ?? false });
  }

  getHopper(id: number): Hopper | undefined {
    return this.hoppers.find((h) => h.id === id);
  }

  removeHopper(id: number): void {
    const i = this.hoppers.findIndex((h) => h.id === id);
    if (i >= 0) this.hoppers.splice(i, 1);
  }

  /** Whether a beam is pulling this piece to this hopper's point (a collector's own, or the Core redirected). */
  private beamedTo(id: number, h: Hopper): boolean {
    const lock = this.tractor.locks.get(id);
    const lead = lock ? this.tractor.getEmitter(lock.emitterIds[0]!) : undefined;
    return !!lead && lead.hopperX === h.x && lead.hopperZ === h.z;
  }

  /** Run after physics.step. */
  update(tick: number): void {
    if (this.hoppers.length === 0) return;
    const t = this.tuning;
    const s = this.physics.state;
    const list = this.field.list;
    const cap2 = t.hopperCaptureSpeed * t.hopperCaptureSpeed;
    // Iterate backwards: captures swap-remove from the list.
    for (let i = list.length - 1; i >= 0; i--) {
      const d = list[i];
      const o = this.physics.slotOf(d.id) * STATE_STRIDE;
      const x = s[o], z = s[o + 1], vx = s[o + 3], vz = s[o + 4];
      // The zone a beam is pulling this piece to wins: it catches on contact, at any speed. Only
      // otherwise does the first zone the piece is inside apply (the Core's ring is large and
      // overlaps nearby collectors' zones, so it must not shadow them).
      // A piece being pulled to a collector belongs to that collector: no other zone takes it.
      let inside: Hopper | null = null;
      let beamed = false;
      let claimed = false;
      for (const h of this.hoppers) {
        if (h.disabled || !h.instant || !this.beamedTo(d.id, h)) continue;
        claimed = true;
        const dx = x - h.x, dz = z - h.z;
        const r = h.radius + shapeRadius(d.def.shape);
        if (dx * dx + dz * dz <= r * r) {
          inside = h;
          beamed = true;
        }
        break;
      }
      if (!inside && !claimed) {
        for (const h of this.hoppers) {
          // A glinting piece is only ever caught at the Core.
          if (h.disabled || (h.instant && d.prize)) continue;
          const dx = x - h.x, dz = z - h.z;
          const r = h.addTargetRadius ? h.radius + shapeRadius(d.def.shape) : h.radius;
          if (dx * dx + dz * dz <= r * r) {
            inside = h;
            break;
          }
        }
      }
      if (!inside) {
        d.hopperEntrySpeed = NaN;
        continue;
      }
      const v2 = vx * vx + vz * vz;
      const speed = Math.sqrt(v2);
      if (!(d.hopperEntrySpeed >= speed)) d.hopperEntrySpeed = speed; // NaN-safe max
      if (v2 > cap2 && !beamed) continue;

      const impactSpeed = d.hopperEntrySpeed;
      // A yanked-in piece is always a rough catch: the clean bonus is for a careful beam.
      const quality = d.tug ? 'rough' : catchQuality(impactSpeed, t);
      const mult = (quality === 'clean' ? t.cleanCatchBonus : t.roughCatchMultiplier) * inside.yieldMultiplier;
      const table = this.lootTables.get(d.def.lootTable);
      const loot = table ? rollLoot(table, this.rng, mult) : [];
      this.tractor.onTargetRemoved(d.id, tick);
      this.field.remove(d.id);
      this.events.push({
        type: 'captured',
        tick,
        entityId: d.id,
        defId: d.def.id,
        hopperId: inside.id,
        x,
        z,
        quality,
        impactSpeed,
        loot,
        ...(d.prize ? { prize: d.prize } : {}),
      });
    }
  }
}
