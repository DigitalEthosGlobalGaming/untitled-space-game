/**
 * Fire (T142, T143). A burning building heats up, loses condition, uses its room's O2 and now and
 * then sets a neighbour in the same room alight. It goes out when drones douse it, when the room
 * runs out of O2, or when the building is burnt out. A burnt-out building stops working until
 * drones have fully repaired it; nothing is ever destroyed, and its contents are safe. The Core
 * doesn't burn. Walls stop fire, so a doorway is a fire break.
 *
 * Buildings that are burning or burnt out are `isDown`: the power grid stops serving them.
 */
import type { BuildingDef } from '../../content/types';
import { Building } from '../ecs/components';
import { SystemOrder, type SimContext } from '../ecs/system';
import { exists, hasComponent, queryEntities, store } from '../ecs/world';
import type { Footprint } from '../construction/construction';
import type { TileGrid } from '../grid/tileGrid';
import type { Station } from '../station/station';
import type { Sim } from '../world';

export type FireCause = 'overload' | 'lowO2' | 'spread';
export type FireEnd = 'doused' | 'air' | 'burnt';

declare module '../../core/events' {
  interface SimEventMap {
    /** A building caught fire (x, z = its centre). */
    'fire.started': { eid: number; x: number; z: number; cause: FireCause };
    /** It went out: put out by drones, no air left, or nothing left to burn (the building stops working). */
    'fire.out': { eid: number; x: number; z: number; how: FireEnd };
    /** A damaged building is whole again; `revived`: it had been burnt out and works again. */
    'fire.repaired': { eid: number; x: number; z: number; revived: boolean };
  }
}

export interface FireTuning {
  /** Heat (0..1) of a fresh fire. Damage, spread and O2 use all scale with heat. */
  startHeat: number;
  /** Heat gained per second. */
  heatRate: number;
  /** Seconds at full heat to burn a building out. */
  burnSeconds: number;
  /** At full heat, a fire with anything in reach spreads about this often (seconds). */
  spreadSeconds: number;
  /** Empty tiles a fire can jump. */
  spreadGap: number;
  /** Room O2 used per second at full heat. */
  o2Use: number;
  /** Below this O2 (partial pressure) a fire goes out. */
  minO2: number;
  /** A doused building can't catch fire again for this long (seconds). */
  wetSeconds: number;
  /** Drones that work on one fire at once. */
  dronesPerFire: number;
  /** Building repair speed as a fraction of the drones' hull `repairRate`. */
  repairFactor: number;
}

/** A building that has burned. Whole, dry buildings have no record. */
interface FireRecord {
  /** 0..MAX_CONDITION. */
  condition: number;
  /** 0 = not burning. */
  heat: number;
  /** Burnt out: doesn't work until fully repaired. */
  dead: boolean;
  /** Can't catch fire before this tick. */
  wetUntil: number;
}

export interface FireState {
  buildings: [number, FireRecord][];
}

export const MAX_CONDITION = 100;
/** Atmosphere emitter ids of fires, clear of building ids and the breach system's. */
const emitterId = (eid: number): number => -3_000_000 - eid;

export interface FireOptions {
  sim: Sim;
  station: () => Station;
  coreEid: () => number;
  tuning: FireTuning;
}

export class FireSystem {
  readonly tuning: FireTuning;
  private readonly sim: Sim;
  private readonly station: () => Station;
  private readonly coreEid: () => number;
  private readonly records = new Map<number, FireRecord>();
  private emitters = new Set<number>();

  constructor(o: FireOptions) {
    this.sim = o.sim;
    this.station = o.station;
    this.coreEid = o.coreEid;
    this.tuning = o.tuning;
  }

  register(): void {
    this.sim.systems.add({ id: 'fire', order: SystemOrder.production + 5, update: (ctx) => this.update(ctx) });
    this.sim.registerSection<FireState>({ id: 'fire', save: () => this.getState(), load: (d) => this.setState(d) });
  }

  // ------------------------------------------------------------------ queries

  isBurning(eid: number): boolean {
    return (this.records.get(eid)?.heat ?? 0) > 0;
  }

  /** Burning or burnt out: it doesn't work. */
  isDown(eid: number): boolean {
    const r = this.records.get(eid);
    return !!r && (r.heat > 0 || r.dead);
  }

  isDead(eid: number): boolean {
    return this.records.get(eid)?.dead ?? false;
  }

  /** 0..1, 1 = undamaged. */
  condition(eid: number): number {
    return (this.records.get(eid)?.condition ?? MAX_CONDITION) / MAX_CONDITION;
  }

  /** 0..1, 0 = not burning. */
  heat(eid: number): number {
    return this.records.get(eid)?.heat ?? 0;
  }

  /** Burning buildings, sorted. */
  burning(): number[] {
    return this.ids((r) => r.heat > 0);
  }

  /** Damaged buildings that aren't burning, sorted: drones repair these. */
  damaged(): number[] {
    return this.ids((r) => r.heat <= 0 && r.condition < MAX_CONDITION);
  }

  /** O2 partial pressure of the room a building stands in (0 outside). */
  o2At(eid: number): number {
    const room = this.roomOf(eid);
    return room < 0 ? 0 : this.station().atmosphere.getO2Pressure(room);
  }

  // ------------------------------------------------------------------ actions

  /** Set a building alight. False if it can't burn (the Core, already burning, burnt out or wet). */
  ignite(eid: number, cause: FireCause): boolean {
    if (!this.canCatch(eid)) return false;
    const r = this.records.get(eid);
    if (r) r.heat = this.tuning.startHeat;
    else this.records.set(eid, { condition: MAX_CONDITION, heat: this.tuning.startHeat, dead: false, wetUntil: 0 });
    const [x, z] = this.centre(eid);
    this.sim.events.emit('fire.started', { eid, x, z, cause });
    return true;
  }

  /** Take `heat` out of a fire. Returns true once it is out. */
  douse(eid: number, heat: number): boolean {
    const r = this.records.get(eid);
    if (!r || r.heat <= 0) return true;
    r.heat -= heat;
    if (r.heat > 0) return false;
    this.end(eid, r, 'doused');
    r.wetUntil = this.sim.tick + Math.round(this.tuning.wetSeconds / this.sim.context().dt);
    return true;
  }

  /** Repair by `amount` hull points. Returns true once there is nothing left to do. */
  repair(eid: number, amount: number): boolean {
    const r = this.records.get(eid);
    if (!r || r.heat > 0 || r.condition >= MAX_CONDITION) return true;
    r.condition = Math.min(MAX_CONDITION, r.condition + amount * this.tuning.repairFactor);
    if (r.condition < MAX_CONDITION) return false;
    const revived = r.dead;
    r.dead = false;
    const [x, z] = this.centre(eid);
    this.sim.events.emit('fire.repaired', { eid, x, z, revived });
    return true;
  }

  onEntityRemoved(eid: number): void {
    this.records.delete(eid);
  }

  // ------------------------------------------------------------------ per tick

  update(ctx: SimContext): void {
    const t = this.tuning;
    const grid = this.station().grid;
    const seen = new Set<number>();
    for (const eid of this.ids(() => true)) {
      const r = this.records.get(eid)!;
      if (!grid.getBuilding(eid)) {
        this.records.delete(eid);
        continue;
      }
      if (r.heat <= 0) {
        if (r.condition >= MAX_CONDITION && r.wetUntil <= ctx.tick) this.records.delete(eid);
        continue;
      }
      if (this.o2At(eid) < t.minO2) {
        this.end(eid, r, 'air');
        continue;
      }
      r.heat = Math.min(1, r.heat + t.heatRate * ctx.dt);
      r.condition -= ((MAX_CONDITION * r.heat) / t.burnSeconds) * ctx.dt;
      if (r.condition <= 0) {
        r.condition = 0;
        r.dead = true;
        this.end(eid, r, 'burnt');
        continue;
      }
      const id = emitterId(eid);
      this.station().atmosphere.setEmitter(id, this.tile(eid), -t.o2Use * r.heat);
      seen.add(id);
      if (ctx.rng.chance(Math.min(1, (r.heat * ctx.dt) / t.spreadSeconds))) {
        const near = this.neighbours(eid);
        if (near.length > 0) this.ignite(near[ctx.rng.int(0, near.length - 1)]!, 'spread');
      }
    }
    for (const id of this.emitters) if (!seen.has(id)) this.station().atmosphere.removeEmitter(id);
    this.emitters = seen;
  }

  /** Buildings this fire could jump to now: close by, in the same room, able to catch. Sorted. */
  neighbours(eid: number): number[] {
    const grid = this.station().grid;
    const fp = grid.getBuilding(eid);
    const room = this.roomOf(eid);
    if (!fp || room < 0) return [];
    const out: number[] = [];
    for (const other of queryEntities(this.sim.world, [Building])) {
      if (other === eid || !this.canCatch(other)) continue;
      const o = grid.getBuilding(other)!;
      if (gap(fp, o) <= this.tuning.spreadGap && this.roomOf(other) === room) out.push(other);
    }
    return out;
  }

  // ------------------------------------------------------------------ save

  getState(): FireState {
    return { buildings: this.ids(() => true).map((eid): [number, FireRecord] => [eid, { ...this.records.get(eid)! }]) };
  }

  setState(s: FireState): void {
    this.records.clear();
    for (const [eid, r] of s?.buildings ?? []) this.records.set(eid, { ...r });
  }

  // ------------------------------------------------------------------ helpers

  private end(eid: number, r: FireRecord, how: FireEnd): void {
    r.heat = 0;
    const [x, z] = this.centre(eid);
    this.sim.events.emit('fire.out', { eid, x, z, how });
  }

  private canCatch(eid: number): boolean {
    const w = this.sim.world;
    if (eid === this.coreEid() || !exists(w, eid) || !hasComponent(w, eid, Building) || !this.station().grid.getBuilding(eid)) return false;
    const def: BuildingDef = this.sim.registry.buildings.at(store(w, Building).def[eid]!);
    if (def.behaviours.includes('core')) return false;
    const r = this.records.get(eid);
    return !r || (r.heat <= 0 && !r.dead && r.wetUntil <= this.sim.tick);
  }

  private ids(want: (r: FireRecord) => boolean): number[] {
    const out: number[] = [];
    for (const [eid, r] of this.records) if (want(r)) out.push(eid);
    return out.sort((a, b) => a - b);
  }

  private tile(eid: number): number {
    const g: TileGrid = this.station().grid;
    const fp = g.getBuilding(eid);
    return fp ? g.index(fp.x, fp.y) : -1;
  }

  /** Id of the sealed room a building stands in, or -1. */
  private roomOf(eid: number): number {
    const tile = this.tile(eid);
    const room = tile < 0 ? undefined : this.station().rooms.roomAt(tile);
    return room && !room.exposed ? room.id : -1;
  }

  private centre(eid: number): [number, number] {
    const st = this.station();
    const fp = st.grid.getBuilding(eid);
    return fp ? [st.originX + fp.x + fp.w / 2, st.originZ + fp.y + fp.h / 2] : [0, 0];
  }
}

/** Empty tiles between two footprints (diagonals count as one step). */
function gap(a: Footprint, b: Footprint): number {
  const dx = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w));
  const dy = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h));
  return Math.max(dx, dy, 0);
}
