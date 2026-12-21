import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadBaseContent } from '../../content';
import { isResearchAvailable, isResearchRevealed, revealedResearch } from '../../content/research';
import type { GameOptions } from '../../game/config';
import type { Game } from '../../game/game';
import { giveCore, makeTestGame, placeBuilt, send, steps } from '../../game/testing';
import { loadSnapshot, parseSnapshot, serializeSnapshot, snapshotSim } from '../../save/serializer';
import { getBox } from '../inventory/inventory';
import { dropPile } from '../logistics/piles';
import { initRapier } from '../physics/rapier';
import { ResearchState } from '../world';

beforeAll(async () => {
  await initRapier();
});

const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

function game(opts: Partial<GameOptions> = {}): Game {
  const g = makeTestGame(opts);
  games.push(g);
  return g;
}

/** A storage crate inside the starter room holding `qty` of one item. */
function crateWith(g: Game, tx: number, ty: number, item: string, qty: number): number {
  const eid = placeBuilt(g, 'storage_crate', tx, ty);
  const box = getBox(g.sim.world, eid, 'storage')!;
  box.capacity = Math.max(box.capacity ?? 0, qty);
  box.items[item] = qty;
  return eid;
}

describe('research visibility', () => {
  it('a node is visible only when all of its prerequisites are unlocked; the root always', () => {
    const { registry } = loadBaseContent();
    const r = new ResearchState();
    const visible = () => revealedResearch(registry, r).map((d) => d.id);
    const roots = registry.research.all().filter((d) => d.prerequisites.length === 0);
    expect(roots.map((d) => d.id)).toEqual(['core_uplink']);
    expect(visible()).toEqual(['core_uplink']);

    r.unlocked.add('core_uplink');
    const firstRing = registry.research.all().filter((d) => d.prerequisites.length === 1 && d.prerequisites[0] === 'core_uplink');
    expect(new Set(visible())).toEqual(new Set(['core_uplink', ...firstRing.map((d) => d.id)]));
    expect(isResearchRevealed(registry.research.get('dual_emitters'), r)).toBe(false);

    // Every visible, not-yet-unlocked node is researchable; unlocked nodes are not.
    for (const id of visible()) expect(isResearchAvailable(registry.research.get(id), r)).toBe(id !== 'core_uplink');
  });

  it('a node with several prerequisites stays hidden until all are unlocked', () => {
    const { registry } = loadBaseContent();
    const r = new ResearchState();
    const def = { ...registry.research.get('dual_emitters'), prerequisites: ['collector_lenses', 'heavy_lift'] };
    r.unlocked.add('collector_lenses');
    expect(isResearchRevealed(def, r)).toBe(false);
    r.unlocked.add('heavy_lift');
    expect(isResearchRevealed(def, r)).toBe(true);
    // Extra gates must also match.
    const gated = { ...def, revealedBy: [{ kind: 'itemDiscovered' as const, item: 'circuit' }] };
    expect(isResearchRevealed(gated, r)).toBe(false);
    r.discoveredItems.add('circuit');
    expect(isResearchRevealed(gated, r)).toBe(true);
  });

  it('research only unlocks real buildings (no placeholders) and the tree reaches every node', () => {
    const { registry } = loadBaseContent();
    for (const d of registry.research.all())
      for (const b of d.unlocks.buildings ?? []) expect([d.id, b, !!registry.buildings.get(b).placeholder]).toEqual([d.id, b, false]);
    for (const id of ['charger', 'storage_crate_large', 'power_node'])
      expect([id, registry.research.all().some((d) => d.unlocks.buildings?.includes(id))]).toEqual([id, true]);
    // Unlocking in definition order reveals everything (no orphaned nodes), once the parent's
    // tests are passed (some nodes are gated by them).
    const r = new ResearchState();
    for (const t of registry.tests.all()) r.passedTests.add(t.id);
    for (const d of registry.research.all()) {
      expect([d.id, isResearchAvailable(d, r)]).toEqual([d.id, true]);
      r.unlocked.add(d.id);
    }
  });
});

describe('research commands', () => {
  it('cannot queue or start a hidden node', () => {
    const g = game();
    send(g, 'research.queue', { node: 'tractor_tuning' });
    send(g, 'research.start', { node: 'dual_emitters' });
    g.sim.step();
    expect(g.sim.commandResults.map((r) => [r.ok, r.error])).toEqual([
      [false, 'not visible'],
      [false, 'not visible'],
    ]);
    expect(g.sim.research.active).toBeNull();
    expect(g.sim.research.queue).toEqual([]);
  });
});

describe('research delivery', () => {
  it('a fresh game has nothing constructible; Construction unlocks platform, wall and door from early salvage', () => {
    const g = game();
    const buildable = () => g.sim.registry.buildings.all().filter((b) => !b.unbuildable && g.sim.isBuildingUnlocked(b.id)).map((b) => b.id);
    expect(buildable()).toEqual([]);
    expect(g.sim.registry.buildings.all().filter((b) => b.startsUnlocked).map((b) => b.id)).toEqual(['core']);
    // The root is cheap: scrap only, which the first catches give.
    const root = g.sim.registry.research.get('core_uplink');
    expect(root.name).toBe('Construction');
    expect(root.cost.every((c) => c.item === 'scrap_plate')).toBe(true);
    giveCore(g, 'scrap_plate', 2);
    send(g, 'research.start', { node: 'core_uplink' });
    steps(g, 10, () => g.sim.research.isUnlocked('core_uplink'));
    expect(new Set(buildable())).toEqual(new Set(['platform', 'wall', 'door']));
    // Three branches grow from it.
    const firstRing = g.sim.registry.research.all().filter((d) => d.prerequisites.includes('core_uplink'));
    expect(firstRing.map((d) => d.id).sort()).toEqual(['power_distribution', 'salvage_collectors', 'storage_crates']);
  });

  it('start -> Core requests the cost -> drones deliver -> node completes with unlocks and modifiers', () => {
    const g = game({ drones: { startingDrones: 2 } });
    // Materials sit in a crate and a pile, not in the Core, so drones must haul them.
    g.sim.completeResearch('core_uplink');
    crateWith(g, 22, 22, 'data_core', 1);
    const grid = g.station.grid;
    const st = g.station;
    dropPile(g.sim, grid.index(25, 25), st.tileCenterX(25), st.tileCenterZ(25), [
      { item: 'scrap_plate', qty: 6 },
      { item: 'wire', qty: 2 },
    ]);
    const range0 = g.sim.modifiers.getStat('core', 'beamRange');

    send(g, 'research.start', { node: 'salvage_collectors' });
    steps(g, 2);
    expect(g.sim.research.active).toBe('salvage_collectors');
    // The Core's input asks for the cost through logistics (drones claim it as request jobs).
    expect(getBox(g.sim.world, g.coreEid, 'input')!.caps).toEqual({ data_core: 1, scrap_plate: 6, wire: 2 });
    const wanted = new Set([
      ...g.logistics.demands().filter((d) => d.kind === 'request' && d.to === g.coreEid).map((d) => d.item),
      ...g.logistics.list().filter((j) => j.kind === 'request' && j.to === g.coreEid).map((j) => j.item),
    ]);
    expect([...wanted].sort()).toEqual(['data_core', 'scrap_plate', 'wire']);

    let dropoffs = 0;
    let completed = '';
    g.sim.events.on('drone.dropoff', (e) => e.to === g.coreEid && dropoffs++);
    g.sim.events.on('research.completed', (e) => (completed = e.node));
    steps(g, 2000, () => completed !== '');
    expect(completed).toBe('salvage_collectors');
    expect(dropoffs).toBeGreaterThanOrEqual(2);
    expect(g.sim.research.isUnlocked('salvage_collectors')).toBe(true);
    expect(g.sim.isBuildingUnlocked('collector')).toBe(true);
    expect(g.sim.research.active).toBeNull();
    expect(g.sim.research.delivered).toEqual({});
    expect(g.sim.modifiers.getStat('core', 'beamRange')).toBe(range0 + 2);
    // The delivered items were consumed, and the request is gone.
    steps(g, 2);
    const input = getBox(g.sim.world, g.coreEid, 'input')!;
    expect(input.caps).toEqual({});
    expect(input.items).toEqual({});
    expect(g.logistics.networkTotals()).toEqual([]);
  });

  it('a building unlock becomes placeable once its node completes', () => {
    const g = game();
    g.sim.completeResearch('core_uplink');
    g.sim.completeResearch('storage_crates');
    expect(g.construction.canPlace('storage_crate_large', 22, 22).reason).toBe('locked');
    for (const c of g.sim.registry.research.get('bulk_storage').cost) giveCore(g, c.item, c.qty);
    send(g, 'research.start', { node: 'bulk_storage' });
    // The Core feeds research straight from its own output: no drones needed.
    steps(g, 10, () => g.sim.research.isUnlocked('bulk_storage'));
    expect(g.sim.research.isUnlocked('bulk_storage')).toBe(true);
    expect(g.itemCount('scrap_plate')).toBe(0);
    expect(g.construction.canPlace('storage_crate_large', 22, 22).reason).not.toBe('locked');
  });

  it('queued nodes start automatically in order; dequeue removes them', () => {
    const g = game();
    g.sim.completeResearch('core_uplink');
    g.sim.completeResearch('storage_crates');
    send(g, 'research.queue', { node: 'servo_tuning' });
    send(g, 'research.queue', { node: 'rapid_assembly' });
    send(g, 'research.queue', { node: 'bulk_storage' });
    send(g, 'research.queue', { node: 'power_distribution' });
    g.sim.step();
    expect(g.sim.research.active).toBe('servo_tuning');
    expect(g.sim.research.queue).toEqual(['rapid_assembly', 'bulk_storage', 'power_distribution']);
    send(g, 'research.dequeue', { node: 'bulk_storage' });
    g.sim.step();
    expect(g.sim.research.queue).toEqual(['rapid_assembly', 'power_distribution']);

    // Pay for the first two; they complete one after the other.
    for (const id of ['servo_tuning', 'rapid_assembly'])
      for (const c of g.sim.registry.research.get(id).cost) giveCore(g, c.item, c.qty);
    const order: string[] = [];
    g.sim.events.on('research.completed', (e) => order.push(e.node));
    steps(g, 20, () => order.length === 2);
    expect(order).toEqual(['servo_tuning', 'rapid_assembly']);
    expect(g.sim.research.active).toBe('power_distribution');
    expect(g.sim.research.queue).toEqual([]);
    expect(g.drones.stat('speed')).toBeCloseTo(2.5 * 1.2);
  });

  it('switching or cancelling refunds what was delivered', () => {
    const g = game();
    g.sim.completeResearch('core_uplink');
    g.sim.completeResearch('storage_crates');
    giveCore(g, 'data_core', 1);
    send(g, 'research.start', { node: 'servo_tuning' });
    steps(g, 3);
    expect(g.sim.research.delivered).toEqual({ data_core: 1 });
    expect(g.itemCount('data_core')).toBe(0);
    send(g, 'research.start', { node: 'bulk_storage' });
    steps(g, 3);
    expect(g.sim.research.active).toBe('bulk_storage');
    expect(g.sim.research.queue).toEqual(['servo_tuning']);
    // Refunded to the Core, then fed into the new node's data requirement.
    expect(g.sim.research.delivered).toEqual({ data_core: 1 });
    send(g, 'research.dequeue', { node: 'bulk_storage' });
    steps(g, 3);
    // servo_tuning resumes and takes the data again.
    expect(g.sim.research.active).toBe('servo_tuning');
    expect(g.sim.research.delivered).toEqual({ data_core: 1 });
    send(g, 'research.dequeue', { node: 'servo_tuning' });
    steps(g, 3);
    expect(g.sim.research.active).toBeNull();
    expect(g.itemCount('data_core')).toBe(1);
  });

  it('save round-trip mid-research keeps the active node, queue and deliveries', () => {
    const g = game();
    g.sim.completeResearch('core_uplink');
    g.sim.completeResearch('storage_crates');
    giveCore(g, 'data_core', 1);
    giveCore(g, 'gear', 1);
    send(g, 'research.start', { node: 'servo_tuning' });
    send(g, 'research.queue', { node: 'bulk_storage' });
    steps(g, 3);
    expect(g.research.active()!.items).toEqual([
      { item: 'data_core', delivered: 1, required: 1 },
      { item: 'gear', delivered: 1, required: 3 },
      { item: 'wire', delivered: 0, required: 2 },
    ]);

    const json = serializeSnapshot(snapshotSim(g.sim));
    const b = makeTestGame();
    games.push(b);
    expect(loadSnapshot(b.sim, parseSnapshot(json))).toEqual([]);
    expect(b.sim.research.active).toBe('servo_tuning');
    expect(b.sim.research.queue).toEqual(['bulk_storage']);
    expect(b.sim.research.delivered).toEqual({ data_core: 1, gear: 1 });
    expect(b.research.remaining()).toEqual({ gear: 2, wire: 2 });

    for (const x of [g, b]) {
      giveCore(x, 'gear', 2);
      giveCore(x, 'wire', 2);
      steps(x, 5);
      expect(x.sim.research.isUnlocked('servo_tuning')).toBe(true);
      expect(x.sim.research.active).toBe('bulk_storage');
    }
    expect(snapshotSim(b.sim)).toEqual(snapshotSim(g.sim));
  });

  it('dense cells grow drone batteries; compressed stacking grows existing crates', () => {
    const g = game({ drones: { startingDrones: 1 } });
    const crate = placeBuilt(g, 'storage_crate', 22, 22);
    const d = g.drones.drones()[0]!;
    g.sim.completeResearch('core_uplink');
    g.sim.completeResearch('efficient_collectors');
    g.sim.completeResearch('dense_cells');
    g.sim.completeResearch('bulk_storage');
    g.sim.completeResearch('compressed_stacking');
    g.sim.step();
    expect(g.drones.battery01(d)).toBeLessThan(0.7);
    expect(getBox(g.sim.world, crate, 'storage')!.capacity).toBe(15);
  });
});

describe('network totals', () => {
  it('counts the Core output, crates and piles; not inputs or carried items', () => {
    const g = game();
    giveCore(g, 'circuit', 20);
    giveCore(g, 'scrap_plate', 3);
    crateWith(g, 22, 22, 'circuit', 12);
    const grid = g.station.grid;
    const st = g.station;
    dropPile(g.sim, grid.index(25, 25), st.tileCenterX(25), st.tileCenterZ(25), [{ item: 'gear', qty: 2 }]);
    // An input box (Core deliveries) is not counted.
    getBox(g.sim.world, g.coreEid, 'input')!.items.wire = 5;

    const totals = g.logistics.networkTotals();
    expect(totals.map((t) => t.item)).toEqual(['circuit', 'gear', 'scrap_plate']);
    expect(totals[0]).toEqual({ item: 'circuit', total: 32, by: { core: 20, storage: 12, piles: 0, outputs: 0 } });
    expect(totals[1]).toEqual({ item: 'gear', total: 2, by: { core: 0, storage: 0, piles: 2, outputs: 0 } });
    expect(totals[2]!.total).toBe(3);
  });
});
