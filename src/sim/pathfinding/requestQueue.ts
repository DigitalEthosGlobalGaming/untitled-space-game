/**
 * Throttled path requests: robots enqueue, the sim drains a capped number per
 * tick (and optionally stops when a ms budget runs out). One pending request
 * per requester; re-requesting replaces it but keeps its queue position.
 */

import type { PathResult } from './astar';
import type { Pathfinder } from './pathfinder';

export interface PathRequest {
  /** Who asked (robot entity id). */
  requesterId: number;
  start: number;
  goal: number;
  flags?: number;
}

export interface PathResponse {
  requesterId: number;
  start: number;
  goal: number;
  flags: number;
  path: PathResult | null;
}

export interface PathRequestQueueOptions {
  /** Max requests solved per `process()` call. Default 32. */
  maxPerTick?: number;
  /** Optional time budget per `process()` (ms). Needs `now`. At least one request is always solved. */
  budgetMs?: number;
  /** Clock for the budget (e.g. `() => performance.now()`). Injected to stay deterministic in tests. */
  now?: () => number;
  /**
   * Use the pathfinder's path cache (default true). A cached path stays valid after unrelated
   * grid edits but may differ from what a fresh search would return now, so sims that must
   * replay identically after a save/load (where the cache starts empty) pass false.
   */
  cached?: boolean;
}

export class PathRequestQueue {
  readonly pathfinder: Pathfinder;
  maxPerTick: number;
  budgetMs: number | undefined;
  private readonly now: (() => number) | undefined;
  private readonly cached: boolean;
  private pending = new Map<number, PathRequest>();

  constructor(pathfinder: Pathfinder, opts: PathRequestQueueOptions = {}) {
    this.pathfinder = pathfinder;
    this.maxPerTick = opts.maxPerTick ?? 32;
    this.budgetMs = opts.budgetMs;
    this.now = opts.now;
    this.cached = opts.cached ?? true;
  }

  request(req: PathRequest): void {
    this.pending.set(req.requesterId, req);
  }
  cancel(requesterId: number): void {
    this.pending.delete(requesterId);
  }
  isPending(requesterId: number): boolean {
    return this.pending.has(requesterId);
  }
  get size(): number {
    return this.pending.size;
  }

  /** Solve up to `maxPerTick` requests (FIFO). Returns responses in solve order. */
  process(): PathResponse[] {
    const out: PathResponse[] = [];
    if (this.pending.size === 0) return out;
    const useBudget = this.budgetMs !== undefined && this.now !== undefined;
    const t0 = useBudget ? this.now!() : 0;
    for (const [id, req] of this.pending) {
      if (out.length >= this.maxPerTick) break;
      if (useBudget && out.length > 0 && this.now!() - t0 >= this.budgetMs!) break;
      this.pending.delete(id);
      const flags = req.flags ?? 0;
      out.push({
        requesterId: id,
        start: req.start,
        goal: req.goal,
        flags,
        path: this.cached
          ? this.pathfinder.findPath(req.start, req.goal, flags)
          : this.pathfinder.findPathUncached(req.start, req.goal, flags),
      });
    }
    return out;
  }

  /** Pending requests in queue order (JSON-safe; for saves). */
  getState(): PathRequest[] {
    return [...this.pending.values()].map((r) => ({ ...r }));
  }

  setState(reqs: readonly PathRequest[]): void {
    this.pending = new Map(reqs.map((r) => [r.requesterId, { ...r }]));
  }
}
