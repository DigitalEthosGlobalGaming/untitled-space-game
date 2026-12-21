/**
 * Breaches and doors (T102/T103), run each tick just before the atmosphere step:
 *
 * - **Doors** open while a drone stands in them (gas flows through). Airlocks never open: drones
 *   wait inside while they cycle (DroneSystem), so their rooms stay sealed. A door between a
 *   sealed room and space acts as an airlock the same way (T113, `autoAirlock.ts`).
 * - **Breaches**: a room that is exposed to space (a wall destroyed, a door open to vacuum) while
 *   it still holds gas is breached ('atmo.breach'). When its holes close again it is sealed
 *   ('atmo.sealed'). Room ids change when rooms re-flood; a breach follows its room by a sample tile.
 * - **Lost footing**: a drone still on a tile that became vacuum (its platform deconstructed or
 *   destroyed, T111, with no platform near enough to hop to) is blown out as a lost drone.
 * - **Push & eject**: in a venting room, drones and item piles on indoor tiles slide toward the hole
 *   (the atmosphere's vent vector × `pushSpeed`). Within `ejectDistance` of a hole they are blown out
 *   as debris: a drone becomes a 'lost drone' piece, a pile an 'ejected cargo' piece carrying its
 *   items. Indoor = the tile was last seen in a sealed room holding gas, so platforms that were
 *   always open to space (where drones walk outside) never push, even while a door vents into them.
 *   Drones standing in a doorway or airlock hold on and are not pushed.
 * - **Recovery**: catching a lost drone (any catch zone) rebuilds it beside the Core with the charge
 *   and cargo it had; catching cargo puts its items in the Core output (capped, the rest dropped by
 *   the Core). Ejecta lost another way (wrecked, drifted off) fire 'ejecta.lost'.
 * - **O₂ producers**: buildings with `o2Supply` (the Core) refill their room up to standard
 *   pressure while powered (or drawing nothing), never into a room open to space.
 *
 * Sim-only: the salvage field is reached through the small `EjectaSink` adapter the Game provides.
 */
import { hypot } from '../../core/dmath';
import type { ItemQty } from '../../content/types';
import type { Construction } from '../construction/construction';
import type { DroneSystem } from '../drones/droneSystem';
import { Battery, Building, Position } from '../ecs/components';
import { SystemOrder, type SimContext } from '../ecs/system';
import { hasComponent, queryEntities, store } from '../ecs/world';
import type { Room } from '../grid/rooms';
import { TileKind } from '../grid/tileGrid';
import { addCapped, getBox, itemIds } from '../inventory/inventory';
import { Pile } from '../logistics/piles';
import type { PowerGrid } from '../power/powerGrid';
import type { Station } from '../station/station';
import type { Sim } from '../world';
import type { VentVector } from './atmosphere';
import { doorActsAsAirlock } from './autoAirlock';

declare module '../../core/events' {
  interface SimEventMap {
    /** A room holding gas is open to space. tile/x/z = its first hole; pressure = room pressure now. */
    'atmo.breach': { room: number; tile: number; x: number; z: number; pressure: number };
    /** A breached room is closed again (room = its id now, -1 if its tiles are no longer a room). */
    'atmo.sealed': { room: number; tile: number; x: number; z: number };
    /** A drone was blown out of a breach. `eid` = the drone (gone now), `debris` = its lost-drone piece. */
    'drone.ejected': { eid: number; debris: number; x: number; z: number };
    /** An item pile was blown out of a breach as a cargo piece. */
    'pile.ejected': { eid: number; debris: number; x: number; z: number; items: ItemQty[] };
    /** A caught lost drone was rebuilt beside the Core (`eid` = the new drone). */
    'drone.recovered': { eid: number; debris: number; x: number; z: number };
    /** Caught ejected cargo: `items` went to the Core output, `dropped` overflowed beside it. */
    'cargo.recovered': { debris: number; items: ItemQty[]; dropped: ItemQty[] };
    /** An ejected drone / cargo piece was destroyed or drifted away uncaught. */
    'ejecta.lost': { debris: number; kind: EjectaKind };
  }
}

export interface BreachTuning {
  breachMinPressure: number;
  pushSpeed: number;
  minPushStrength: number;
  ejectDistance: number;
  ejectSpeed: number;
  lostDroneDebris: string;
  cargoDebris: string;
  doorsOpenForDrones: boolean;
}

export type EjectaKind = 'drone' | 'cargo';

/** What an ejected piece carries home when caught. */
export type EjectaRecord =
  | { kind: 'drone'; charge: number; carry: { item: string; qty: number } | null }
  | { kind: 'cargo'; items: ItemQty[] };

/** The salvage field, as far as breaches need it (provided by the Game). */
export interface EjectaSink {
  /** Spawn a free debris piece of `defId` at world (x, z) moving at (vx, vz); returns its entity id. */
  spawn(defId: string, x: number, z: number, vx: number, vz: number): number;
  /** Is `eid` still a live debris piece of `defId`? */
  has(eid: number, defId: string): boolean;
}

export interface BreachInfo {
  room: number;
  /** First hole tile (vacuum, or the room's own tile at the map edge). */
  tile: number;
  x: number;
  z: number;
  pressure: number;
}

export interface BreachState {
  /** Tracked breaches by a sample tile of the room (room ids are not stable across loads). */
  breached: { sample: number; hole: number }[];
  /** Door tiles held open by drones. */
  doors: number[];
  /** Ejected pieces in flight: [debris eid, record, tick it went missing or -1]. */
  ejecta: [number, EjectaRecord, number][];
  /** Indoor tiles (last seen in a sealed room with gas). Absent in older saves. */
  indoor?: number[];
}

export interface BreachOptions {
  sim: Sim;
  station: () => Station;
  drones: DroneSystem;
  construction: Construction;
  power: PowerGrid;
  coreEid: () => number;
  sink: EjectaSink;
  tuning: BreachTuning;
}

interface Tracked {
  sample: number;
  hole: number;
}

export class BreachSystem {
  readonly tuning: BreachTuning;
  private readonly sim: Sim;
  private readonly station: () => Station;
  private readonly drones: DroneSystem;
  private readonly construction: Construction;
  private readonly power: PowerGrid;
  private readonly coreEid: () => number;
  private readonly sink: EjectaSink;
  /** Breached room id -> sample tile + hole. */
  private breached = new Map<number, Tracked>();
  /** Restored from a save; resolved to room ids on the next tick. */
  private pending: Tracked[] = [];
  private doors = new Set<number>();
  private ejecta = new Map<number, { rec: EjectaRecord; gone: number }>();
  private producers = new Set<number>();
  /** 1 = indoor tile (see the header); sized to the current grid. */
  private indoor: Uint8Array | null = null;
  private indoorPending: number[] | null = null;
  private readonly vent: VentVector = { x: 0, y: 0, strength: 0 };

  constructor(o: BreachOptions) {
    this.sim = o.sim;
    this.station = o.station;
    this.drones = o.drones;
    this.construction = o.construction;
    this.power = o.power;
    this.coreEid = o.coreEid;
    this.sink = o.sink;
    this.tuning = o.tuning;
  }

  register(): void {
    this.sim.systems.add({ id: 'station.breach', order: SystemOrder.atmosphere - 10, update: (ctx) => this.update(ctx) });
    this.sim.registerSection<BreachState>({ id: 'breach', save: () => this.getState(), load: (d) => this.setState(d) });
  }

  // ------------------------------------------------------------------ queries

  /** Rooms currently breached (sorted by room id). */
  breaches(): BreachInfo[] {
    const st = this.station();
    const out: BreachInfo[] = [];
    for (const [room, t] of [...this.breached].sort((a, b) => a[0] - b[0])) {
      const [x, z] = this.tileCentre(t.hole);
      out.push({ room, tile: t.hole, x, z, pressure: st.atmosphere.getPressure(room) });
    }
    return out;
  }

  /** Is this debris piece a lost drone / ejected cargo (and what it carries)? */
  ejectaOf(debris: number): EjectaRecord | undefined {
    return this.ejecta.get(debris)?.rec;
  }

  /** Every ejected piece still out there, by debris eid (sorted). */
  ejectaList(): { debris: number; rec: EjectaRecord }[] {
    return [...this.ejecta]
      .filter(([, e]) => e.gone < 0)
      .sort((a, b) => a[0] - b[0])
      .map(([debris, e]) => ({ debris, rec: e.rec }));
  }

  /** Seconds a drone still waits in this airlock tile (0 = idle). */
  airlockWait(tile: number): number {
    let left = 0;
    for (const d of this.drones.drones()) {
      const a = this.drones.mind(d)?.airlock;
      if (a && a.tile === tile && this.drones.tileOf(d) === tile) left = Math.max(left, (a.until - this.sim.tick) * this.dt);
    }
    return Math.max(0, left);
  }

  /** Is this tile an airlock, or a door acting as one because it faces space (T113)? */
  actsAsAirlock(tile: number): boolean {
    const st = this.station();
    return st.grid.kinds[tile] === TileKind.Airlock || doorActsAsAirlock(st.grid, st.rooms, tile);
  }

  private get dt(): number {
    return this.sim.context().dt;
  }

  // ------------------------------------------------------------------ per tick

  update(ctx: SimContext): void {
    this.recover(ctx);
    const st = this.station();
    if (this.tuning.doorsOpenForDrones) this.syncDoors();
    st.rooms.update();
    this.resolvePending();
    this.syncIndoor();
    this.trackBreaches(ctx);
    this.push(ctx);
    this.syncProducers();
  }

  /** Doors with a drone on them open; doors this module opened close again once clear. */
  private syncDoors(): void {
    const st = this.station();
    const g = st.grid;
    st.rooms.update();
    const occupied = new Set<number>();
    for (const d of this.drones.drones()) {
      const t = this.drones.tileOf(d);
      if (t < 0 || g.kinds[t] !== TileKind.Door) continue;
      // A closed door facing space acts as an airlock (T113): it stays shut while drones cycle.
      if (!g.isDoorOpen(t) && doorActsAsAirlock(g, st.rooms, t)) continue;
      occupied.add(t);
    }
    for (const t of [...occupied].sort((a, b) => a - b)) {
      if (!g.isDoorOpen(t)) {
        g.setDoorOpen(t, true);
        this.doors.add(t);
      }
    }
    for (const t of [...this.doors].sort((a, b) => a - b)) {
      if (occupied.has(t)) continue;
      if (g.kinds[t] === TileKind.Door) g.setDoorOpen(t, false);
      this.doors.delete(t);
    }
  }

  /** Tiles of sealed rooms with gas are indoor; tiles of exposed rooms keep what they were. */
  private syncIndoor(): void {
    const st = this.station();
    const g = st.grid;
    if (!this.indoor || this.indoor.length !== g.size) {
      this.indoor = new Uint8Array(g.size);
      for (const t of this.indoorPending ?? []) if (t >= 0 && t < g.size) this.indoor[t] = 1;
      this.indoorPending = null;
    }
    const mask = this.indoor;
    const roomId = st.rooms.roomId;
    for (let i = 0; i < g.size; i++) if (mask[i] === 1 && roomId[i] < 0) mask[i] = 0;
    for (const r of st.rooms.allRooms()) {
      if (r.exposed) continue;
      const v = st.atmosphere.getPressure(r.id) >= this.tuning.breachMinPressure ? 1 : 0;
      for (let k = 0; k < r.size; k++) mask[r.tiles[k]!] = v;
    }
  }

  private resolvePending(): void {
    if (this.pending.length === 0) return;
    const rooms = this.station().rooms;
    for (const p of this.pending) {
      const r = rooms.roomAt(p.sample);
      if (r?.exposed && !this.breached.has(r.id)) this.breached.set(r.id, { sample: p.sample, hole: r.holes[0]! });
    }
    this.pending = [];
  }

  private trackBreaches(ctx: SimContext): void {
    const st = this.station();
    const rooms = st.rooms;
    // Follow tracked breaches through re-floods; a room no longer exposed is sealed.
    for (const [id, t] of [...this.breached].sort((a, b) => a[0] - b[0])) {
      const r = rooms.getRoom(id);
      if (r?.exposed) {
        if (!r.holes.includes(t.hole)) t.hole = r.holes[0]!;
        continue;
      }
      this.breached.delete(id);
      const now = rooms.roomAt(t.sample);
      if (now?.exposed) {
        if (!this.breached.has(now.id)) this.breached.set(now.id, { sample: t.sample, hole: now.holes[0]! });
        continue;
      }
      const [x, z] = this.tileCentre(t.sample);
      ctx.events.emit('atmo.sealed', { room: now?.id ?? -1, tile: t.sample, x, z });
    }
    // New breaches: exposed rooms that still hold gas.
    const fresh: Room[] = [];
    for (const r of rooms.exposedRooms()) {
      if (this.breached.has(r.id) || r.size === 0) continue;
      if (st.atmosphere.getPressure(r.id) < this.tuning.breachMinPressure) continue;
      fresh.push(r);
    }
    fresh.sort((a, b) => a.id - b.id);
    for (const r of fresh) {
      const hole = r.holes[0]!;
      this.breached.set(r.id, { sample: r.tiles[0]!, hole });
      const [x, z] = this.tileCentre(hole);
      ctx.events.emit('atmo.breach', { room: r.id, tile: hole, x, z, pressure: st.atmosphere.getPressure(r.id) });
    }
  }

  /** Slide drones and piles in venting rooms toward the hole; blow out what reaches it. */
  private push(ctx: SimContext): void {
    const st = this.station();
    const g = st.grid;
    const w = ctx.world;
    const pos = store(w, Position);
    const t = this.tuning;
    const step = (eid: number, tile: number): { hole: number; dx: number; dz: number } | null => {
      if (tile < 0) return null;
      const k = g.kinds[tile];
      // Holding on in a doorway / airlock.
      if (k === TileKind.Door || k === TileKind.Airlock) return null;
      const room = st.rooms.roomAt(tile);
      if (!room?.exposed || this.indoor?.[tile] !== 1) return null;
      const v = st.atmosphere.getVentVector(tile, this.vent);
      if (v.strength < t.minPushStrength) return null;
      const d = v.strength * t.pushSpeed * ctx.dt;
      this.slide(eid, room.id, v.x * d, v.y * d);
      const [hole, dist] = this.nearestHole(room, pos.x[eid]!, pos.y[eid]!);
      const now = st.worldToTileX(pos.x[eid]!);
      const nowY = st.worldToTileY(pos.y[eid]!);
      const inVacuum = g.inBounds(now, nowY) && g.kinds[g.index(now, nowY)] === TileKind.Vacuum;
      if (hole < 0 || (dist > t.ejectDistance && !inVacuum)) return null;
      return { hole, dx: v.x, dz: v.y };
    };
    const core = this.coreEid();
    for (const d of this.drones.drones()) {
      const tile = this.drones.tileOf(d);
      // The platform went from under it (T111) and DroneSystem found nowhere to hop to: it drifts
      // off, away from the Core, as a lost drone.
      if (tile >= 0 && g.kinds[tile] === TileKind.Vacuum) {
        const ok = core >= 0 && hasComponent(w, core, Position);
        this.ejectDrone(ctx, d, tile, ok ? pos.x[d]! - pos.x[core]! : 0, ok ? pos.y[d]! - pos.y[core]! : 0);
        continue;
      }
      const hit = step(d, tile);
      if (hit) this.ejectDrone(ctx, d, hit.hole, hit.dx, hit.dz);
    }
    const piles = store(w, Pile);
    for (const p of queryEntities(w, [Pile, Position])) {
      const hit = step(p, piles.tile[p]!);
      // Keep the pile's tile in step with where it slid to.
      const tx = st.worldToTileX(pos.x[p]!);
      const ty = st.worldToTileY(pos.y[p]!);
      if (g.inBounds(tx, ty)) piles.tile[p] = g.index(tx, ty);
      if (hit) this.ejectPile(ctx, p, hit.hole, hit.dx, hit.dz);
    }
  }

  /** Move by (dx, dz) tiles, one axis at a time, never into a tile outside the room except vacuum. */
  private slide(eid: number, room: number, dx: number, dz: number): void {
    const st = this.station();
    const g = st.grid;
    const pos = store(this.sim.world, Position);
    const ok = (x: number, z: number): boolean => {
      const tx = st.worldToTileX(x);
      const ty = st.worldToTileY(z);
      if (!g.inBounds(tx, ty)) return true;
      const i = g.index(tx, ty);
      if (g.kinds[i] === TileKind.Vacuum) return true;
      return st.rooms.roomId[i] === room && g.buildingSolid[i] !== 1;
    };
    const x = pos.x[eid]!;
    const z = pos.y[eid]!;
    if (ok(x + dx, z)) pos.x[eid] = x + dx;
    if (ok(pos.x[eid]!, z + dz)) pos.y[eid] = z + dz;
  }

  private nearestHole(room: Room, x: number, z: number): [number, number] {
    let best = -1;
    let bestD = Infinity;
    for (let k = 0; k < room.holes.length; k++) {
      const h = room.holes[k]!;
      const [hx, hz] = this.tileCentre(h);
      const d = hypot(hx - x, hz - z);
      if (d < bestD) {
        best = h;
        bestD = d;
      }
    }
    return [best, bestD];
  }

  private ejectDrone(ctx: SimContext, eid: number, hole: number, dx: number, dz: number): void {
    const m = this.drones.mind(eid);
    const carry = m?.carry ? { ...m.carry } : null;
    if (m) {
      this.drones.abortTask(eid, m);
      m.carry = null; // the cargo flies out with it
    }
    const charge = store(ctx.world, Battery).charge[eid] ?? 0;
    const [x, z] = this.tileCentre(hole);
    this.sim.despawn(eid);
    const debris = this.spawnEjecta(this.tuning.lostDroneDebris, x, z, dx, dz);
    if (debris < 0) return;
    this.ejecta.set(debris, { rec: { kind: 'drone', charge, carry }, gone: -1 });
    ctx.events.emit('drone.ejected', { eid, debris, x, z });
  }

  private ejectPile(ctx: SimContext, eid: number, hole: number, dx: number, dz: number): void {
    const box = getBox(ctx.world, eid, 'output');
    const items: ItemQty[] = box ? itemIds(box.items).map((item) => ({ item, qty: box.items[item]! })) : [];
    const [x, z] = this.tileCentre(hole);
    this.sim.despawn(eid);
    if (items.length === 0) return;
    const debris = this.spawnEjecta(this.tuning.cargoDebris, x, z, dx, dz);
    if (debris < 0) return;
    this.ejecta.set(debris, { rec: { kind: 'cargo', items }, gone: -1 });
    ctx.events.emit('pile.ejected', { eid, debris, x, z, items: items.map((i) => ({ ...i })) });
  }

  private spawnEjecta(defId: string, x: number, z: number, dx: number, dz: number): number {
    const len = hypot(dx, dz);
    const ux = len > 0 ? dx / len : 0;
    const uz = len > 0 ? dz / len : 0;
    const s = this.tuning.ejectSpeed;
    return this.sink.spawn(defId, x, z, ux * s, uz * s);
  }

  /** Caught ejecta come home (events from last tick); pieces gone uncaught for a tick are lost. */
  private recover(ctx: SimContext): void {
    if (this.ejecta.size === 0) return;
    for (const ev of ctx.events.read('salvage.captured')) {
      const e = this.ejecta.get(ev.payload.eid);
      if (!e) continue;
      this.ejecta.delete(ev.payload.eid);
      if (e.rec.kind === 'drone') this.restoreDrone(ctx, ev.payload.eid, e.rec);
      else this.restoreCargo(ctx, ev.payload.eid, e.rec.items);
    }
    for (const [debris, e] of [...this.ejecta].sort((a, b) => a[0] - b[0])) {
      const def = e.rec.kind === 'drone' ? this.tuning.lostDroneDebris : this.tuning.cargoDebris;
      if (this.sink.has(debris, def)) {
        e.gone = -1;
        continue;
      }
      // Gone this tick: a capture event (read next tick) may still claim it.
      if (e.gone < 0) e.gone = ctx.tick;
      else if (ctx.tick > e.gone) {
        this.ejecta.delete(debris);
        ctx.events.emit('ejecta.lost', { debris, kind: e.rec.kind });
      }
    }
  }

  private restoreDrone(ctx: SimContext, debris: number, rec: Extract<EjectaRecord, { kind: 'drone' }>): void {
    const eid = this.drones.spawnDrone();
    if (eid < 0) {
      // Nowhere to stand: give its parts back instead.
      this.restoreCargo(ctx, debris, this.drones.robot.buildCost.map((c) => ({ ...c })));
      return;
    }
    const bat = store(ctx.world, Battery);
    bat.charge[eid] = Math.min(bat.capacity[eid] ?? rec.charge, rec.charge);
    const m = this.drones.mind(eid);
    if (m && rec.carry) m.carry = { ...rec.carry };
    const pos = store(ctx.world, Position);
    ctx.events.emit('drone.recovered', { eid, debris, x: pos.x[eid]!, z: pos.y[eid]! });
  }

  private restoreCargo(ctx: SimContext, debris: number, items: readonly ItemQty[]): void {
    const out = getBox(ctx.world, this.coreEid(), 'output');
    const kept: ItemQty[] = [];
    const dropped: ItemQty[] = [];
    for (const i of items) {
      const n = out ? addCapped(out, i.item, i.qty) : 0;
      if (n > 0) kept.push({ item: i.item, qty: n });
      if (i.qty - n > 0) dropped.push({ item: i.item, qty: i.qty - n });
    }
    const g = this.station().grid;
    const fp = g.getBuilding(this.coreEid());
    if (dropped.length > 0 && fp) this.construction.dropNear(g.index(fp.x, fp.y), dropped);
    ctx.events.emit('cargo.recovered', { debris, items: kept, dropped });
  }

  /** Buildings with o2Supply refill their (sealed) room while powered or drawing nothing. */
  private syncProducers(): void {
    const st = this.station();
    const w = this.sim.world;
    const b = store(w, Building);
    const mods = this.sim.modifiers;
    const seen = new Set<number>();
    for (const eid of queryEntities(w, [Building])) {
      const def = this.sim.registry.buildings.at(b.def[eid]!);
      if (!((def.o2Supply ?? 0) > 0) || def.placeholder) continue;
      const fp = st.grid.getBuilding(eid);
      if (!fp) continue;
      const tile = st.grid.index(fp.x, fp.y);
      const room = st.rooms.roomAt(tile);
      const on = !!room && !room.exposed && (mods.getStat(def.id, 'powerUse') <= 0 || this.power.isPowered(eid));
      const id = producerId(eid);
      st.atmosphere.setEmitter(id, tile, on ? mods.getStat(def.id, 'o2Supply') : 0);
      seen.add(id);
    }
    for (const id of this.producers) if (!seen.has(id)) st.atmosphere.removeEmitter(id);
    this.producers = seen;
  }

  private tileCentre(tile: number): [number, number] {
    const st = this.station();
    return [st.tileCenterX(st.grid.xOf(tile)), st.tileCenterZ(st.grid.yOf(tile))];
  }

  // ------------------------------------------------------------------ save

  getState(): BreachState {
    return {
      breached: [...this.breached.values(), ...this.pending].map((t) => ({ sample: t.sample, hole: t.hole })),
      doors: [...this.doors].sort((a, b) => a - b),
      indoor: this.indoorTiles(),
      ejecta: [...this.ejecta]
        .sort((a, b) => a[0] - b[0])
        .map(([debris, e]): [number, EjectaRecord, number] => [debris, structuredClone(e.rec), e.gone]),
    };
  }

  setState(s: BreachState): void {
    this.breached.clear();
    this.pending = (s?.breached ?? []).map((t) => ({ ...t }));
    this.doors = new Set(s?.doors ?? []);
    this.ejecta = new Map((s?.ejecta ?? []).map(([debris, rec, gone]) => [debris, { rec: structuredClone(rec), gone }]));
    this.producers.clear();
    this.indoor = null;
    this.indoorPending = s?.indoor ? [...s.indoor] : null;
  }

  private indoorTiles(): number[] {
    if (!this.indoor) return [...(this.indoorPending ?? [])];
    const out: number[] = [];
    for (let i = 0; i < this.indoor.length; i++) if (this.indoor[i] === 1) out.push(i);
    return out;
  }
}

/** Atmosphere emitter id for an O₂ producer building (negative: never clashes with machine eids). */
function producerId(eid: number): number {
  return -1 - eid;
}
