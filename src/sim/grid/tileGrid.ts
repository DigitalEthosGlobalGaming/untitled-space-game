/**
 * TileGrid: the station's base 2D grid. Plain typed arrays, tiles addressed by
 * flat index `i = y * width + x`. Every mutation bumps `version` and appends a
 * GridChange so consumers (rooms, path cache, renderer) can update incrementally
 * via `changesSince(lastSeenVersion)`.
 */

export const TileKind = {
  Vacuum: 0,
  Floor: 1,
  Wall: 2,
  Door: 3,
  Airlock: 4,
} as const;
export type TileKind = (typeof TileKind)[keyof typeof TileKind];

/** What changed on a tile. Consumers filter on this (e.g. rooms ignore 'building'). */
export const ChangeType = {
  /** Tile kind changed (build, deconstruct, destroyed). */
  Kind: 1,
  /** Door/airlock open state toggled. */
  Door: 2,
  /** Building footprint placed/removed (occupancy or solidity changed). */
  Building: 4,
  /** Integrity changed without destruction. */
  Integrity: 8,
} as const;
export type ChangeType = (typeof ChangeType)[keyof typeof ChangeType];

export interface GridChange {
  readonly version: number;
  readonly tile: number;
  readonly type: ChangeType;
}

export interface Rect {
  x0: number;
  y0: number;
  /** inclusive */
  x1: number;
  /** inclusive */
  y1: number;
}

export interface BuildingFootprint {
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
  solid: boolean;
}

/** Default max integrity per kind (0 = not damageable). */
export const MAX_INTEGRITY: Readonly<Record<TileKind, number>> = {
  [TileKind.Vacuum]: 0,
  [TileKind.Floor]: 0,
  [TileKind.Wall]: 100,
  [TileKind.Door]: 60,
  [TileKind.Airlock]: 80,
};

export const NO_BUILDING = -1;

const FLOOR_ONLY: readonly TileKind[] = [TileKind.Floor];

const MAX_CHANGE_LOG = 8192;

export interface TileGridSnapshot {
  width: number;
  height: number;
  kinds: number[];
  doorOpen: number[];
  integrity: number[];
  buildings: BuildingFootprint[];
}

export class TileGrid {
  readonly width: number;
  readonly height: number;
  readonly size: number;
  readonly kinds: Uint8Array;
  readonly doorOpen: Uint8Array;
  readonly integrity: Float32Array;
  /** Building id per tile, NO_BUILDING (-1) if empty. */
  readonly buildingAt: Int32Array;
  /** 1 if the building on this tile blocks movement. */
  readonly buildingSolid: Uint8Array;

  /** Bumped on every change of any type. */
  version = 0;
  /** Bumped only on Kind changes (structure connectivity). */
  structureVersion = 0;

  private readonly buildings = new Map<number, BuildingFootprint>();
  private changes: GridChange[] = [];
  /** Changes with version <= this have been dropped from the log. */
  private droppedThrough = 0;

  private skyMask: Uint8Array | null = null;
  private skyMaskVersion = -1;
  private coreMask: Uint8Array | null = null;
  private coreMaskTile = -1;
  private coreMaskVersion = -1;
  private bfsQueue: Int32Array;

  constructor(width: number, height: number, fill: TileKind = TileKind.Vacuum) {
    if (width <= 0 || height <= 0) throw new Error('TileGrid: bad size');
    this.width = width;
    this.height = height;
    this.size = width * height;
    this.kinds = new Uint8Array(this.size).fill(fill);
    this.doorOpen = new Uint8Array(this.size);
    this.integrity = new Float32Array(this.size).fill(MAX_INTEGRITY[fill]);
    this.buildingAt = new Int32Array(this.size).fill(NO_BUILDING);
    this.buildingSolid = new Uint8Array(this.size);
    this.bfsQueue = new Int32Array(this.size);
  }

  // ---- coordinates -------------------------------------------------------

  index(x: number, y: number): number {
    return y * this.width + x;
  }
  xOf(i: number): number {
    return i % this.width;
  }
  yOf(i: number): number {
    return (i / this.width) | 0;
  }
  inBounds(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.width && y < this.height;
  }

  // ---- queries -----------------------------------------------------------

  getKind(i: number): TileKind {
    return this.kinds[i] as TileKind;
  }
  isDoorLike(i: number): boolean {
    const k = this.kinds[i];
    return k === TileKind.Door || k === TileKind.Airlock;
  }
  isDoorOpen(i: number): boolean {
    return this.doorOpen[i] === 1;
  }
  /** Gas can flow through: floor, or open door/airlock. */
  isGasPassable(i: number): boolean {
    const k = this.kinds[i];
    return k === TileKind.Floor || ((k === TileKind.Door || k === TileKind.Airlock) && this.doorOpen[i] === 1);
  }
  getBuilding(id: number): Readonly<BuildingFootprint> | undefined {
    return this.buildings.get(id);
  }
  allBuildings(): IterableIterator<Readonly<BuildingFootprint>> {
    return this.buildings.values();
  }

  // ---- mutation ----------------------------------------------------------

  setKind(i: number, kind: TileKind): void {
    if (this.kinds[i] === kind) return;
    this.kinds[i] = kind;
    this.integrity[i] = MAX_INTEGRITY[kind];
    this.doorOpen[i] = 0;
    this.structureVersion++;
    this.record(i, ChangeType.Kind);
  }

  /** Fill an inclusive rectangle (clipped to bounds). */
  fillRect(x0: number, y0: number, x1: number, y1: number, kind: TileKind): void {
    for (let y = Math.max(0, y0); y <= Math.min(this.height - 1, y1); y++)
      for (let x = Math.max(0, x0); x <= Math.min(this.width - 1, x1); x++) this.setKind(this.index(x, y), kind);
  }

  /** Floor interior with a wall ring on the border of the rect. */
  buildRoom(x0: number, y0: number, x1: number, y1: number): void {
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        if (!this.inBounds(x, y)) continue;
        const edge = x === x0 || x === x1 || y === y0 || y === y1;
        this.setKind(this.index(x, y), edge ? TileKind.Wall : TileKind.Floor);
      }
  }

  setDoorOpen(i: number, open: boolean): void {
    if (!this.isDoorLike(i)) return;
    const v = open ? 1 : 0;
    if (this.doorOpen[i] === v) return;
    this.doorOpen[i] = v;
    this.record(i, ChangeType.Door);
  }

  /**
   * Damage a wall/door/airlock. Returns true if it was destroyed this call.
   * Destroyed tiles become `becomes` (default Vacuum = hull breach).
   */
  damage(i: number, amount: number, becomes: TileKind = TileKind.Vacuum): boolean {
    if (MAX_INTEGRITY[this.kinds[i] as TileKind] <= 0 || amount <= 0) return false;
    const left = this.integrity[i] - amount;
    if (left <= 0) {
      this.setKind(i, becomes);
      return true;
    }
    this.integrity[i] = left;
    this.record(i, ChangeType.Integrity);
    return false;
  }

  repair(i: number, amount: number): void {
    const max = MAX_INTEGRITY[this.kinds[i] as TileKind];
    if (max <= 0 || amount <= 0 || this.integrity[i] >= max) return;
    this.integrity[i] = Math.min(max, this.integrity[i] + amount);
    this.record(i, ChangeType.Integrity);
  }

  /**
   * True if every tile of the footprint is in bounds, of an allowed kind (default: floor only),
   * and unoccupied. Pass e.g. `[TileKind.Vacuum]` for buildings mounted outside the hull.
   */
  canPlaceBuilding(x: number, y: number, w: number, h: number, allowed: readonly TileKind[] = FLOOR_ONLY): boolean {
    for (let yy = y; yy < y + h; yy++)
      for (let xx = x; xx < x + w; xx++) {
        if (!this.inBounds(xx, yy)) return false;
        const i = this.index(xx, yy);
        if (!allowed.includes(this.kinds[i] as TileKind) || this.buildingAt[i] !== NO_BUILDING) return false;
      }
    return true;
  }

  placeBuilding(
    id: number,
    x: number,
    y: number,
    w: number,
    h: number,
    solid = true,
    allowed: readonly TileKind[] = FLOOR_ONLY,
  ): boolean {
    if (this.buildings.has(id) || !this.canPlaceBuilding(x, y, w, h, allowed)) return false;
    this.buildings.set(id, { id, x, y, w, h, solid });
    for (let yy = y; yy < y + h; yy++)
      for (let xx = x; xx < x + w; xx++) {
        const i = this.index(xx, yy);
        this.buildingAt[i] = id;
        this.buildingSolid[i] = solid ? 1 : 0;
        this.record(i, ChangeType.Building);
      }
    return true;
  }

  removeBuilding(id: number): boolean {
    const b = this.buildings.get(id);
    if (!b) return false;
    this.buildings.delete(id);
    for (let yy = b.y; yy < b.y + b.h; yy++)
      for (let xx = b.x; xx < b.x + b.w; xx++) {
        const i = this.index(xx, yy);
        if (this.buildingAt[i] !== id) continue;
        this.buildingAt[i] = NO_BUILDING;
        this.buildingSolid[i] = 0;
        this.record(i, ChangeType.Building);
      }
    return true;
  }

  // ---- change tracking ---------------------------------------------------

  private record(tile: number, type: ChangeType): void {
    this.version++;
    this.changes.push({ version: this.version, tile, type });
    if (this.changes.length > MAX_CHANGE_LOG) {
      const drop = this.changes.length >> 1;
      this.droppedThrough = this.changes[drop - 1].version;
      this.changes = this.changes.slice(drop);
    }
  }

  /**
   * Changes with version > `sinceVersion`, oldest first. Returns null if the log
   * no longer reaches back that far (caller should do a full rebuild).
   */
  changesSince(sinceVersion: number): readonly GridChange[] | null {
    if (sinceVersion >= this.version) return EMPTY;
    if (sinceVersion < this.droppedThrough) return null;
    const c = this.changes;
    let lo = 0;
    let hi = c.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (c[mid].version <= sinceVersion) lo = mid + 1;
      else hi = mid;
    }
    return c.slice(lo);
  }

  /** Bounding box of changes since `sinceVersion` matching `typeMask` (null = none, or full grid if log truncated). */
  dirtyBoundsSince(sinceVersion: number, typeMask = 0xff): Rect | null {
    const ch = this.changesSince(sinceVersion);
    if (ch === null) return { x0: 0, y0: 0, x1: this.width - 1, y1: this.height - 1 };
    let r: Rect | null = null;
    for (const c of ch) {
      if ((c.type & typeMask) === 0) continue;
      const x = c.tile % this.width;
      const y = (c.tile / this.width) | 0;
      if (!r) r = { x0: x, y0: y, x1: x, y1: y };
      else {
        if (x < r.x0) r.x0 = x;
        if (x > r.x1) r.x1 = x;
        if (y < r.y0) r.y0 = y;
        if (y > r.y1) r.y1 = y;
      }
    }
    return r;
  }

  // ---- structure connectivity ------------------------------------------

  /**
   * Mask (1 = connected) of non-vacuum tiles 4-connected to `coreTile`.
   * Cached until the next Kind change.
   */
  structureMask(coreTile: number): Uint8Array {
    if (this.coreMask && this.coreMaskTile === coreTile && this.coreMaskVersion === this.structureVersion)
      return this.coreMask;
    const mask = this.coreMask ?? new Uint8Array(this.size);
    mask.fill(0);
    if (this.kinds[coreTile] !== TileKind.Vacuum) {
      const q = this.bfsQueue;
      let head = 0;
      let tail = 0;
      q[tail++] = coreTile;
      mask[coreTile] = 1;
      const w = this.width;
      while (head < tail) {
        const i = q[head++];
        const x = i % w;
        if (x > 0) tail = this.visitStructure(i - 1, mask, q, tail);
        if (x < w - 1) tail = this.visitStructure(i + 1, mask, q, tail);
        if (i >= w) tail = this.visitStructure(i - w, mask, q, tail);
        if (i + w < this.size) tail = this.visitStructure(i + w, mask, q, tail);
      }
    }
    this.coreMask = mask;
    this.coreMaskTile = coreTile;
    this.coreMaskVersion = this.structureVersion;
    return mask;
  }

  private visitStructure(n: number, mask: Uint8Array, q: Int32Array, tail: number): number {
    if (mask[n] === 0 && this.kinds[n] !== TileKind.Vacuum) {
      mask[n] = 1;
      q[tail++] = n;
    }
    return tail;
  }

  /**
   * 1 per tile under open sky: vacuum, and floor reachable (4-connected, through floor/vacuum)
   * from vacuum or the map edge. 0 for hull tiles (walls, doors, airlocks) and for floor inside
   * an area they fully enclose. Doors count as closed, so a drone walking through one doesn't
   * flicker it. Cached per structure version; don't mutate.
   */
  openSkyMask(): Uint8Array {
    if (this.skyMask && this.skyMaskVersion === this.structureVersion) return this.skyMask;
    const mask = this.skyMask ?? new Uint8Array(this.size);
    mask.fill(0);
    const q = this.bfsQueue;
    const w = this.width;
    let tail = 0;
    const open = (i: number) => this.kinds[i] === TileKind.Vacuum || this.kinds[i] === TileKind.Floor;
    for (let i = 0; i < this.size; i++) {
      const x = i % w;
      const edge = x === 0 || x === w - 1 || i < w || i >= this.size - w;
      if (open(i) && (this.kinds[i] === TileKind.Vacuum || edge)) {
        mask[i] = 1;
        q[tail++] = i;
      }
    }
    let head = 0;
    const visit = (n: number) => {
      if (mask[n] === 0 && open(n)) {
        mask[n] = 1;
        q[tail++] = n;
      }
    };
    while (head < tail) {
      const i = q[head++];
      const x = i % w;
      if (x > 0) visit(i - 1);
      if (x < w - 1) visit(i + 1);
      if (i >= w) visit(i - w);
      if (i + w < this.size) visit(i + w);
    }
    this.skyMask = mask;
    this.skyMaskVersion = this.structureVersion;
    return mask;
  }

  /** Is `tile` part of the structure attached (4-connected, non-vacuum) to the core? */
  isConnectedToCore(tile: number, coreTile: number): boolean {
    return this.structureMask(coreTile)[tile] === 1;
  }

  /** Can a new tile be built at `tile`: it or a 4-neighbour is connected to the core. */
  isBuildableFromCore(tile: number, coreTile: number): boolean {
    const m = this.structureMask(coreTile);
    if (m[tile]) return true;
    const x = tile % this.width;
    return (
      (x > 0 && m[tile - 1] === 1) ||
      (x < this.width - 1 && m[tile + 1] === 1) ||
      (tile >= this.width && m[tile - this.width] === 1) ||
      (tile + this.width < this.size && m[tile + this.width] === 1)
    );
  }

  // ---- save/load -----------------------------------------------------------

  snapshot(): TileGridSnapshot {
    return {
      width: this.width,
      height: this.height,
      kinds: Array.from(this.kinds),
      doorOpen: Array.from(this.doorOpen),
      integrity: Array.from(this.integrity),
      buildings: [...this.buildings.values()].map((b) => ({ ...b })),
    };
  }

  static fromSnapshot(s: TileGridSnapshot): TileGrid {
    const g = new TileGrid(s.width, s.height);
    g.kinds.set(s.kinds);
    g.doorOpen.set(s.doorOpen);
    g.integrity.set(s.integrity);
    for (const b of s.buildings) {
      g.buildings.set(b.id, { ...b });
      for (let yy = b.y; yy < b.y + b.h; yy++)
        for (let xx = b.x; xx < b.x + b.w; xx++) {
          const i = g.index(xx, yy);
          g.buildingAt[i] = b.id;
          g.buildingSolid[i] = b.solid ? 1 : 0;
        }
    }
    // Fresh grid: consumers built afterwards do a full build from version 0.
    g.version = 1;
    g.structureVersion = 1;
    g.droppedThrough = 1;
    return g;
  }
}

const EMPTY: readonly GridChange[] = Object.freeze([]);
