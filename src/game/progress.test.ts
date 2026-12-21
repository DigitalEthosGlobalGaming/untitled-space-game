import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { SimEventMap } from '../core/events';
import { initRapier } from '../sim/physics/rapier';
import { getBox } from '../sim/inventory/inventory';
import type { Job } from '../sim/logistics/logistics';
import { loadSnapshot, parseSnapshot, serializeSnapshot, snapshotSim } from '../save/serializer';
import type { GameOptions } from './config';
import type { Game } from './game';
import { floorRect, giveCore, makeTestGame, placeBuilt, send, steps } from './testing';

beforeAll(async () => {
  await initRapier();
});

const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

/** Parent on (quotas need it), first test far away; quota pauses short. */
function game(opts: Partial<GameOptions> = {}): Game {
  const g = makeTestGame({
    ...opts,
    parent: { enabled: true, firstTestTick: 1e9 },
    quotas: { nextDelayTicks: 0, clearOfTestTicks: 0, ...opts.quotas },
  });
  games.push(g);
  return g;
}

/** Make `id` the active quota (earlier ones count as met). */
function startQuota(g: Game, id: string): void {
  const s = g.progress.quotas.getState();
  s.done = [];
  for (const q of g.sim.registry.quotas.all()) {
    if (q.id === id) break;
    s.done.push(q.id);
  }
  s.active = { id, held: 0 };
  g.progress.quotas.setState(s);
}

const caught = (item: string, qty: number, over: Partial<SimEventMap['salvage.captured']> = {}): SimEventMap['salvage.captured'] => ({
  eid: 999,
  def: 'rubble',
  x: 0,
  z: 0,
  quality: 'clean',
  loot: [{ item, qty }],
  lost: [],
  byCollector: false,
  ...over,
});

const job = (g: Game, item: string, qty: number, from: number, over: Partial<Job> = {}): Job => ({
  id: 1,
  kind: 'dump',
  item,
  qty,
  from,
  fromBox: 'output',
  to: g.coreEid,
  toBox: 'output',
  priority: -2,
  drone: 0,
  stage: 'dropoff',
  ...over,
});

describe('parent quotas (T119)', () => {
  it('starts after its test, measures the rate over a window, drains gently and never fails', () => {
    const g = game();
    const log: string[] = [];
    g.sim.events.on('quota.started', (e) => log.push(`started ${e.id} ${e.item}`));
    g.sim.events.on('quota.completed', (e) => log.push(`completed ${e.id} ${e.item}`));
    g.sim.events.on('station.levelUp', (e) => log.push(`level ${e.level}`));
    steps(g, 5);
    expect(g.progress.quota()).toBeNull();
    g.sim.research.passedTests.add('build_crate');
    steps(g, 2);
    expect(g.progress.quota()).toMatchObject({ id: 'scrap_flow', item: 'scrap_plate', rate: 0, progress: 0, met: false });

    // Six in the window is exactly 6 a minute; other items don't count.
    g.sim.events.emit('salvage.captured', caught('wire', 9));
    g.sim.events.emit('salvage.captured', caught('scrap_plate', 6));
    steps(g, 20 * 30);
    expect(g.progress.quota()).toMatchObject({ rate: 6, met: true });
    const half = g.progress.quota()!.progress;
    expect(half).toBeCloseTo(1 / 3, 1);
    // The window passes: the rate drops and progress drains slower than it filled.
    steps(g, 20 * 30);
    const top = g.progress.quota()?.progress ?? 1;
    steps(g, 20 * 20);
    const q = g.progress.quota()!;
    expect(q.rate).toBe(0);
    expect(q.progress).toBeLessThan(top);
    expect(q.progress).toBeGreaterThan(top - 0.15);

    const gears = g.itemCount('gear');
    g.sim.events.emit('salvage.captured', caught('scrap_plate', 8));
    steps(g, 20 * 40);
    expect(g.progress.level).toBe(2);
    expect(g.progress.quotas.completed()).toEqual(['scrap_flow']);
    expect(g.itemCount('gear')).toBeGreaterThan(gears);
    expect(log).toEqual(['started scrap_flow scrap_plate', 'completed scrap_flow scrap_plate', 'level 2']);
  });

  it('counts each produced unit once, however it moves', () => {
    const g = game();
    startQuota(g, 'gear_flow');
    const fab = placeBuilt(g, 'fabricator', 30, 30);
    const rate = () => g.progress.quota()!.rate;
    g.sim.events.emit('crafter.crafted', { eid: fab, recipe: 'press_gear', outputs: [{ item: 'gear', qty: 2 }], x: 0, z: 0 });
    steps(g, 1);
    expect(rate()).toBe(0); // made, not delivered
    // One to a crate: its credit is spent, wherever it goes next.
    g.progress.onDelivered(job(g, 'gear', 1, fab, { to: 5000, toBox: 'storage' }), 1);
    // Five taken from the fabricator, but only one of them was still new (the rest: returned inputs).
    g.progress.onDelivered(job(g, 'gear', 5, fab), 5);
    expect(rate()).toBe(1);
    g.progress.onDelivered(job(g, 'gear', 5, fab), 5);
    // From a crate, or out of a drone's hands.
    g.progress.onDelivered(job(g, 'gear', 5, fab, { fromBox: 'storage' }), 5);
    g.progress.onDelivered(job(g, 'gear', 5, -1), 5);
    // Refunds.
    g.returnToCore({ gear: 4 });
    steps(g, 1);
    expect(rate()).toBe(1);
  });

  it('drones bring the item to the Core ahead of crates; piles and crate goods never count', () => {
    const g = game({ drones: { startingDrones: 2 } });
    floorRect(g, 23, 27, 26, 30);
    const fab = placeBuilt(g, 'fabricator', 24, 28);
    const crate = placeBuilt(g, 'storage_crate', 25, 22);
    getBox(g.sim.world, crate, 'storage')!.filter = 'gear';
    // A pile of gears by the door: hauled away, but not new.
    g.construction.dropNear(g.station.grid.index(23, 27), [{ item: 'gear', qty: 5 }]);
    startQuota(g, 'gear_flow');
    steps(g, 20 * 20);
    expect(g.progress.quota()!.rate).toBe(0);
    giveCore(g, 'scrap_plate', 16); // 6 to press; machines leave the last 10
    send(g, 'crafter.setRecipe', { building: fab, recipe: 'press_gear' });
    let best = 0;
    steps(g, 20 * 60, () => (best = Math.max(best, g.progress.quota()?.rate ?? 0)) >= 2);
    expect(best).toBe(2);
  });

  it('a full Core still takes what the quota asks for; the surplus is lost', () => {
    const g = game({ drones: { startingDrones: 2 } });
    floorRect(g, 23, 27, 26, 30);
    const fab = placeBuilt(g, 'fabricator', 24, 28);
    startQuota(g, 'gear_flow');
    giveCore(g, 'gear', g.coreCaps.gear!);
    const lost: string[] = [];
    g.sim.events.on('inventory.overflow', (e) => lost.push(...e.lost.map((l) => `${l.qty} ${l.item}`)));
    const out = getBox(g.sim.world, fab, 'output')!;
    out.items.gear = 3;
    g.sim.events.emit('crafter.crafted', { eid: fab, recipe: 'press_gear', outputs: [{ item: 'gear', qty: 3 }], x: 0, z: 0 });
    steps(g, 20 * 40, () => (g.progress.quota()?.rate ?? 0) >= 3);
    expect(g.progress.quota()!.rate).toBe(3);
    expect(g.itemCount('gear')).toBe(g.coreCaps.gear);
    steps(g, 1);
    expect(lost).toEqual(['3 gear']);
  });

  it('saves the level, the quota under way and the timeline', () => {
    const a = game();
    a.sim.research.passedTests.add('build_crate');
    a.sim.completeResearch('core_uplink');
    steps(a, 2);
    a.sim.events.emit('salvage.captured', caught('scrap_plate', 7));
    a.sim.events.emit('salvage.captured', caught('gear', 2, { byCollector: true, catcher: 77 }));
    steps(a, 100);
    const snap = snapshotSim(a.sim);
    expect((snap.sections.progress as { level: number }).level).toBe(1);
    const b = game({ seed: 'other' });
    loadSnapshot(b.sim, parseSnapshot(serializeSnapshot(snap)));
    expect(b.progress.quota()).toEqual(a.progress.quota());
    expect(b.progress.timeline.entries().map((e) => `${e.kind} ${e.id}`)).toEqual(['research core_uplink', 'quota scrap_flow']);
    for (const g of [a, b]) {
      steps(g, 20 * 50);
      g.sim.events.emit('salvage.captured', caught('scrap_plate', 7));
      steps(g, 20 * 45);
    }
    expect(a.progress.level).toBe(2);
    expect(snapshotSim(b.sim).sections.progress).toEqual(snapshotSim(a.sim).sections.progress);
  });
});
