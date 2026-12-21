/**
 * Research delivery: the active node's item cost is requested through the Core's input box (the
 * drone system merges `remaining()` into the Core's input caps, so logistics sends drones to
 * deliver it, and the Core feeds it from its own output first). Each tick the Core's input hands
 * what the node still needs over to `research.delivered`; once every cost item is in, the items are
 * consumed and the node completes (unlocks, modifiers, next queued node starts).
 *
 * All state is in `sim.research` (saved with the Sim's core section), except the debug `free` flag.
 */
import type { ItemQty } from '../../content/types';
import { bump, getBox, type ItemCounts } from '../inventory/inventory';
import type { Sim } from '../world';

declare module '../../core/events' {
  interface SimEventMap {
    /** A node's delivered items were consumed; it completes this tick ('research.completed' alone may be free). */
    'research.paid': { node: string; items: ItemQty[] };
  }
}

export interface ResearchCostProgress {
  item: string;
  delivered: number;
  required: number;
}

export interface ActiveResearchProgress {
  node: string;
  items: ResearchCostProgress[];
  /** Delivered units / required units, 0..1. */
  fraction: number;
}

export class ResearchProgress {
  private readonly sim: Sim;
  private readonly coreEid: () => number;
  /**
   * Debug cheat ('debug.freeResearch', set by command so every peer agrees): while on, the active
   * node completes at once at no cost (anything already delivered is refunded). Not saved: a load
   * resets it to off.
   */
  free = false;

  constructor(sim: Sim, coreEid: () => number) {
    this.sim = sim;
    this.coreEid = coreEid;
  }

  /** Items the active node still needs (not yet delivered). Empty when nothing is active. */
  remaining(): ItemCounts {
    const r = this.sim.research;
    const out: ItemCounts = {};
    // Free research asks for nothing (no Core requests, no deliveries).
    if (r.active === null || this.free) return out;
    for (const c of mergeCost(this.cost(r.active))) {
      const need = c.qty - (r.delivered[c.item] ?? 0);
      if (need > 0) out[c.item] = (out[c.item] ?? 0) + need;
    }
    return out;
  }

  /** Delivered / required per cost item of a node (the active node's deliveries, else 0). */
  progressOf(node: string): ActiveResearchProgress {
    const r = this.sim.research;
    const active = r.active === node;
    let got = 0;
    let need = 0;
    const items = mergeCost(this.cost(node)).map((c) => {
      const delivered = active ? Math.min(c.qty, r.delivered[c.item] ?? 0) : r.isUnlocked(node) ? c.qty : 0;
      got += delivered;
      need += c.qty;
      return { item: c.item, delivered, required: c.qty };
    });
    return { node, items, fraction: need > 0 ? got / need : 1 };
  }

  /** The active node's progress, or null. */
  active(): ActiveResearchProgress | null {
    const a = this.sim.research.active;
    return a === null ? null : this.progressOf(a);
  }

  update(): void {
    const sim = this.sim;
    const r = sim.research;
    if (r.active === null) {
      if (r.queue.length > 0) sim.advanceResearch();
      if (r.active === null) return;
    }
    if (this.free) {
      // Each completion starts the next queued node; finish those too (bounded by the queue).
      for (let n = r.queue.length + 1; n > 0 && r.active !== null; n--) sim.completeResearch(r.active);
      return;
    }
    const input = getBox(sim.world, this.coreEid(), 'input');
    if (input) {
      for (const [item, need] of Object.entries(this.remaining())) {
        const n = Math.min(need, input.items[item] ?? 0);
        if (n <= 0) continue;
        bump(input.items, item, -n);
        r.delivered[item] = (r.delivered[item] ?? 0) + n;
      }
    }
    if (Object.keys(this.remaining()).length > 0) return;
    // Everything is in: consume it and complete.
    const node = r.active!;
    const paid = Object.entries(r.delivered).map(([item, qty]) => ({ item, qty }));
    r.delivered = {};
    sim.events.emit('research.paid', { node, items: paid });
    sim.completeResearch(node);
  }

  private cost(node: string): readonly ItemQty[] {
    return this.sim.registry.research.tryGet(node)?.cost ?? [];
  }
}

function mergeCost(cost: readonly ItemQty[]): ItemQty[] {
  const out: ItemQty[] = [];
  for (const c of cost) {
    const e = out.find((o) => o.item === c.item);
    if (e) e.qty += c.qty;
    else out.push({ item: c.item, qty: c.qty });
  }
  return out;
}
