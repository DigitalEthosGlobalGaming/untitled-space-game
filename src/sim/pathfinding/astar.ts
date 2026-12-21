/**
 * Grid A*: 8-directional, no corner cutting, octile heuristic, binary heap.
 * Scratch arrays are allocated once per grid size and reused via a stamp
 * counter, so a search allocates only its result path.
 */

import { TileGrid, TileKind } from '../grid/tileGrid';
import { MinHeap } from './heap';

export interface PathResult {
  /** Tile indices from start to goal inclusive. */
  tiles: Int32Array;
  /** Path cost (orthogonal step = 1, diagonal = √2). */
  cost: number;
}

export interface AStarOptions {
  /** Stop and fail after expanding this many nodes. Default: unlimited. */
  maxExpansions?: number;
}

export const SQRT2 = Math.SQRT2;
const OCT = SQRT2 - 2;
/** Slightly inflate h to break ties toward the goal (keeps cost within ~1e-6 of optimal). */
const TIE = 1 + 1e-6;

/** Neighbour offsets: 4 orthogonal then 4 diagonal. */
export const DX = [1, -1, 0, 0, 1, 1, -1, -1];
export const DY = [0, 0, 1, -1, 1, -1, 1, -1];

/**
 * Endpoint exemption: start/goal may sit on a tile blocked only by a solid
 * building (robots deliver into machines).
 */
export function endpointOk(grid: TileGrid, walk: Uint8Array, i: number): boolean {
  return walk[i] === 1 || (grid.buildingSolid[i] === 1 && grid.kinds[i] === TileKind.Floor);
}

export class AStar {
  private readonly w: number;
  private readonly h: number;
  private readonly g: Float64Array;
  private readonly parent: Int32Array;
  private readonly seen: Uint32Array;
  private readonly closed: Uint32Array;
  private stamp = 0;
  private readonly heap: MinHeap;
  /** Nodes expanded by the last search (for profiling). */
  lastExpanded = 0;
  /** Extra cost (in orthogonal steps) for entering an airlock tile: drones wait while it cycles. */
  airlockCost = 0;

  constructor(width: number, height: number) {
    this.w = width;
    this.h = height;
    const n = width * height;
    this.g = new Float64Array(n);
    this.parent = new Int32Array(n);
    this.seen = new Uint32Array(n);
    this.closed = new Uint32Array(n);
    this.heap = new MinHeap(1024);
  }

  /**
   * Find a path over `walk` (1 = walkable). `grid` is only used for the
   * building endpoint exemption.
   */
  findPath(grid: TileGrid, walk: Uint8Array, start: number, goal: number, opts: AStarOptions = {}): PathResult | null {
    this.lastExpanded = 0;
    const w = this.w;
    const n = w * this.h;
    if (start < 0 || goal < 0 || start >= n || goal >= n) return null;
    if (!endpointOk(grid, walk, start) || !endpointOk(grid, walk, goal)) return null;
    if (start === goal) return { tiles: Int32Array.of(start), cost: 0 };

    const maxExp = opts.maxExpansions ?? Infinity;
    if (++this.stamp === 0xffffffff) {
      this.seen.fill(0);
      this.closed.fill(0);
      this.stamp = 1;
    }
    const stamp = this.stamp;
    const g = this.g;
    const parent = this.parent;
    const seen = this.seen;
    const closed = this.closed;
    const heap = this.heap;
    heap.clear();

    const gx = goal % w;
    const gy = (goal / w) | 0;
    const hFn = (i: number): number => {
      const dx = Math.abs((i % w) - gx);
      const dy = Math.abs(((i / w) | 0) - gy);
      return (dx + dy + OCT * Math.min(dx, dy)) * TIE;
    };

    g[start] = 0;
    parent[start] = -1;
    seen[start] = stamp;
    heap.push(start, hFn(start));
    let expanded = 0;
    const h = this.h;

    while (heap.size > 0) {
      const cur = heap.pop();
      if (closed[cur] === stamp) continue;
      if (cur === goal) {
        this.lastExpanded = expanded;
        return this.build(goal, g[goal]);
      }
      closed[cur] = stamp;
      if (++expanded > maxExp) break;
      const cx = cur % w;
      const cy = (cur / w) | 0;
      const gc = g[cur];
      for (let d = 0; d < 8; d++) {
        const nx = cx + DX[d];
        const ny = cy + DY[d];
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const nb = ny * w + nx;
        if (walk[nb] !== 1 && nb !== goal) continue;
        if (nb === goal && !endpointOk(grid, walk, nb)) continue;
        let cost = 1;
        if (d >= 4) {
          // no corner cutting: both orthogonal neighbours must be walkable
          if (walk[cy * w + nx] !== 1 || walk[ny * w + cx] !== 1) continue;
          cost = SQRT2;
        }
        if (closed[nb] === stamp) continue;
        if (this.airlockCost > 0 && grid.kinds[nb] === TileKind.Airlock) cost += this.airlockCost;
        const ng = gc + cost;
        if (seen[nb] !== stamp || ng < g[nb] - 1e-9) {
          seen[nb] = stamp;
          g[nb] = ng;
          parent[nb] = cur;
          heap.push(nb, ng + hFn(nb));
        }
      }
    }
    this.lastExpanded = expanded;
    return null;
  }

  private build(goal: number, cost: number): PathResult {
    let len = 0;
    for (let i = goal; i !== -1; i = this.parent[i]) len++;
    const tiles = new Int32Array(len);
    let k = len - 1;
    for (let i = goal; i !== -1; i = this.parent[i]) tiles[k--] = i;
    return { tiles, cost };
  }
}
