/**
 * Flow field: Dijkstra from one or more goal tiles over the same move rules as
 * A* (8-dir, no corner cutting). Lets many robots heading to one target (e.g.
 * the Core) share a single search: each robot just follows `next[tile]`.
 */

import { TileGrid } from '../grid/tileGrid';
import { DX, DY, SQRT2, endpointOk } from './astar';
import { MinHeap } from './heap';

export class FlowField {
  readonly goals: readonly number[];
  readonly flags: number;
  /** Path cost to the nearest goal; Infinity if unreachable. */
  readonly dist: Float32Array;
  /** Next tile toward the nearest goal; -1 at goals / unreachable tiles. */
  readonly next: Int32Array;

  constructor(goals: readonly number[], flags: number, dist: Float32Array, next: Int32Array) {
    this.goals = goals;
    this.flags = flags;
    this.dist = dist;
    this.next = next;
  }

  reachable(tile: number): boolean {
    return this.dist[tile] !== Infinity;
  }
  nextTile(tile: number): number {
    return this.next[tile];
  }
  /** Full path from `tile` to its goal by following `next` (null if unreachable). */
  pathFrom(tile: number): Int32Array | null {
    if (!this.reachable(tile)) return null;
    const out: number[] = [tile];
    let t = tile;
    while (this.next[t] !== -1) {
      t = this.next[t];
      out.push(t);
    }
    return Int32Array.from(out);
  }
}

export function computeFlowField(grid: TileGrid, walk: Uint8Array, goals: readonly number[], flags: number): FlowField {
  const w = grid.width;
  const h = grid.height;
  const dist = new Float32Array(grid.size).fill(Infinity);
  const next = new Int32Array(grid.size).fill(-1);
  const heap = new MinHeap(1024);
  for (const goal of goals) {
    if (goal < 0 || goal >= grid.size || !endpointOk(grid, walk, goal)) continue;
    dist[goal] = 0;
    heap.push(goal, 0);
  }
  while (heap.size > 0) {
    const cur = heap.pop();
    const dc = dist[cur];
    const cx = cur % w;
    const cy = (cur / w) | 0;
    for (let d = 0; d < 8; d++) {
      const nx = cx + DX[d];
      const ny = cy + DY[d];
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const nb = ny * w + nx;
      if (walk[nb] !== 1) continue;
      let cost = 1;
      if (d >= 4) {
        if (walk[cy * w + nx] !== 1 || walk[ny * w + cx] !== 1) continue;
        cost = SQRT2;
      }
      const nd = dc + cost;
      if (nd < dist[nb] - 1e-6) {
        dist[nb] = nd;
        next[nb] = cur;
        heap.push(nb, nd);
      }
    }
  }
  return new FlowField(goals, flags, dist, next);
}
