/**
 * Room-level atmosphere. Each room holds two gas amounts (O₂ and "other", e.g.
 * N₂/CO₂). Units: 1 unit = one tile's worth of gas at standard pressure, so
 * `pressure = (o2 + other) / room.size` and 1.0 = standard.
 *
 * - Rooms splitting/merging (door opened, wall removed) redistribute gas by tile
 *   overlap, so opening a door between two rooms equalises them instantly.
 * - Exposed rooms (touching vacuum) vent exponentially over a few seconds.
 * - Emitters (generators, robots, …) add or remove O₂ in the room under their tile.
 */

import { exp, hypot } from '../../core/dmath';
import { NO_ROOM, type Room, type RoomDiff, RoomSystem } from '../grid/rooms';
import { TileKind } from '../grid/tileGrid';

export interface RoomGas {
  o2: number;
  other: number;
}

export interface AtmosphereConfig {
  /** Seconds-per-tile scale for venting: tau = ventTauScale * size / holes, clamped. */
  ventTauScale: number;
  ventTauMin: number;
  ventTauMax: number;
  /** Total gas below this (per tile) snaps to 0 in exposed rooms. */
  ventEpsilon: number;
  /** Default pressure cap for O₂ producers. */
  defaultMaxPressure: number;
}

export const DEFAULT_ATMOSPHERE_CONFIG: AtmosphereConfig = {
  ventTauScale: 0.1,
  ventTauMin: 0.5,
  ventTauMax: 6,
  ventEpsilon: 1e-3,
  defaultMaxPressure: 1,
};

export interface EmitterOptions {
  /** Producers stop adding once room pressure reaches this. Default config.defaultMaxPressure. */
  maxPressure?: number;
  /** Consumers: units of "other" gas produced per unit O₂ consumed (e.g. CO₂). Default 0. */
  byproduct?: number;
}

interface Emitter {
  id: number;
  tile: number;
  /** O₂ units/s: > 0 produce, < 0 consume. */
  rate: number;
  maxPressure: number;
  byproduct: number;
  satisfaction: number;
}

interface RoomAgg {
  produce: number;
  consume: number;
  maxPressure: number;
  /** Achieved fraction this step. */
  ps: number;
  cs: number;
}

export interface VentVector {
  /** Unit direction (tile space, +x right, +y down/increasing row). */
  x: number;
  y: number;
  /** 0..1-ish push strength (pressure × vent speed); 0 when nothing is venting. */
  strength: number;
}

export interface AtmosphereSnapshot {
  rooms: { tile: number; o2: number; other: number }[];
}

const SQRT2 = Math.SQRT2;
const DIRS8: readonly (readonly [number, number])[] = [
  [-1, 0], [1, 0], [0, -1], [0, 1],
  [-1, -1], [1, -1], [-1, 1], [1, 1],
];

export class AtmosphereSystem {
  readonly rooms: RoomSystem;
  readonly config: AtmosphereConfig;
  private readonly gas = new Map<number, RoomGas>();
  private readonly emitters = new Map<number, Emitter>();
  private readonly agg = new Map<number, RoomAgg>();

  /** BFS distance (4-connected steps) to nearest hole, valid for tiles of rooms in ventReady. */
  private readonly ventDist: Int32Array;
  private readonly ventReady = new Set<number>();
  private readonly queue: Int32Array;

  constructor(rooms: RoomSystem, config: Partial<AtmosphereConfig> = {}) {
    this.rooms = rooms;
    this.config = { ...DEFAULT_ATMOSPHERE_CONFIG, ...config };
    const size = rooms.grid.size;
    this.ventDist = new Int32Array(size);
    this.queue = new Int32Array(size);
    for (const r of rooms.allRooms()) this.gas.set(r.id, { o2: 0, other: 0 });
    rooms.onChange((d) => this.applyRoomDiff(d));
  }

  // ---- gas access --------------------------------------------------------

  getRoomGas(roomId: number): Readonly<RoomGas> | undefined {
    return this.gas.get(roomId);
  }
  setRoomGas(roomId: number, o2: number, other: number): void {
    const g = this.gas.get(roomId);
    if (!g) return;
    g.o2 = Math.max(0, o2);
    g.other = Math.max(0, other);
  }
  /** Fill a room to `pressure` with the given O₂ fraction (default air-like 0.21). */
  fillRoom(roomId: number, pressure = 1, o2Fraction = 0.21): void {
    const r = this.rooms.getRoom(roomId);
    if (!r) return;
    const total = pressure * r.size;
    this.setRoomGas(roomId, total * o2Fraction, total * (1 - o2Fraction));
  }
  getPressure(roomId: number): number {
    const g = this.gas.get(roomId);
    const r = this.rooms.getRoom(roomId);
    if (!g || !r || r.size === 0) return 0;
    return (g.o2 + g.other) / r.size;
  }
  /** O₂ partial pressure (O₂ units per tile). Breathability check: e.g. >= 0.16. */
  getO2Pressure(roomId: number): number {
    const g = this.gas.get(roomId);
    const r = this.rooms.getRoom(roomId);
    if (!g || !r || r.size === 0) return 0;
    return g.o2 / r.size;
  }
  pressureAt(tile: number): number {
    const id = this.rooms.roomId[tile];
    return id === NO_ROOM ? 0 : this.getPressure(id);
  }
  o2PressureAt(tile: number): number {
    const id = this.rooms.roomId[tile];
    return id === NO_ROOM ? 0 : this.getO2Pressure(id);
  }

  // ---- emitters ----------------------------------------------------------

  /** Register/update an O₂ emitter at `tile`. rate > 0 produces, < 0 consumes (units/s). */
  setEmitter(id: number, tile: number, rate: number, opts: EmitterOptions = {}): void {
    const e = this.emitters.get(id);
    const maxPressure = opts.maxPressure ?? this.config.defaultMaxPressure;
    const byproduct = opts.byproduct ?? 0;
    if (e) {
      e.tile = tile;
      e.rate = rate;
      e.maxPressure = maxPressure;
      e.byproduct = byproduct;
    } else this.emitters.set(id, { id, tile, rate, maxPressure, byproduct, satisfaction: 0 });
  }
  removeEmitter(id: number): void {
    this.emitters.delete(id);
  }
  /** Fraction (0..1) of the requested rate the emitter achieved last step. */
  getEmitterSatisfaction(id: number): number {
    return this.emitters.get(id)?.satisfaction ?? 0;
  }

  // ---- simulation ----------------------------------------------------------

  step(dt: number): void {
    this.rooms.update(); // fires applyRoomDiff via listener if anything changed
    if (dt <= 0) return;
    const roomIdArr = this.rooms.roomId;

    // Aggregate emitters per room.
    const agg = this.agg;
    agg.clear();
    for (const e of this.emitters.values()) {
      const rid = roomIdArr[e.tile];
      if (rid === NO_ROOM || e.rate === 0) continue;
      let a = agg.get(rid);
      if (!a) {
        a = { produce: 0, consume: 0, maxPressure: 0, ps: 0, cs: 0 };
        agg.set(rid, a);
      }
      if (e.rate > 0) {
        a.produce += e.rate * dt;
        a.maxPressure = Math.max(a.maxPressure, e.maxPressure);
      } else a.consume += -e.rate * dt;
    }

    for (const [rid, a] of agg) {
      const g = this.gas.get(rid);
      const room = this.rooms.getRoom(rid);
      if (!g || !room) continue;
      // Producers: limited by headroom under the pressure cap.
      let ps = 0;
      if (a.produce > 0) {
        const headroom = Math.max(0, a.maxPressure * room.size - (g.o2 + g.other));
        ps = Math.min(1, headroom / a.produce);
        g.o2 += a.produce * ps;
      }
      a.ps = ps;
      // Consumers: limited by available O₂ (shared proportionally).
      let cs = 0;
      if (a.consume > 0) {
        cs = Math.min(1, g.o2 / a.consume);
        g.o2 -= a.consume * cs;
        if (g.o2 < 0) g.o2 = 0;
      }
      a.cs = cs;
    }
    for (const e of this.emitters.values()) {
      const rid = roomIdArr[e.tile];
      if (rid === NO_ROOM || e.rate === 0) {
        e.satisfaction = 0;
        continue;
      }
      if (e.rate > 0) e.satisfaction = agg.get(rid)?.ps ?? 0;
      else {
        const s = agg.get(rid)?.cs ?? 0;
        e.satisfaction = s;
        if (e.byproduct > 0 && s > 0) {
          const g = this.gas.get(rid);
          if (g) g.other += -e.rate * dt * s * e.byproduct;
        }
      }
    }

    // Venting.
    for (const room of this.rooms.exposedRooms()) {
      const g = this.gas.get(room.id);
      if (!g) continue;
      const total = g.o2 + g.other;
      if (total <= 0) continue;
      const f = exp(-dt / this.ventTau(room));
      g.o2 *= f;
      g.other *= f;
      if (g.o2 + g.other < this.config.ventEpsilon * room.size) {
        g.o2 = 0;
        g.other = 0;
      }
    }
  }

  /** Venting time constant (s) for an exposed room. */
  ventTau(room: Room): number {
    const c = this.config;
    if (room.holes.length === 0) return Infinity;
    return Math.min(c.ventTauMax, Math.max(c.ventTauMin, (c.ventTauScale * room.size) / room.holes.length));
  }

  private applyRoomDiff(diff: RoomDiff): void {
    const old = new Map<number, RoomGas>();
    for (const id of diff.removed) {
      const g = this.gas.get(id);
      if (g) old.set(id, g);
      this.gas.delete(id);
      this.ventReady.delete(id);
    }
    // A door that shut pushes the air in its doorway back into the rooms beside it: opening and
    // closing doors must not use air up.
    const { grid, roomId } = this.rooms;
    const kept = new Map<number, number>();
    for (const [id, r] of diff.removedRooms) {
      let shut = 0;
      for (const t of r.tiles) if (grid.kinds[t] === TileKind.Door && roomId[t] === NO_ROOM) shut++;
      kept.set(id, r.size - shut);
    }
    for (const c of diff.created) {
      let o2 = 0;
      let other = 0;
      for (const o of c.origins) {
        const g = old.get(o.oldId);
        const size = kept.get(o.oldId) ?? 0;
        if (!g || size === 0) continue;
        const f = o.overlap / size;
        o2 += g.o2 * f;
        other += g.other * f;
      }
      this.gas.set(c.id, { o2, other });
    }
  }

  // ---- vent vectors (for physics) -----------------------------------------

  /**
   * Push direction + strength at `tile` toward the nearest hole of its venting
   * room (or outward, if `tile` is itself a hole). Writes into `out` if given.
   */
  getVentVector(tile: number, out: VentVector = { x: 0, y: 0, strength: 0 }): VentVector {
    out.x = 0;
    out.y = 0;
    out.strength = 0;
    const grid = this.rooms.grid;
    const w = grid.width;
    const rid = this.rooms.roomId[tile];
    const tx = tile % w;
    const ty = (tile / w) | 0;

    if (rid === NO_ROOM) {
      // Vacuum hole tile: push outward, away from adjacent venting rooms.
      if (grid.kinds[tile] !== TileKind.Vacuum) return out;
      let best = 0;
      for (let d = 0; d < 4; d++) {
        const [dx, dy] = DIRS8[d];
        const nx = tx + dx;
        const ny = ty + dy;
        if (!grid.inBounds(nx, ny)) continue;
        const nr = this.rooms.roomId[ny * w + nx];
        if (nr === NO_ROOM) continue;
        const room = this.rooms.getRoom(nr);
        if (!room || !room.exposed) continue;
        const s = this.ventStrength(room);
        if (s <= 0) continue;
        out.x -= dx;
        out.y -= dy;
        best = Math.max(best, s);
      }
      return normalise(out, best);
    }

    const room = this.rooms.getRoom(rid);
    if (!room || !room.exposed) return out;
    const strength = this.ventStrength(room);
    if (strength <= 0) return out;
    this.ensureVentField(room);
    const dist = this.ventDist;
    const here = dist[tile];

    if (here === 0) {
      // Edge-of-map hole tile: push off the map.
      if (tx === 0) out.x -= 1;
      if (tx === w - 1) out.x += 1;
      if (ty === 0) out.y -= 1;
      if (ty === grid.height - 1) out.y += 1;
      return normalise(out, strength);
    }

    let bestGain = 0;
    for (let d = 0; d < 8; d++) {
      const [dx, dy] = DIRS8[d];
      const nx = tx + dx;
      const ny = ty + dy;
      if (!grid.inBounds(nx, ny)) continue;
      if (d >= 4) {
        // no corner cutting through walls
        if (!this.ventStepOk(tx + dx, ty, room.id) || !this.ventStepOk(tx, ty + dy, room.id)) continue;
      }
      const nd = this.ventDistAt(ny * w + nx, room.id);
      if (nd < 0) continue;
      const gain = (here - nd) / (d >= 4 ? SQRT2 : 1);
      if (gain > bestGain) {
        bestGain = gain;
        out.x = dx;
        out.y = dy;
      }
    }
    return normalise(out, bestGain > 0 ? strength : 0);
  }

  private ventStrength(room: Room): number {
    const p = this.getPressure(room.id);
    if (p <= 0) return 0;
    return Math.min(1, p) * Math.min(1, this.config.ventTauMin / this.ventTau(room) + 0.25);
  }

  private ventStepOk(x: number, y: number, roomId: number): boolean {
    const g = this.rooms.grid;
    if (!g.inBounds(x, y)) return false;
    const i = g.index(x, y);
    return this.rooms.roomId[i] === roomId || g.kinds[i] === TileKind.Vacuum;
  }

  /** Distance for a neighbour: room tile → field value, adjacent vacuum hole → 0, else -1. */
  private ventDistAt(i: number, roomId: number): number {
    if (this.rooms.roomId[i] === roomId) return this.ventDist[i];
    if (this.rooms.grid.kinds[i] === TileKind.Vacuum) return 0;
    return -1;
  }

  private ensureVentField(room: Room): void {
    if (this.ventReady.has(room.id)) return;
    const grid = this.rooms.grid;
    const w = grid.width;
    const roomIdArr = this.rooms.roomId;
    const dist = this.ventDist;
    const q = this.queue;
    const tiles = room.tiles;
    for (let k = 0; k < tiles.length; k++) dist[tiles[k]] = -1;
    let head = 0;
    let tail = 0;
    const holes = room.holes;
    for (let k = 0; k < holes.length; k++) {
      const hTile = holes[k];
      if (roomIdArr[hTile] === room.id) {
        dist[hTile] = 0; // edge tile
        q[tail++] = hTile;
      } else {
        // vacuum hole: seed its adjacent room tiles at distance 1
        const hx = hTile % w;
        const hy = (hTile / w) | 0;
        for (let d = 0; d < 4; d++) {
          const nx = hx + DIRS8[d][0];
          const ny = hy + DIRS8[d][1];
          if (!grid.inBounds(nx, ny)) continue;
          const n = ny * w + nx;
          if (roomIdArr[n] === room.id && dist[n] === -1) {
            dist[n] = 1;
            q[tail++] = n;
          }
        }
      }
    }
    while (head < tail) {
      const t = q[head++];
      const tx = t % w;
      const ty = (t / w) | 0;
      const nd = dist[t] + 1;
      for (let d = 0; d < 4; d++) {
        const nx = tx + DIRS8[d][0];
        const ny = ty + DIRS8[d][1];
        if (!grid.inBounds(nx, ny)) continue;
        const n = ny * w + nx;
        if (roomIdArr[n] === room.id && dist[n] === -1) {
          dist[n] = nd;
          q[tail++] = n;
        }
      }
    }
    this.ventReady.add(room.id);
  }

  // ---- save/load -----------------------------------------------------------

  snapshot(): AtmosphereSnapshot {
    const rooms: AtmosphereSnapshot['rooms'] = [];
    // Keyed by each room's smallest tile index and sorted by it, so the snapshot doesn't depend on
    // room ids or flood order (which differ between an incrementally updated grid and a fresh load).
    for (const r of this.rooms.allRooms()) {
      const g = this.gas.get(r.id);
      if (!g || r.size === 0) continue;
      let tile = r.tiles[0]!;
      for (let k = 1; k < r.size; k++) if (r.tiles[k]! < tile) tile = r.tiles[k]!;
      rooms.push({ tile, o2: g.o2, other: g.other });
    }
    rooms.sort((a, b) => a.tile - b.tile);
    return { rooms };
  }

  /** Restore gas amounts; rooms must already reflect the restored grid. */
  restore(s: AtmosphereSnapshot): void {
    this.rooms.update();
    for (const e of s.rooms) {
      const id = this.rooms.roomId[e.tile];
      if (id !== NO_ROOM) this.setRoomGas(id, e.o2, e.other);
    }
  }
}

function normalise(v: VentVector, strength: number): VentVector {
  const len = hypot(v.x, v.y);
  if (len === 0 || strength <= 0) {
    v.x = 0;
    v.y = 0;
    v.strength = 0;
    return v;
  }
  v.x /= len;
  v.y /= len;
  v.strength = strength;
  return v;
}
