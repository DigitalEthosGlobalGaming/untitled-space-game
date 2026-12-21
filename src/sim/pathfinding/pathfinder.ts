/**
 * Pathfinder facade: walkability masks + A* + path cache + flow-field cache,
 * all kept in sync with the TileGrid lazily (on the next query after a change).
 *
 * Cache invalidation: when tiles flip walkability for a flag set, cached paths
 * with that flag set are dropped if a flipped tile lies within their bounding
 * box (expanded by `invalidateMargin`). Cached failures are dropped on any flip
 * of that flag set. Flow fields are dropped on any flip of their flag set.
 */

import { TileGrid } from '../grid/tileGrid';
import { AStar, type AStarOptions, DX, DY, type PathResult } from './astar';
import { FlowField, computeFlowField } from './flowField';
import { MAX_PATH_FLAGS, WalkabilityCache } from './walkability';

export interface PathfinderOptions {
  /** Max cached paths (oldest evicted first). Default 4096. */
  maxCacheEntries?: number;
  /** Bounding-box margin (tiles) for invalidation. Default 2. */
  invalidateMargin?: number;
  /** Max cached flow fields. Default 16. */
  maxFlowFields?: number;
  /** Extra A* cost (orthogonal steps) for entering an airlock tile. Default 0. */
  airlockCost?: number;
}

interface CacheEntry {
  flags: number;
  result: PathResult | null;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface PathfinderStats {
  hits: number;
  misses: number;
  invalidated: number;
}

export class Pathfinder {
  readonly grid: TileGrid;
  readonly walk: WalkabilityCache;
  readonly astar: AStar;
  readonly stats: PathfinderStats = { hits: 0, misses: 0, invalidated: 0 };
  private readonly cache = new Map<number, CacheEntry>();
  private readonly flowFields = new Map<string, FlowField>();
  private readonly maxEntries: number;
  private readonly margin: number;
  private readonly maxFlowFields: number;
  /** Connected-component labels per flag set (8-connected, no corner cutting); rebuilt lazily. */
  private readonly components: (Int32Array | undefined)[] = Array.from({ length: MAX_PATH_FLAGS });

  constructor(grid: TileGrid, opts: PathfinderOptions = {}) {
    this.grid = grid;
    this.walk = new WalkabilityCache(grid);
    this.astar = new AStar(grid.width, grid.height);
    this.astar.airlockCost = Math.max(0, opts.airlockCost ?? 0);
    this.maxEntries = opts.maxCacheEntries ?? 4096;
    this.margin = opts.invalidateMargin ?? 2;
    this.maxFlowFields = opts.maxFlowFields ?? 16;
  }

  /** Cached A* from `start` to `goal` (tile indices). Null if unreachable. */
  findPath(start: number, goal: number, flags = 0, opts?: AStarOptions): PathResult | null {
    this.sync();
    const key = (start * this.grid.size + goal) * MAX_PATH_FLAGS + flags;
    const hit = this.cache.get(key);
    if (hit) {
      this.stats.hits++;
      return hit.result;
    }
    this.stats.misses++;
    if (!this.mayConnect(start, goal, flags)) {
      this.store(key, flags, start, goal, null);
      return null;
    }
    const result = this.astar.findPath(this.grid, this.walk.get(flags), start, goal, opts);
    // Don't cache failures caused by an expansion cap: they aren't facts about the grid.
    if (result === null && opts?.maxExpansions !== undefined) return null;
    this.store(key, flags, start, goal, result);
    return result;
  }

  /** Uncached search (still uses synced walkability). */
  findPathUncached(start: number, goal: number, flags = 0, opts?: AStarOptions): PathResult | null {
    this.sync();
    return this.astar.findPath(this.grid, this.walk.get(flags), start, goal, opts);
  }

  /** Shared flow field toward `goals` (e.g. all Core-adjacent tiles). Cached until walkability changes. */
  getFlowField(goals: readonly number[], flags = 0): FlowField {
    this.sync();
    const key = flags + ':' + goals.join(',');
    let ff = this.flowFields.get(key);
    if (!ff) {
      ff = computeFlowField(this.grid, this.walk.get(flags), goals.slice(), flags);
      if (this.flowFields.size >= this.maxFlowFields) {
        const oldest = this.flowFields.keys().next().value;
        if (oldest !== undefined) this.flowFields.delete(oldest);
      }
      this.flowFields.set(key, ff);
    }
    return ff;
  }

  get cacheSize(): number {
    return this.cache.size;
  }

  clearCache(): void {
    this.cache.clear();
    this.flowFields.clear();
  }

  /** Apply grid changes to walkability masks and caches. Called automatically by queries. */
  sync(): void {
    this.walk.sync((flags, tiles) => this.invalidate(flags, tiles));
  }

  /**
   * Fast reject: false only if both endpoints are walkable and lie in different
   * components (endpoints on buildings fall through to A*).
   */
  mayConnect(start: number, goal: number, flags = 0): boolean {
    this.sync();
    const walk = this.walk.get(flags);
    if (walk[start] !== 1 || walk[goal] !== 1) return true;
    let comp = this.components[flags];
    if (!comp) comp = this.components[flags] = labelComponents(this.grid.width, this.grid.height, walk);
    return comp[start] === comp[goal];
  }

  /** Connected-component label of a walkable tile (-1 if not walkable). */
  componentOf(tile: number, flags = 0): number {
    this.sync();
    const walk = this.walk.get(flags);
    if (walk[tile] !== 1) return -1;
    let comp = this.components[flags];
    if (!comp) comp = this.components[flags] = labelComponents(this.grid.width, this.grid.height, walk);
    return comp[tile]!;
  }

  private store(key: number, flags: number, start: number, goal: number, result: PathResult | null): void {
    const w = this.grid.width;
    let x0 = Math.min(start % w, goal % w);
    let x1 = Math.max(start % w, goal % w);
    let y0 = Math.min((start / w) | 0, (goal / w) | 0);
    let y1 = Math.max((start / w) | 0, (goal / w) | 0);
    if (result) {
      const t = result.tiles;
      for (let k = 0; k < t.length; k++) {
        const x = t[k] % w;
        const y = (t[k] / w) | 0;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
    if (this.cache.size >= this.maxEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(key, { flags, result, x0, y0, x1, y1 });
  }

  private invalidate(flags: number, tiles: number[] | null): void {
    this.components[flags] = undefined;
    for (const [k, ff] of this.flowFields) if (ff.flags === flags) this.flowFields.delete(k);
    const w = this.grid.width;
    const m = this.margin;
    for (const [key, e] of this.cache) {
      if (e.flags !== flags) continue;
      let drop = tiles === null || e.result === null;
      if (!drop) {
        for (const t of tiles!) {
          const x = t % w;
          const y = (t / w) | 0;
          if (x >= e.x0 - m && x <= e.x1 + m && y >= e.y0 - m && y <= e.y1 + m) {
            drop = true;
            break;
          }
        }
      }
      if (drop) {
        this.cache.delete(key);
        this.stats.invalidated++;
      }
    }
  }
}

function labelComponents(w: number, h: number, walk: Uint8Array): Int32Array {
  const n = w * h;
  const comp = new Int32Array(n).fill(-1);
  const q = new Int32Array(n);
  let label = 0;
  for (let s = 0; s < n; s++) {
    if (walk[s] !== 1 || comp[s] !== -1) continue;
    let head = 0;
    let tail = 0;
    q[tail++] = s;
    comp[s] = label;
    while (head < tail) {
      const c = q[head++];
      const cx = c % w;
      const cy = (c / w) | 0;
      for (let d = 0; d < 8; d++) {
        const nx = cx + DX[d];
        const ny = cy + DY[d];
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const nb = ny * w + nx;
        if (walk[nb] !== 1 || comp[nb] !== -1) continue;
        if (d >= 4 && (walk[cy * w + nx] !== 1 || walk[ny * w + cx] !== 1)) continue;
        comp[nb] = label;
        q[tail++] = nb;
      }
    }
    label++;
  }
  return comp;
}
