/**
 * Logistics: a request/offer job market that drones pull work from.
 *
 * Demands (what wants items), in delivery precedence:
 *   1. `request` — an input box (construction site, drone fabrication) wants items. By priority.
 *   2. `store`   — a storage crate has space. By crate priority. It pulls from outputs (piles,
 *                  the Core) and from storage of strictly LOWER priority, so items only ever flow
 *                  up the priority ladder (3 -> 7, never 7 -> 3).
 *   Between the two: `coreWants` (a quota, T119). While the parent asks for an item, what collectors
 *                  and machines hold of it goes to the Core before any crate.
 *   3. `dump`    — the Core takes pile items and collector holds into its output (up to its caps) when no crate can.
 *
 * Offers are output boxes (priority -1, below every crate) and storage boxes (their priority).
 * Items in a crate that its filter no longer accepts (filter changed, or set to none) are offered
 * at output priority, so any crate that accepts them pulls them out, else the Core takes them.
 * Requests take from any offer. A drone asks `findJob()`; the first demand (in precedence order)
 * with a usable offer wins, choosing the offer that minimises drone->source->destination distance.
 * For requests the source->requester leg is weighted (`requestSourceWeight`), so the source
 * nearest the requester wins even when the drone stands next to a farther one (B4).
 *
 * Claiming a job reserves the items at the source (`out`) and the space at the destination
 * (`in`), so no two drones chase the same units. Cancelling (drone lost, reassigned, endpoint
 * removed) releases whatever the job still holds. Jobs are plain JSON and saved in a section.
 */
import { hypot } from '../../core/dmath';
import { Building, Position } from '../ecs/components';
import { exists, hasComponent, queryEntities, store } from '../ecs/world';
import {
  available,
  bump,
  capOf,
  getBox,
  Inventory,
  inputNeed,
  itemIds,
  outputSpace,
  OUTPUT_PRIORITY,
  STORAGE_FILTER_NONE,
  storageAccepts,
  storageSpace,
  storageType,
  total,
  type BoxKind,
  type ItemBox,
  type ItemCounts,
} from '../inventory/inventory';
import type { Sim } from '../world';
import { cleanupPile, Pile } from './piles';

declare module '../../core/events' {
  interface SimEventMap {
    /** A stack was thrown away from a building's box ('inventory.discard'). */
    'inventory.discarded': { eid: number; box: BoxKind; item: string; qty: number };
  }
}

declare module '../../net/commands' {
  interface CommandPayloads {
    /** Throw away every unit of `item` in a building's box (no refund). Pickups from it are cancelled. */
    'inventory.discard': { building: number; box: BoxKind; item: string };
  }
}

export type JobKind = 'request' | 'store' | 'dump';

export interface Job {
  id: number;
  kind: JobKind;
  item: string;
  qty: number;
  /** Source entity; -1 when the drone already carries the items (re-homed cargo). */
  from: number;
  fromBox: BoxKind;
  to: number;
  toBox: BoxKind;
  priority: number;
  drone: number;
  /** 'pickup' until the drone holds the items, then 'dropoff'. */
  stage: 'pickup' | 'dropoff';
}

/** An open want, recomputed from the inventories on demand (shown in the debug UI). */
export interface Demand {
  kind: JobKind;
  to: number;
  toBox: BoxKind;
  /** null = any item (empty unfiltered crate, or the Core taking pile items). */
  item: string | null;
  qty: number;
  priority: number;
}

export interface FindJobOptions {
  /** Drone world position. */
  x: number;
  y: number;
  /** Units the drone can carry. */
  capacity: number;
  /** Skip an entity (unreachable for this drone, or recently failed). */
  skip?: (eid: number) => boolean;
}

export interface LogisticsState {
  nextId: number;
  jobs: Job[];
}

/** Where an item sits in the network (see `Logistics.networkTotals`). */
export type NetworkSource = 'core' | 'storage' | 'piles' | 'outputs';

/** Network-wide count of one item, with a breakdown by where it sits. */
export interface NetworkTotal {
  item: string;
  total: number;
  by: Record<NetworkSource, number>;
}

const TIER: Record<JobKind, number> = { request: 0, store: 1, dump: 2 };
/** Precedence of a demand: the Core's quota item (a `dump` for one item) goes ahead of crates. */
const tierOf = (d: Demand): number => (d.kind === 'dump' && d.item !== null ? 0.5 : TIER[d.kind]);

interface Offer {
  eid: number;
  box: BoxKind;
  b: ItemBox;
  priority: number;
  pile: boolean;
  /** Storage only: which items this offer covers (accepted by the crate's filter, or not). */
  items?: 'accepted' | 'evicted';
  x: number;
  y: number;
}

/** Whether an offer may hand out `item`. */
function offers(o: Offer, item: string): boolean {
  if (!o.items) return true;
  return storageAccepts(o.b, item) === (o.items === 'accepted');
}

export interface LogisticsOptions {
  /** Input boxes of these entities raise no requests (e.g. paused construction sites). */
  requestsPaused?: (eid: number) => boolean;
  /** Most units of `item` this building may still request now (e.g. machines leaving a reserve). Default: no limit. */
  requestAllowance?: (eid: number, item: string) => number;
  /** Requests weight the source->requester leg by this (>= 1; 1 = plain drone->source->requester). */
  requestSourceWeight?: number;
  /** Item the Core wants brought from collectors and machines ahead of crates (null = none). */
  coreWants?: () => string | null;
  /**
   * A drone handed over `qty` units of a job (called at once, not through the event bus). `lost` of
   * them didn't fit: a full Core still takes what it asked for (`coreWants`) but can't keep it.
   */
  onDelivered?: (job: Readonly<Job>, qty: number, lost: number) => void;
}

export class Logistics {
  private readonly sim: Sim;
  private readonly coreEid: () => number;
  private readonly requestsPaused: (eid: number) => boolean;
  private readonly requestAllowance: (eid: number, item: string) => number;
  private readonly requestSourceWeight: number;
  private readonly coreWants: () => string | null;
  private readonly onDelivered: ((job: Readonly<Job>, qty: number, lost: number) => void) | undefined;
  private jobs = new Map<number, Job>();
  private nextId = 1;

  constructor(sim: Sim, coreEid: () => number, opts: LogisticsOptions = {}) {
    this.sim = sim;
    this.coreEid = coreEid;
    this.requestsPaused = opts.requestsPaused ?? (() => false);
    this.requestAllowance = opts.requestAllowance ?? (() => Infinity);
    this.requestSourceWeight = opts.requestSourceWeight ?? 1;
    this.coreWants = opts.coreWants ?? (() => null);
    this.onDelivered = opts.onDelivered;
  }

  /** Claimed jobs, by id (for UI/debug). */
  list(): Job[] {
    return [...this.jobs.values()];
  }

  get(id: number): Job | undefined {
    return this.jobs.get(id);
  }

  get size(): number {
    return this.jobs.size;
  }

  // ------------------------------------------------------------------ queries

  /**
   * Items held across the logistics network, per item (sorted by id): every output box (the
   * Core's output, piles of loose items, any building output) and every storage crate. Items
   * promised to a pickup still count (they are still there). Not counted: input boxes (blueprint
   * materials, the Core's drone/research deliveries) and items drones are carrying.
   */
  networkTotals(): NetworkTotal[] {
    const w = this.sim.world;
    const inv = store(w, Inventory);
    const core = this.coreEid();
    const totals = new Map<string, NetworkTotal>();
    const add = (items: ItemCounts, src: NetworkSource) => {
      for (const item in items) {
        const n = items[item]!;
        if (n <= 0) continue;
        let t = totals.get(item);
        if (!t) {
          t = { item, total: 0, by: { core: 0, storage: 0, piles: 0, outputs: 0 } };
          totals.set(item, t);
        }
        t.total += n;
        t.by[src] += n;
      }
    };
    for (const eid of queryEntities(w, [Inventory])) {
      const o = inv.output[eid];
      if (o) add(o.items, eid === core ? 'core' : hasComponent(w, eid, Pile) ? 'piles' : 'outputs');
      const s = inv.storage[eid];
      if (s) add(s.items, 'storage');
    }
    return [...totals.values()].sort((a, b) => (a.item < b.item ? -1 : a.item > b.item ? 1 : 0));
  }

  // ------------------------------------------------------------------ demands & offers

  /** Open demands in precedence order. */
  demands(): Demand[] {
    const w = this.sim.world;
    const inv = store(w, Inventory);
    const out: Demand[] = [];
    for (const eid of queryEntities(w, [Inventory])) {
      const input = inv.input[eid];
      if (input && !this.requestsPaused(eid)) {
        for (const item of Object.keys(input.caps ?? {}).sort()) {
          let need = inputNeed(input, item);
          if (need > 0) need = Math.min(need, this.requestAllowance(eid, item));
          if (need > 0) out.push({ kind: 'request', to: eid, toBox: 'input', item, qty: need, priority: input.priority });
        }
      }
      const st = inv.storage[eid];
      if (st && st.filter !== STORAGE_FILTER_NONE) {
        const space = (st.capacity ?? 0) - total(st.items) - total(st.in);
        if (space > 0) out.push({ kind: 'store', to: eid, toBox: 'storage', item: storageType(st), qty: space, priority: st.priority });
      }
    }
    const core = this.coreEid();
    if (core >= 0 && getBox(w, core, 'output')) {
      out.push({ kind: 'dump', to: core, toBox: 'output', item: null, qty: Infinity, priority: -2 });
      const want = this.coreWants();
      if (want !== null) out.push({ kind: 'dump', to: core, toBox: 'output', item: want, qty: Infinity, priority: -2 });
    }
    out.sort((a, b) => tierOf(a) - tierOf(b) || b.priority - a.priority || a.to - b.to || cmp(a.item, b.item));
    return out;
  }

  private offers(): Offer[] {
    const w = this.sim.world;
    const inv = store(w, Inventory);
    const pos = store(w, Position);
    const out: Offer[] = [];
    for (const eid of queryEntities(w, [Inventory, Position])) {
      const x = pos.x[eid]!;
      const y = pos.y[eid]!;
      const o = inv.output[eid];
      if (o && total(o.items) > 0) out.push({ eid, box: 'output', b: o, priority: o.priority, pile: hasComponent(w, eid, Pile), x, y });
      const s = inv.storage[eid];
      if (s && total(s.items) > 0) {
        const ids = itemIds(s.items);
        if (ids.some((i) => storageAccepts(s, i)))
          out.push({ eid, box: 'storage', b: s, priority: s.priority, pile: false, items: 'accepted', x, y });
        if (ids.some((i) => !storageAccepts(s, i)))
          out.push({ eid, box: 'storage', b: s, priority: OUTPUT_PRIORITY, pile: false, items: 'evicted', x, y });
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ matching

  /** Claim the best job for a drone, or null if there is nothing it can do. */
  findJob(drone: number, opts: FindJobOptions): Job | null {
    const demands = this.demands();
    if (demands.length === 0) return null;
    const offers = this.offers();
    if (offers.length === 0) return null;
    const w = this.sim.world;
    const pos = store(w, Position);
    const skip = opts.skip;
    for (const d of demands) {
      if (skip?.(d.to)) continue;
      const dx = pos.x[d.to]!;
      const dy = pos.y[d.to]!;
      const dest = getBox(w, d.to, d.toBox)!;
      const legWeight = d.kind === 'request' ? this.requestSourceWeight : 1;
      let best: Offer | null = null;
      let bestItem = '';
      let bestCost = Infinity;
      for (const o of offers) {
        if (o.eid === d.to) continue;
        if (d.kind === 'store' && !(o.priority < d.priority)) continue;
        // Piles, evicted crate items and collector holds (outputs with a total capacity) may go to the Core.
        if (d.kind === 'dump' && !o.pile && o.items !== 'evicted' && !(o.box === 'output' && o.b.capacity !== undefined)) continue;
        if (d.kind === 'dump' && d.item !== null && (o.pile || o.box !== 'output')) continue;
        const item = this.pickItem(o, d, dest);
        if (!item) continue;
        const cost = hypot(o.x - opts.x, o.y - opts.y) + legWeight * hypot(dx - o.x, dy - o.y);
        if (cost >= bestCost || skip?.(o.eid)) continue;
        best = o;
        bestItem = item;
        bestCost = cost;
      }
      if (!best) continue;
      const qty = Math.min(available(best.b, bestItem), this.room(d, dest, bestItem), opts.capacity);
      if (qty <= 0) continue;
      return this.claim({
        id: 0,
        kind: d.kind,
        item: bestItem,
        qty,
        from: best.eid,
        fromBox: best.box,
        to: d.to,
        toBox: d.toBox,
        priority: d.priority,
        drone,
        stage: 'pickup',
      });
    }
    return null;
  }

  /**
   * A destination for items a drone already carries (its job was cancelled mid-delivery).
   * Same precedence as findJob. Returns a claimed 'dropoff' job, or null.
   */
  findSink(drone: number, item: string, qty: number, opts: Omit<FindJobOptions, 'capacity'>): Job | null {
    const w = this.sim.world;
    const pos = store(w, Position);
    let best: Demand | null = null;
    let bestTier = Infinity;
    let bestPrio = -Infinity;
    let bestCost = Infinity;
    for (const d of this.demands()) {
      if (d.kind === 'dump' || opts.skip?.(d.to)) continue;
      if (d.item !== null && d.item !== item) continue;
      const dest = getBox(w, d.to, d.toBox)!;
      if (this.room(d, dest, item) <= 0) continue;
      const cost = hypot(pos.x[d.to]! - opts.x, pos.y[d.to]! - opts.y);
      const tier = TIER[d.kind];
      if (tier > bestTier || (tier === bestTier && (d.priority < bestPrio || (d.priority === bestPrio && cost >= bestCost)))) continue;
      best = d;
      bestTier = tier;
      bestPrio = d.priority;
      bestCost = cost;
    }
    // Last resort: the Core's output (up to its caps).
    if (!best) {
      const core = this.coreEid();
      const box = core >= 0 ? getBox(w, core, 'output') : undefined;
      if (!box || outputSpace(box, item) <= 0 || opts.skip?.(core)) return null;
      best = { kind: 'dump', to: core, toBox: 'output', item, qty: outputSpace(box, item), priority: -2 };
    }
    const dest = getBox(w, best.to, best.toBox)!;
    const n = Math.min(qty, this.room(best, dest, item));
    if (n <= 0) return null;
    return this.claim({
      id: 0,
      kind: best.kind,
      item,
      qty: n,
      from: -1,
      fromBox: 'output',
      to: best.to,
      toBox: best.toBox,
      priority: best.priority,
      drone,
      stage: 'dropoff',
    });
  }

  /** Which item an offer can contribute to a demand ('' = none). */
  private pickItem(o: Offer, d: Demand, dest: ItemBox): string {
    const src = o.b;
    if (d.item !== null) return available(src, d.item) > 0 && offers(o, d.item) ? d.item : '';
    for (const item of itemIds(src.items)) {
      if (available(src, item) <= 0 || !offers(o, item)) continue;
      if (d.kind === 'dump' ? outputSpace(dest, item) > 0 : storageSpace(dest, item) > 0) return item;
    }
    return '';
  }

  /** Units of `item` the destination can still take for this demand. */
  private room(d: Demand, dest: ItemBox, item: string): number {
    switch (d.toBox) {
      case 'input':
        return inputNeed(dest, item);
      case 'storage':
        return storageSpace(dest, item);
      case 'output':
        // The item the Core asked for by name is taken even when the Core is full of it.
        return d.kind === 'dump' && d.item !== null && d.item === this.coreWants() ? Infinity : outputSpace(dest, item);
    }
  }

  private claim(job: Job): Job {
    job.id = this.nextId++;
    const w = this.sim.world;
    if (job.stage === 'pickup') {
      const src = getBox(w, job.from, job.fromBox);
      if (src) bump(src.out, job.item, job.qty);
    }
    const dst = getBox(w, job.to, job.toBox);
    if (dst) bump(dst.in, job.item, job.qty);
    this.jobs.set(job.id, job);
    return job;
  }

  // ------------------------------------------------------------------ execution

  /**
   * The drone reached the source: move items out of it. Returns the units taken (the job shrinks
   * to match; 0 cancels it).
   */
  pickup(jobId: number): number {
    const job = this.jobs.get(jobId);
    if (!job || job.stage !== 'pickup') return 0;
    const w = this.sim.world;
    const src = getBox(w, job.from, job.fromBox);
    let taken = 0;
    if (src) {
      bump(src.out, job.item, -job.qty);
      taken = Math.min(job.qty, src.items[job.item] ?? 0);
      if (taken > 0) bump(src.items, job.item, -taken);
    }
    if (taken < job.qty) {
      const dst = getBox(w, job.to, job.toBox);
      if (dst) bump(dst.in, job.item, -(job.qty - taken));
      job.qty = taken;
    }
    if (taken === 0) this.jobs.delete(jobId);
    else job.stage = 'dropoff';
    // After the stage change, so an emptied pile's despawn does not cancel this job.
    if (job.from >= 0) cleanupPile(this.sim, job.from);
    return taken;
  }

  /** The drone reached the destination: hand over the items. Returns units NOT accepted. */
  deliver(jobId: number): number {
    const job = this.jobs.get(jobId);
    if (!job || job.stage !== 'dropoff') return job?.qty ?? 0;
    this.jobs.delete(jobId);
    const dst = getBox(this.sim.world, job.to, job.toBox);
    if (!dst) return job.qty;
    bump(dst.in, job.item, -job.qty);
    let n = job.qty;
    if (job.toBox === 'output') n = Math.min(n, Math.max(0, capOf(dst, job.item) - (dst.items[job.item] ?? 0)));
    if (n > 0) bump(dst.items, job.item, n);
    const wanted = job.kind === 'dump' && job.to === this.coreEid() && job.fromBox === 'output' && job.from >= 0 && job.item === this.coreWants();
    const lost = wanted ? job.qty - n : 0;
    if (n + lost > 0) this.onDelivered?.(job, n + lost, lost);
    return job.qty - n - lost;
  }

  /** Cancel a job and release its reservations. Returns the job (the caller handles cargo). */
  cancel(jobId: number): Job | undefined {
    const job = this.jobs.get(jobId);
    if (!job) return undefined;
    this.jobs.delete(jobId);
    const w = this.sim.world;
    if (job.stage === 'pickup' && job.from >= 0) {
      const src = getBox(w, job.from, job.fromBox);
      if (src) bump(src.out, job.item, -job.qty);
    }
    const dst = getBox(w, job.to, job.toBox);
    if (dst) bump(dst.in, job.item, -job.qty);
    if (job.from >= 0 && exists(w, job.from)) cleanupPile(this.sim, job.from);
    return job;
  }

  /** Cancel every job delivering to `eid` (drones notice and re-home their cargo). Returns how many. */
  cancelJobsTo(eid: number): number {
    let n = 0;
    for (const job of [...this.jobs.values()].sort((a, b) => a.id - b.id)) {
      if (job.to !== eid) continue;
      this.cancel(job.id);
      n++;
    }
    return n;
  }

  /** An entity is about to despawn: drop every job that touches it (drones notice and re-plan). */
  onEntityRemoved(eid: number): void {
    for (const job of this.jobs.values()) {
      if (job.drone === eid || job.to === eid || (job.from === eid && job.stage === 'pickup')) this.cancel(job.id);
    }
  }

  /**
   * Throw away a building's whole stack of `item` in one box. Pickup jobs from that stack are
   * cancelled first (their drones notice the job is gone and pick new work), so nobody hauls
   * phantom items; deliveries already heading in still land. Returns the units discarded, or an
   * error string.
   */
  discard(eid: number, kind: BoxKind, item: string): number | string {
    const w = this.sim.world;
    if (!exists(w, eid) || !hasComponent(w, eid, Building)) return 'not a building';
    const box = getBox(w, eid, kind);
    const qty = box?.items[item] ?? 0;
    if (!box || qty <= 0) return 'nothing to discard';
    for (const job of [...this.jobs.values()].sort((a, b) => a.id - b.id)) {
      if (job.stage === 'pickup' && job.from === eid && job.fromBox === kind && job.item === item) this.cancel(job.id);
    }
    delete box.items[item];
    delete box.out[item];
    this.sim.events.emit('inventory.discarded', { eid, box: kind, item, qty });
    return qty;
  }

  registerCommands(): void {
    this.sim.commands.register('inventory.discard', (d) => {
      if (d.box !== 'output' && d.box !== 'input' && d.box !== 'storage') return 'bad box';
      const r = this.discard(d.building, d.box, d.item);
      return typeof r === 'string' ? r : undefined;
    });
  }

  // ------------------------------------------------------------------ save

  getState(): LogisticsState {
    return { nextId: this.nextId, jobs: [...this.jobs.values()].sort((a, b) => a.id - b.id).map((j) => ({ ...j })) };
  }

  setState(s: LogisticsState): void {
    this.nextId = s.nextId;
    this.jobs = new Map(s.jobs.map((j) => [j.id, { ...j }]));
  }
}

function cmp(a: string | null, b: string | null): number {
  const x = a ?? '';
  const y = b ?? '';
  return x < y ? -1 : x > y ? 1 : 0;
}
