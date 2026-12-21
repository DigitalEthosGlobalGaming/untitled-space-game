/**
 * QuotaSystem (T119): the parent asks for a steady rate of one item at the Core. Quotas are content
 * (`registry.quotas`), run in definition order, one at a time, beside the tests.
 *
 * What counts: units that are new to the station and reach the Core. Either the Core's own beam
 * caught them, or a drone brought them from the collector or machine that made them. Each produced
 * unit is credited to its building once (`fresh`) and the credit is spent when a drone hands the
 * unit over anywhere, so refunds, piles, crates, returned machine inputs and items carried out and
 * back in never count, whatever route they take. Recycled scrap doesn't count either (it is the
 * same matter again).
 *
 * Rate = arrivals over a sliding window. While it is at or above the target, progress fills in real
 * time; below it, progress drains slowly. There is no failing.
 *
 * Sim-only: everything it needs from the game goes through `QuotaHost`.
 */
import type { EventBus, SimEventMap } from '../../core/events';
import type { ContentRegistry } from '../../content/registry';
import type { ItemQty, QuotaDef } from '../../content/types';

declare module '../../core/events' {
  interface SimEventMap {
    /** The parent asked for a new rate. */
    'quota.started': { id: string; item: string; perMinute: number; holdSeconds: number };
    /** The rate was kept up long enough; the reward is applied. */
    'quota.completed': { id: string; item: string };
  }
}

export interface QuotaTuning {
  enabled: boolean;
  /** Seconds of arrivals the rate is measured over. */
  windowSeconds: number;
  /** Progress lost per second below the target rate, as a fraction of a second. */
  falloff: number;
  /** Pause between quotas. */
  nextDelayTicks: number;
  /** Quiet kept around a test's start or pass before a quota may start. */
  clearOfTestTicks: number;
}

export interface QuotaHost {
  isTestPassed(test: string): boolean;
  isResearched(node: string): boolean;
  /** Tick a test last started or passed (-Infinity: never). */
  lastTestTick(): number;
  /** Apply the reward (and raise the station level). */
  complete(def: QuotaDef): void;
}

/** The active quota as the UI shows it. */
export interface ActiveQuota {
  id: string;
  item: string;
  /** Measured units a minute. */
  rate: number;
  target: number;
  /** 0..1 of the time to keep it up. */
  progress: number;
  /** The rate is high enough right now. */
  met: boolean;
}

export interface QuotaState {
  active: { id: string; held: number } | null;
  nextTick: number;
  done: string[];
  /** Counted arrivals of the active item inside the window: [tick, units]. */
  arrivals: [number, number][];
  /** Building -> item -> produced units no drone has handed over yet. */
  fresh: [number, Record<string, number>][];
}

export class QuotaSystem {
  readonly tuning: QuotaTuning;
  private readonly registry: ContentRegistry;
  private readonly bus: EventBus<SimEventMap>;
  private readonly host: QuotaHost;
  private readonly dt: number;

  private cur: QuotaState['active'] = null;
  private nextTick = 0;
  private done: string[] = [];
  private arrivals: [number, number][] = [];
  private readonly fresh = new Map<number, Record<string, number>>();
  private tick = 0;

  constructor(opts: { registry: ContentRegistry; events: EventBus<SimEventMap>; host: QuotaHost; tuning: QuotaTuning; dt: number }) {
    this.registry = opts.registry;
    this.bus = opts.events;
    this.host = opts.host;
    this.tuning = opts.tuning;
    this.dt = opts.dt;
  }

  // ------------------------------------------------------------------ queries

  active(): ActiveQuota | null {
    const def = this.def();
    if (!def || !this.cur) return null;
    const rate = this.rate();
    return { id: def.id, item: def.item, rate, target: def.perMinute, progress: Math.min(1, this.cur.held / def.holdSeconds), met: rate >= def.perMinute };
  }

  /** Item the active quota asks for. */
  get item(): string | null {
    return this.def()?.item ?? null;
  }

  /** Quotas met, oldest first. */
  completed(): readonly string[] {
    return this.done;
  }

  /** Units a minute over the window. */
  rate(): number {
    let n = 0;
    for (const [, qty] of this.arrivals) n += qty;
    return (n * 60) / this.tuning.windowSeconds;
  }

  private def(): QuotaDef | undefined {
    return this.cur ? this.registry.quotas.tryGet(this.cur.id) : undefined;
  }

  // ------------------------------------------------------------------ inputs

  /** The Core's own beam caught these. */
  onCoreCatch(items: readonly ItemQty[]): void {
    for (const i of items) this.arrive(i.item, i.qty);
  }

  /** A collector caught or a machine made these; they wait in its output. */
  onProduced(building: number, items: readonly ItemQty[]): void {
    let f = this.fresh.get(building);
    if (!f) this.fresh.set(building, (f = {}));
    for (const i of items) if (i.qty > 0) f[i.item] = (f[i.item] ?? 0) + i.qty;
  }

  /** A drone handed over units it took from `building`'s output. */
  onDelivered(building: number, item: string, qty: number, toCore: boolean): void {
    const f = this.fresh.get(building);
    const n = Math.min(qty, f?.[item] ?? 0);
    if (!f || n <= 0) return;
    f[item]! -= n;
    if (f[item]! <= 0) delete f[item];
    if (toCore) this.arrive(item, n);
  }

  /** Entity ids are reused: forget a removed building. */
  onRemoved(building: number): void {
    this.fresh.delete(building);
  }

  private arrive(item: string, qty: number): void {
    if (qty <= 0 || item !== this.item) return;
    const last = this.arrivals.at(-1);
    if (last && last[0] === this.tick) last[1] += qty;
    else this.arrivals.push([this.tick, qty]);
  }

  // ------------------------------------------------------------------ tick

  update(tick: number): void {
    this.tick = tick;
    if (!this.tuning.enabled) return;
    if (this.cur && !this.def()) this.cur = null; // content removed the quota
    if (!this.cur) {
      this.tryStart(tick);
      return;
    }
    const def = this.def()!;
    const oldest = tick - Math.round(this.tuning.windowSeconds / this.dt);
    while (this.arrivals.length > 0 && this.arrivals[0]![0] <= oldest) this.arrivals.shift();
    const step = this.rate() >= def.perMinute ? this.dt : -this.dt * this.tuning.falloff;
    this.cur.held = Math.max(0, this.cur.held + step);
    if (this.cur.held < def.holdSeconds) return;
    this.cur = null;
    this.arrivals = [];
    this.done.push(def.id);
    this.nextTick = tick + this.tuning.nextDelayTicks;
    this.bus.emit('quota.completed', { id: def.id, item: def.item });
    this.host.complete(def);
  }

  private tryStart(tick: number): void {
    if (tick < this.nextTick || tick - this.host.lastTestTick() < this.tuning.clearOfTestTicks) return;
    const def = this.registry.quotas.all().find((q) => !this.done.includes(q.id));
    if (!def) return;
    if (def.after?.test !== undefined && !this.host.isTestPassed(def.after.test)) return;
    if (def.after?.research !== undefined && !this.host.isResearched(def.after.research)) return;
    this.cur = { id: def.id, held: 0 };
    this.arrivals = [];
    this.bus.emit('quota.started', { id: def.id, item: def.item, perMinute: def.perMinute, holdSeconds: def.holdSeconds });
  }

  // ------------------------------------------------------------------ save

  getState(): QuotaState {
    return {
      active: this.cur ? { ...this.cur } : null,
      nextTick: this.nextTick,
      done: [...this.done],
      arrivals: this.arrivals.map(([t, n]) => [t, n]),
      fresh: [...this.fresh].filter(([, f]) => Object.keys(f).length > 0).map(([eid, f]) => [eid, { ...f }]),
    };
  }

  setState(s: QuotaState): void {
    this.cur = s.active ? { ...s.active } : null;
    this.nextTick = s.nextTick;
    this.done = [...s.done];
    this.arrivals = s.arrivals.map(([t, n]) => [t, n]);
    this.fresh.clear();
    for (const [eid, f] of s.fresh) this.fresh.set(eid, { ...f });
  }
}
