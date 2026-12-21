/**
 * Item flow (T120): how many units of each item the station gained (caught, smelted, crafted,
 * recycled) and spent (built, researched, crafted, smelted, recycled, burned) lately, and what each
 * machine / collector put out. Only production and consumption are recorded here; hauling, refunds
 * and discards never are (the callers in game/gameStats.ts decide).
 *
 * Counts sit in rings of fixed time buckets, zeroed as they age out, so memory and save size are
 * bounded: `buckets` per item and direction, `rateBuckets` + 1 per building and item.
 *
 * Rates average the last `rateBuckets` finished buckets (so they change once per bucket, not every
 * tick). Early on they divide by the time that has actually passed, but never by less than
 * `minRateSeconds`: one catch in the first seconds doesn't read as a huge rate.
 */

export interface FlowTuning {
  /** Ticks per bucket. */
  bucketTicks: number;
  /** Buckets of history kept per item. */
  buckets: number;
  /** Finished buckets a rate averages over. */
  rateBuckets: number;
  /** A rate never divides by less than this many seconds. */
  minRateSeconds: number;
}

export type FlowKind = 'gained' | 'spent';

export interface ItemRate {
  item: string;
  gained: number;
  spent: number;
}

/** Sparse ring contents: [age in buckets, count, age, count, …], youngest first. */
type Pairs = number[];

export interface FlowState {
  start: number;
  bucket: number;
  items: [item: string, gained: Pairs, spent: Pairs][];
  /** Building, tick it started counting, output per item. */
  sources: [eid: number, since: number, out: [item: string, counts: Pairs][]][];
}

interface Source {
  since: number;
  out: Map<string, Uint32Array>;
}

const TICKS_PER_SECOND = 20;

export class FlowStats {
  readonly tuning: FlowTuning;
  /** Tick recording began (-1: not yet). */
  private start = -1;
  /** Absolute index of the bucket being filled. */
  private bucket = 0;
  private lastTick = -1;
  private readonly items = new Map<string, Record<FlowKind, Uint32Array>>();
  private readonly sources = new Map<number, Source>();

  constructor(tuning: FlowTuning) {
    this.tuning = tuning;
  }

  /** Move to `tick` (call once per tick, before anything is recorded in it). */
  advance(tick: number): void {
    // A jump means a save without this section was loaded: begin afresh.
    if (this.start < 0 || (this.lastTick >= 0 && tick !== this.lastTick + 1)) this.reset(tick);
    this.lastTick = tick;
    const b = Math.floor(tick / this.tuning.bucketTicks);
    while (this.bucket < b) {
      this.bucket++;
      for (const [item, f] of this.items) {
        f.gained[this.bucket % f.gained.length] = 0;
        f.spent[this.bucket % f.spent.length] = 0;
        if (empty(f.gained) && empty(f.spent)) this.items.delete(item);
      }
      for (const s of this.sources.values())
        for (const [item, r] of s.out) {
          r[this.bucket % r.length] = 0;
          if (empty(r)) s.out.delete(item);
        }
    }
  }

  private reset(tick: number): void {
    this.items.clear();
    this.sources.clear();
    this.start = tick;
    this.bucket = Math.floor(tick / this.tuning.bucketTicks);
  }

  record(kind: FlowKind, item: string, qty: number): void {
    if (!(qty > 0)) return;
    let f = this.items.get(item);
    if (!f) {
      const n = this.tuning.buckets;
      this.items.set(item, (f = { gained: new Uint32Array(n), spent: new Uint32Array(n) }));
    }
    f[kind][this.bucket % f[kind].length]! += qty;
  }

  /** Start counting a building's output (its rate divides by the time since now). */
  addSource(eid: number, tick: number): void {
    this.sources.set(eid, { since: tick, out: new Map() });
  }

  removeSource(eid: number): void {
    this.sources.delete(eid);
  }

  /** A building put out (or, for a generator, burned) `qty` of `item`. */
  recordSource(eid: number, item: string, qty: number): void {
    if (!(qty > 0)) return;
    let s = this.sources.get(eid);
    if (!s) this.sources.set(eid, (s = { since: this.start, out: new Map() }));
    let r = s.out.get(item);
    if (!r) s.out.set(item, (r = new Uint32Array(this.tuning.rateBuckets + 1)));
    r[this.bucket % r.length]! += qty;
  }

  // ------------------------------------------------------------------ reads

  /** Units per minute gained and spent of one item. */
  rate(item: string): ItemRate {
    const f = this.items.get(item);
    const m = this.perMinute(this.start);
    return { item, gained: f ? this.recent(f.gained) * m : 0, spent: f ? this.recent(f.spent) * m : 0 };
  }

  /** Items with any flow in the history window, sorted by id. */
  activeItems(): string[] {
    return [...this.items.keys()].sort();
  }

  /** What a building put out per minute, per item (sorted by id; nothing lately = empty). */
  sourceRates(eid: number): { item: string; rate: number }[] {
    const s = this.sources.get(eid);
    if (!s) return [];
    const m = this.perMinute(s.since);
    return [...s.out]
      .map(([item, r]) => ({ item, rate: this.recent(r) * m }))
      .filter((r) => r.rate > 0)
      .sort((a, b) => (a.item < b.item ? -1 : 1));
  }

  /** Raw counts per bucket over the history window, oldest first; the last one is still filling. */
  series(item: string, kind: FlowKind): number[] {
    const n = this.tuning.buckets;
    const r = this.items.get(item)?.[kind];
    return Array.from({ length: n }, (_, i) => (r ? ringAt(r, this.bucket - (n - 1 - i)) : 0));
  }

  /** Absolute index of the bucket being filled (aligns grouped bars). */
  get currentBucket(): number {
    return this.bucket;
  }

  /** Sum of the finished buckets a rate covers. */
  private recent(r: Uint32Array): number {
    let n = 0;
    for (let i = 1; i <= this.tuning.rateBuckets; i++) n += ringAt(r, this.bucket - i);
    return n;
  }

  /** Factor from a `recent` sum to units per minute, for something counted since `since`. */
  private perMinute(since: number): number {
    const { bucketTicks, rateBuckets, minRateSeconds } = this.tuning;
    const end = this.bucket * bucketTicks;
    const from = Math.max(since, (this.bucket - rateBuckets) * bucketTicks);
    return 60 / Math.max(minRateSeconds, (end - from) / TICKS_PER_SECOND);
  }

  // ------------------------------------------------------------------ save

  getState(): FlowState {
    const byKey = <V>(a: [string, V], b: [string, V]) => (a[0] < b[0] ? -1 : 1);
    return {
      start: this.start,
      bucket: this.bucket,
      items: [...this.items].sort(byKey).map(([item, f]) => [item, this.pairs(f.gained), this.pairs(f.spent)]),
      sources: [...this.sources]
        .sort((a, b) => a[0] - b[0])
        .map(([eid, s]) => [eid, s.since, [...s.out].sort(byKey).map(([item, r]): [string, Pairs] => [item, this.pairs(r)])]),
    };
  }

  setState(d: FlowState): void {
    this.items.clear();
    this.sources.clear();
    this.start = d.start;
    this.bucket = d.bucket;
    this.lastTick = -1;
    const ring = (n: number, p: Pairs) => {
      const r = new Uint32Array(n);
      for (let i = 0; i + 1 < p.length; i += 2) if (p[i]! < n && p[i]! <= this.bucket) r[(this.bucket - p[i]!) % n] = p[i + 1]!;
      return r;
    };
    const { buckets, rateBuckets } = this.tuning;
    for (const [item, g, s] of d.items) this.items.set(item, { gained: ring(buckets, g), spent: ring(buckets, s) });
    for (const [eid, since, out] of d.sources)
      this.sources.set(eid, { since, out: new Map(out.map(([item, p]) => [item, ring(rateBuckets + 1, p)])) });
  }

  private pairs(r: Uint32Array): Pairs {
    const out: Pairs = [];
    for (let age = 0; age < r.length; age++) {
      const v = ringAt(r, this.bucket - age);
      if (v > 0) out.push(age, v);
    }
    return out;
  }
}

function ringAt(r: Uint32Array, bucket: number): number {
  return bucket < 0 ? 0 : r[bucket % r.length]!;
}

function empty(r: Uint32Array): boolean {
  return r.every((v) => v === 0);
}
