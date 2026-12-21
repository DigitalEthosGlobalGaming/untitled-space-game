/**
 * Time-sliced AI work ("thinking": planning, job selection, path requests).
 *
 * Agents are identified by (kind, id). Each kind registers a think function.
 * Requests are de-duplicated and processed round-robin (FIFO) each tick until
 * the time budget runs out. At least `minPerTick` requests are processed per
 * tick so progress is guaranteed even on slow machines.
 *
 * Determinism note: a wall-clock budget makes *when* an agent thinks depend on
 * machine speed. That is fine for a host-authoritative sim; for strict
 * determinism (replays, lockstep tests) set `maxPerTick` and a `now` that
 * never advances, or use `budgetMs: Infinity` with `maxPerTick`.
 */

import type { EventBus, EventType } from './events';

export type ThinkFn = (agentId: number, tick: number) => void;

export interface ThinkSchedulerOptions {
  /** Time budget per tick in ms. Default 3. */
  budgetMs?: number;
  /** Hard cap of requests processed per tick. Default Infinity. */
  maxPerTick?: number;
  /** Minimum requests processed per tick regardless of budget. Default 1. */
  minPerTick?: number;
  /** Injectable clock in ms. Default performance.now(). */
  now?: () => number;
}

export interface ThinkSchedulerState {
  queue: string[];
  intervals: { key: string; every: number; next: number }[];
}

export interface ThinkTickStats {
  processed: number;
  remaining: number;
  elapsedMs: number;
}

const keyOf = (kind: string, id: number): string => `${kind}:${id}`;

function parseKey(key: string): [string, number] {
  const i = key.lastIndexOf(':');
  return [key.slice(0, i), Number(key.slice(i + 1))];
}

export class ThinkScheduler {
  budgetMs: number;
  maxPerTick: number;
  minPerTick: number;
  private readonly now: () => number;
  private readonly handlers = new Map<string, ThinkFn>();
  /** Insertion-ordered set doubles as a FIFO queue with O(1) dedupe. */
  private queue = new Set<string>();
  private intervals = new Map<string, { every: number; next: number }>();
  /** tick -> keys due on that tick. */
  private due = new Map<number, string[]>();
  lastStats: ThinkTickStats = { processed: 0, remaining: 0, elapsedMs: 0 };

  constructor(opts: ThinkSchedulerOptions = {}) {
    this.budgetMs = opts.budgetMs ?? 3;
    this.maxPerTick = opts.maxPerTick ?? Infinity;
    this.minPerTick = opts.minPerTick ?? 1;
    this.now =
      opts.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  }

  /** Register the think function for an agent kind (e.g. 'hauler'). */
  register(kind: string, fn: ThinkFn): void {
    if (this.handlers.has(kind)) throw new Error(`ThinkScheduler: kind '${kind}' already registered`);
    this.handlers.set(kind, fn);
  }

  /** Request a think on demand. No-op if already queued. */
  request(kind: string, agentId: number): void {
    this.queue.add(keyOf(kind, agentId));
  }

  isQueued(kind: string, agentId: number): boolean {
    return this.queue.has(keyOf(kind, agentId));
  }

  /**
   * Re-plan an agent every `everyTicks` ticks starting at `fromTick`.
   * Pass everyTicks <= 0 to clear.
   */
  setInterval(kind: string, agentId: number, everyTicks: number, fromTick: number): void {
    const key = keyOf(kind, agentId);
    if (everyTicks <= 0) {
      this.intervals.delete(key);
      return;
    }
    const next = fromTick + everyTicks;
    this.intervals.set(key, { every: everyTicks, next });
    this.addDue(next, key);
  }

  /** Forget an agent entirely (e.g. on despawn). */
  cancel(kind: string, agentId: number): void {
    const key = keyOf(kind, agentId);
    this.queue.delete(key);
    this.intervals.delete(key);
  }

  /**
   * Request thinks whenever an event fires. `select` maps the payload to the
   * agents to wake. Returns an unsubscribe fn.
   */
  requestOnEvent<M extends object, K extends EventType<M>>(
    bus: EventBus<M>,
    type: K,
    select: (payload: M[K]) => Iterable<readonly [kind: string, agentId: number]>,
  ): () => void {
    return bus.on(type, (payload) => {
      for (const [kind, id] of select(payload)) this.request(kind, id);
    });
  }

  get queued(): number {
    return this.queue.size;
  }

  /** Process due intervals and as many queued thinks as the budget allows. */
  update(tick: number): ThinkTickStats {
    const dueKeys = this.due.get(tick);
    if (dueKeys) {
      this.due.delete(tick);
      for (const key of dueKeys) {
        const iv = this.intervals.get(key);
        if (!iv || iv.next !== tick) continue; // stale entry
        this.queue.add(key);
        iv.next = tick + iv.every;
        this.addDue(iv.next, key);
      }
    }

    const start = this.now();
    let processed = 0;
    for (const key of this.queue) {
      if (processed >= this.maxPerTick) break;
      if (processed >= this.minPerTick && this.now() - start >= this.budgetMs) break;
      this.queue.delete(key);
      const [kind, id] = parseKey(key);
      const fn = this.handlers.get(kind);
      if (fn) fn(id, tick);
      processed++;
    }
    this.lastStats = { processed, remaining: this.queue.size, elapsedMs: this.now() - start };
    return this.lastStats;
  }

  /**
   * Intervals are listed in the order they will fire (tick, then position within the tick), so a
   * scheduler restored from this state thinks in exactly the same order as the original.
   */
  getState(): ThinkSchedulerState {
    const intervals: ThinkSchedulerState['intervals'] = [];
    const seen = new Set<string>();
    for (const tick of [...this.due.keys()].sort((a, b) => a - b)) {
      for (const key of this.due.get(tick)!) {
        const iv = this.intervals.get(key);
        if (!iv || iv.next !== tick || seen.has(key)) continue; // stale entry
        seen.add(key);
        intervals.push({ key, every: iv.every, next: iv.next });
      }
    }
    return { queue: [...this.queue], intervals };
  }

  setState(state: ThinkSchedulerState): void {
    this.queue = new Set(state.queue);
    this.intervals = new Map();
    this.due = new Map();
    for (const iv of state.intervals) {
      this.intervals.set(iv.key, { every: iv.every, next: iv.next });
      this.addDue(iv.next, iv.key);
    }
  }

  private addDue(tick: number, key: string): void {
    let list = this.due.get(tick);
    if (!list) {
      list = [];
      this.due.set(tick, list);
    }
    list.push(key);
  }
}
