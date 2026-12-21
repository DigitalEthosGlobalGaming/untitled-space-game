/**
 * Walkability masks per request-flag combination, kept in sync with the
 * TileGrid incrementally. Each mask reports which tiles flipped so caches
 * (paths, flow fields) can invalidate precisely.
 */

import { TileGrid, TileKind } from '../grid/tileGrid';

/** Bit flags describing what a mover may traverse. 0 = default robot. */
export const PathFlags = {
  /** May move through vacuum (e.g. flying drones outside the hull). */
  CanUseVacuum: 1,
  /** Cannot open closed doors (closed doors block). */
  NoDoors: 2,
  /** Never use airlocks (open or closed). */
  NoAirlocks: 4,
  /** Solid buildings do not block (e.g. tiny drones flying over machines). */
  IgnoreBuildings: 8,
} as const;
export const PATH_FLAG_BITS = 4;
export const MAX_PATH_FLAGS = 1 << PATH_FLAG_BITS;

export function isWalkable(grid: TileGrid, i: number, flags: number): boolean {
  if ((flags & PathFlags.IgnoreBuildings) === 0 && grid.buildingSolid[i] === 1) return false;
  switch (grid.kinds[i]) {
    case TileKind.Floor:
      return true;
    case TileKind.Vacuum:
      return (flags & PathFlags.CanUseVacuum) !== 0;
    case TileKind.Door:
      return (flags & PathFlags.NoDoors) === 0 || grid.doorOpen[i] === 1;
    case TileKind.Airlock:
      return (flags & PathFlags.NoAirlocks) === 0 && ((flags & PathFlags.NoDoors) === 0 || grid.doorOpen[i] === 1);
    default:
      return false;
  }
}

export class WalkabilityCache {
  readonly grid: TileGrid;
  private readonly masks: (Uint8Array | undefined)[] = Array.from({ length: MAX_PATH_FLAGS });
  private syncedVersion = 0;

  constructor(grid: TileGrid) {
    this.grid = grid;
    this.syncedVersion = grid.version;
  }

  /** Mask for `flags` (1 = walkable). Call `sync()` first to see grid changes. */
  get(flags: number): Uint8Array {
    let m = this.masks[flags];
    if (!m) {
      m = new Uint8Array(this.grid.size);
      for (let i = 0; i < m.length; i++) m[i] = isWalkable(this.grid, i, flags) ? 1 : 0;
      this.masks[flags] = m;
    }
    return m;
  }

  /**
   * Bring masks up to date. Calls `onFlip(flags, tiles)` per mask with the tiles
   * whose walkability changed, or `tiles = null` if everything must be treated
   * as changed (change log truncated).
   */
  sync(onFlip: (flags: number, tiles: number[] | null) => void): void {
    const g = this.grid;
    if (this.syncedVersion === g.version) return;
    const changes = g.changesSince(this.syncedVersion);
    this.syncedVersion = g.version;
    for (let f = 0; f < MAX_PATH_FLAGS; f++) {
      const m = this.masks[f];
      if (!m) continue;
      if (changes === null) {
        for (let i = 0; i < m.length; i++) m[i] = isWalkable(g, i, f) ? 1 : 0;
        onFlip(f, null);
        continue;
      }
      let flipped: number[] | null = null;
      for (const c of changes) {
        const v = isWalkable(g, c.tile, f) ? 1 : 0;
        if (m[c.tile] !== v) {
          m[c.tile] = v;
          (flipped ??= []).push(c.tile);
        }
      }
      if (flipped) onFlip(f, flipped);
    }
  }
}
