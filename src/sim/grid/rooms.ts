/**
 * Rooms: 4-connected regions of gas-passable tiles (floor, open door/airlock).
 * Walls, closed doors and vacuum bound rooms. A room touching vacuum (or the map
 * edge) is "exposed"; its `holes` are the vacuum tiles it touches (or the room's
 * own edge tile when it touches the map border).
 *
 * Incremental: `update()` reads grid changes since the last sync and only
 * re-floods rooms touching changed tiles. Untouched rooms keep their ids.
 */

import { ChangeType, TileGrid, TileKind } from './tileGrid';

export const NO_ROOM = -1;

export interface Room {
  readonly id: number;
  /** Tile indices in the room. */
  readonly tiles: Int32Array;
  readonly size: number;
  /** Vacuum tiles adjacent to the room (or edge room tiles). Empty if sealed. */
  readonly holes: Int32Array;
  readonly exposed: boolean;
}

export interface RoomOrigin {
  /** Previous room id the tiles came from. */
  oldId: number;
  /** How many of the new room's tiles came from that old room. */
  overlap: number;
}

export interface CreatedRoom {
  id: number;
  /** Where this room's tiles came from (empty = brand-new space, e.g. freshly built floor). */
  origins: RoomOrigin[];
}

export interface RoomDiff {
  /** Rooms that no longer exist. Their data is still readable from `removedRooms`. */
  removed: number[];
  removedRooms: Map<number, Room>;
  created: CreatedRoom[];
}

export type RoomListener = (diff: RoomDiff) => void;

const ROOM_CHANGE_MASK = ChangeType.Kind | ChangeType.Door;

export class RoomSystem {
  readonly grid: TileGrid;
  /** Room id per tile, NO_ROOM for walls/closed doors/vacuum. */
  readonly roomId: Int32Array;

  private readonly rooms = new Map<number, Room>();
  private nextId = 1;
  private syncedVersion = -1;
  private readonly visit: Uint32Array;
  private visitStamp = 0;
  private readonly holeMark: Int32Array;
  private readonly stack: Int32Array;
  private readonly collect: Int32Array;
  private readonly listeners: RoomListener[] = [];

  constructor(grid: TileGrid) {
    this.grid = grid;
    this.roomId = new Int32Array(grid.size).fill(NO_ROOM);
    this.visit = new Uint32Array(grid.size);
    this.holeMark = new Int32Array(grid.size).fill(NO_ROOM);
    this.stack = new Int32Array(grid.size);
    this.collect = new Int32Array(grid.size);
    this.rebuildAll();
  }

  /** Subscribe to room diffs (fired from update/rebuildAll). Returns an unsubscribe fn. */
  onChange(listener: RoomListener): () => void {
    this.listeners.push(listener);
    return () => {
      const i = this.listeners.indexOf(listener);
      if (i >= 0) this.listeners.splice(i, 1);
    };
  }

  getRoom(id: number): Room | undefined {
    return this.rooms.get(id);
  }
  roomAt(tile: number): Room | undefined {
    const id = this.roomId[tile];
    return id === NO_ROOM ? undefined : this.rooms.get(id);
  }
  allRooms(): IterableIterator<Room> {
    return this.rooms.values();
  }
  /** Grid version the rooms were last synced to (changes when room layout may have changed). */
  get version(): number {
    return this.syncedVersion;
  }

  get roomCount(): number {
    return this.rooms.size;
  }
  *exposedRooms(): IterableIterator<Room> {
    for (const r of this.rooms.values()) if (r.exposed) yield r;
  }

  /** Sync with the grid. Returns the diff, or null if rooms did not change. */
  update(): RoomDiff | null {
    const g = this.grid;
    if (this.syncedVersion === g.version) return null;
    const changes = g.changesSince(this.syncedVersion);
    if (changes === null) return this.rebuildAll();
    this.syncedVersion = g.version;

    const affected = new Set<number>();
    const seeds: number[] = [];
    const w = g.width;
    for (const c of changes) {
      if ((c.type & ROOM_CHANGE_MASK) === 0) continue;
      const t = c.tile;
      const x = t % w;
      this.addSeed(t, seeds, affected);
      if (x > 0) this.addSeed(t - 1, seeds, affected);
      if (x < w - 1) this.addSeed(t + 1, seeds, affected);
      if (t >= w) this.addSeed(t - w, seeds, affected);
      if (t + w < g.size) this.addSeed(t + w, seeds, affected);
    }
    if (seeds.length === 0) return null;
    return this.reflood(affected, seeds);
  }

  /** Recompute everything from scratch (all rooms get new ids). */
  rebuildAll(): RoomDiff {
    this.syncedVersion = this.grid.version;
    const affected = new Set<number>(this.rooms.keys());
    const seeds: number[] = [];
    for (let i = 0; i < this.grid.size; i++) seeds.push(i);
    return this.reflood(affected, seeds);
  }

  private addSeed(t: number, seeds: number[], affected: Set<number>): void {
    seeds.push(t);
    const r = this.roomId[t];
    if (r !== NO_ROOM) affected.add(r);
  }

  private reflood(affected: Set<number>, seeds: number[]): RoomDiff {
    const removedRooms = new Map<number, Room>();
    for (const id of affected) {
      const room = this.rooms.get(id);
      if (!room) continue;
      removedRooms.set(id, room);
      this.rooms.delete(id);
      for (let k = 0; k < room.tiles.length; k++) seeds.push(room.tiles[k]);
    }

    const stamp = ++this.visitStamp;
    const created: CreatedRoom[] = [];
    let corrupted = false;

    for (const s of seeds) {
      if (this.visit[s] === stamp || !this.grid.isGasPassable(s)) continue;
      const res = this.flood(s, stamp, affected);
      if (res === null) {
        corrupted = true;
        break;
      }
      created.push(res);
    }

    if (corrupted) {
      // Defensive: the flood touched a room that wasn't marked affected. Never
      // expected, but recover with a clean rebuild rather than leaving stale ids.
      for (const r of this.rooms.values()) removedRooms.set(r.id, r);
      this.rooms.clear();
      this.roomId.fill(NO_ROOM);
      const all: number[] = [];
      for (let i = 0; i < this.grid.size; i++) all.push(i);
      const diff = this.reflood(new Set(), all);
      for (const [id, r] of removedRooms) diff.removedRooms.set(id, r);
      diff.removed = [...diff.removedRooms.keys()];
      return diff;
    }

    // Tiles of removed rooms that were not re-flooded are no longer in a room.
    for (const room of removedRooms.values()) {
      const tiles = room.tiles;
      for (let k = 0; k < tiles.length; k++) if (this.visit[tiles[k]] !== stamp) this.roomId[tiles[k]] = NO_ROOM;
    }
    for (const s of seeds) if (this.visit[s] !== stamp && this.roomId[s] !== NO_ROOM && affected.has(this.roomId[s])) this.roomId[s] = NO_ROOM;

    const diff: RoomDiff = { removed: [...removedRooms.keys()], removedRooms, created };
    if (created.length > 0 || diff.removed.length > 0) for (const l of this.listeners) l(diff);
    return diff;
  }

  /** Flood one room from `start`. Returns null if it ran into an unaffected room. */
  private flood(start: number, stamp: number, affected: Set<number>): CreatedRoom | null {
    const g = this.grid;
    const w = g.width;
    const h = g.height;
    const kinds = g.kinds;
    const id = this.nextId++;
    const stack = this.stack;
    const collect = this.collect;
    const holeMark = this.holeMark;
    const holes: number[] = [];
    const origins = new Map<number, number>();
    let sp = 0;
    let n = 0;
    stack[sp++] = start;
    this.visit[start] = stamp;

    while (sp > 0) {
      const t = stack[--sp];
      const old = this.roomId[t];
      if (old !== NO_ROOM) {
        if (!affected.has(old)) return null;
        origins.set(old, (origins.get(old) ?? 0) + 1);
      }
      this.roomId[t] = id;
      collect[n++] = t;
      const x = t % w;
      const y = (t / w) | 0;
      // 4 neighbours; out-of-bounds counts as vacuum (hole = this edge tile).
      for (let d = 0; d < 4; d++) {
        let nx = x;
        let ny = y;
        if (d === 0) nx--;
        else if (d === 1) nx++;
        else if (d === 2) ny--;
        else ny++;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) {
          if (holeMark[t] !== id) {
            holeMark[t] = id;
            holes.push(t);
          }
          continue;
        }
        const nt = ny * w + nx;
        if (kinds[nt] === TileKind.Vacuum) {
          if (holeMark[nt] !== id) {
            holeMark[nt] = id;
            holes.push(nt);
          }
          continue;
        }
        if (this.visit[nt] === stamp || !g.isGasPassable(nt)) continue;
        this.visit[nt] = stamp;
        stack[sp++] = nt;
      }
    }

    holes.sort((a, b) => a - b);
    const room: Room = {
      id,
      tiles: collect.slice(0, n),
      size: n,
      holes: Int32Array.from(holes),
      exposed: holes.length > 0,
    };
    this.rooms.set(id, room);
    const originList: RoomOrigin[] = [];
    for (const [oldId, overlap] of origins) originList.push({ oldId, overlap });
    originList.sort((a, b) => a.oldId - b.oldId);
    return { id, origins: originList };
  }
}
