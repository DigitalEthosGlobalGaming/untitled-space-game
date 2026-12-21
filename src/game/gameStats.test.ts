import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadSnapshot, parseSnapshot, serializeSnapshot, snapshotSim } from '../save/serializer';
import { bump, getBox } from '../sim/inventory/inventory';
import { initRapier } from '../sim/physics/rapier';
import { FlowStats } from '../sim/stats/flowStats';
import { StationLog } from '../sim/stats/stationLog';
import { logText } from '../ui/stats/logText';
import { flowBars, itemRateText, niceMax, playTime, rateNumber, sourceRateRow } from '../ui/stats/statModel';
import { FLOW_TUNING, LOG_TUNING } from './config';
import type { Game } from './game';
import { BASIC_BUILDINGS, giveCore, makeTestGame, placeBuilt, send, STATION, steps, unlock } from './testing';

beforeAll(async () => {
  await initRapier();
});
const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});
const make = (o = {}) => {
  const g = makeTestGame(o);
  games.push(g);
  return g;
};
const total = (g: Game, item: string, k: 'gained' | 'spent') => g.stats.flows.series(item, k).reduce((a, b) => a + b, 0);
const kinds = (g: Game) => g.stats.log.entries().map((e) => e.kind);

function capture(g: Game, loot: { item: string; qty: number }[], catcher = g.coreEid): void {
  g.sim.events.emit('salvage.captured', { eid: 1e6, def: 'rubble', x: 3, z: 4, quality: 'clean', loot, lost: [], catcher });
}

describe('FlowStats', () => {
  const run = (f: FlowStats, from: number, to: number, at: (t: number) => void = () => {}) => {
    for (let t = from; t < to; t++) {
      f.advance(t);
      at(t);
    }
  };

  it('reads a steady flow at its true rate, early and late', () => {
    const f = new FlowStats(FLOW_TUNING);
    const each5s = (t: number) => void (t % 100 === 50 && f.record('gained', 'wire', 1));
    run(f, 0, 1201, each5s); // 1 min
    expect(f.rate('wire').gained).toBeCloseTo(12);
    run(f, 1201, 9001, each5s);
    expect(f.rate('wire').gained).toBeCloseTo(12);
    expect(f.rate('wire').spent).toBe(0);
  });

  it('one early catch is not a huge rate', () => {
    const f = new FlowStats(FLOW_TUNING);
    run(f, 0, 101, (t) => void (t === 20 && f.record('gained', 'wire', 3)));
    expect(f.rate('wire').gained).toBeCloseTo(6); // 3 in (at least) 30 s
  });

  it('forgets after 5 minutes', () => {
    const f = new FlowStats(FLOW_TUNING);
    run(f, 0, 6101, (t) => {
      if (t !== 0) return;
      f.record('spent', 'wire', 5);
      f.recordSource(7, 'wire', 5);
    });
    expect(f.activeItems()).toEqual([]);
    expect(f.getState().items).toEqual([]);
    expect(f.getState().sources).toEqual([[7, 0, []]]);
  });

  it('round-trips and carries on identically', () => {
    const a = new FlowStats(FLOW_TUNING);
    const mix = (f: FlowStats) => (t: number) => {
      if (t % 37 === 0) f.record('gained', 'wire', 2);
      if (t % 91 === 0) f.recordSource(3, 'gear', 1);
    };
    run(a, 0, 8000, mix(a));
    const b = new FlowStats(FLOW_TUNING);
    b.setState(JSON.parse(JSON.stringify(a.getState())));
    expect(b.getState()).toEqual(a.getState());
    run(a, 8000, 9000, mix(a));
    run(b, 8000, 9000, mix(b));
    expect(b.getState()).toEqual(a.getState());
    expect(b.sourceRates(3)).toEqual(a.sourceRates(3));
  });

  it('bars keep every unit still in the window and stay put as time passes', () => {
    const f = new FlowStats(FLOW_TUNING);
    f.advance(0);
    f.record('gained', 'wire', 4);
    for (let t = 1; t < 5600; t++) {
      f.advance(t);
      if (t % 100) continue;
      const bars = flowBars(f, 'wire');
      expect(bars).toHaveLength(20);
      expect(bars.map((b) => b.gained).filter((n) => n > 0)).toEqual([4]);
      expect(bars.at(-1)!.to).toBe(0);
    }
  });
});

describe('production and consumption in play', () => {
  it('counts catches, not hauling', () => {
    const g = make({ drones: { startingDrones: 2 } });
    unlock(g, BASIC_BUILDINGS);
    const crate = placeBuilt(g, 'storage_crate', STATION.x0 + 1, STATION.x0 + 1);
    send(g, 'storage.configure', { entity: crate, filter: 'scrap_plate' });
    giveCore(g, 'scrap_plate', 10);
    const n = steps(g, 3000, () => (getBox(g.sim.world, crate, 'storage')!.items.scrap_plate ?? 0) >= 5);
    expect(n).toBeLessThan(3000);
    expect(g.stats.flows.activeItems()).toEqual([]);
    capture(g, [{ item: 'wire', qty: 6 }]);
    steps(g, 101);
    expect(total(g, 'wire', 'gained')).toBe(6);
    expect(itemRateText(g.stats.flows, 'wire')).toMatch(/^\+[\d.]+ \/min$/);
    expect(sourceRateRow(g, g.coreEid)).toMatchObject({ label: 'catching', value: expect.stringMatching(/^wire /) });
    expect(sourceRateRow(g, crate)).toBeNull();
  });

  it('counts finished builds once and not their refund', () => {
    const g = make({ drones: { startingDrones: 1 } });
    unlock(g, BASIC_BUILDINGS);
    for (const c of g.buildingDef('platform').buildCost) giveCore(g, c.item, c.qty * 4);
    const [ax, ay] = STATION.airlock;
    send(g, 'build.placeMany', { building: 'platform', tiles: [[ax, ay + 1]] });
    const built = () => total(g, g.buildingDef('platform').buildCost[0]!.item, 'spent');
    steps(g, 4000, () => built() > 0);
    const cost = g.buildingDef('platform').buildCost[0]!;
    expect(built()).toBe(cost.qty);
    expect(g.stats.log.entries().filter((e) => e.kind === 'building').map((e) => e.params.def)).toEqual(['platform']);
    send(g, 'build.deconstruct', { x0: ax, y0: ay + 1, x1: ax, y1: ay + 1 });
    steps(g, 1500);
    expect(built()).toBe(cost.qty);
    expect(total(g, cost.item, 'gained')).toBe(0);
  });

  it('counts research when it is paid, not when it is free', () => {
    const g = make();
    const node = g.sim.registry.research.all().find((d) => d.cost.length > 0)!;
    g.sim.research.active = node.id;
    const input = getBox(g.sim.world, g.coreEid, 'input')!;
    steps(g, 1);
    for (const c of node.cost) bump(input.items, c.item, c.qty);
    steps(g, 3, () => g.sim.research.isUnlocked(node.id));
    steps(g, 1);
    expect(total(g, node.cost[0]!.item, 'spent')).toBe(node.cost.filter((c) => c.item === node.cost[0]!.item).reduce((n, c) => n + c.qty, 0));
    const before = g.stats.flows.getState().items;
    g.sim.completeResearch(g.sim.registry.research.all().find((d) => d.cost.length > 0 && !g.sim.research.isUnlocked(d.id))!.id);
    steps(g, 1);
    expect(g.stats.flows.getState().items).toEqual(before);
    expect(kinds(g)).toContain('research');
  });

  it('machine events count inputs, outputs and the machine; removal forgets it', () => {
    const g = make();
    const s = placeBuilt(g, 'smelter', 30, 30);
    steps(g, 1);
    g.sim.events.emit('smelter.smelted', { eid: s, item: 'scrap_plate', outputs: [{ item: 'iron', qty: 2 }], x: 0, z: 0 });
    g.sim.events.emit('generator.burned', { eid: 1e6, item: 'fuel_cell' });
    steps(g, 101);
    expect(total(g, 'scrap_plate', 'spent')).toBe(1);
    expect(total(g, 'iron', 'gained')).toBe(2);
    expect(total(g, 'fuel_cell', 'spent')).toBe(1);
    expect(sourceRateRow(g, s)).toMatchObject({ label: 'making', value: 'iron 4 /min' });
    g.sim.despawn(s);
    expect(g.stats.flows.sourceRates(s)).toEqual([]);
  });

  it('saves and loads both sections exactly; an older save starts clean', () => {
    const a = make();
    capture(a, [{ item: 'wire', qty: 12 }]);
    steps(a, 250);
    const snap = parseSnapshot(serializeSnapshot(snapshotSim(a.sim)));
    const b = make();
    expect(loadSnapshot(b.sim, snap)).toEqual([]);
    expect(snapshotSim(b.sim)).toEqual(snapshotSim(a.sim));
    steps(a, 50);
    steps(b, 50);
    expect(snapshotSim(b.sim).sections.stats).toEqual(snapshotSim(a.sim).sections.stats);
    expect(snapshotSim(b.sim).sections.log).toEqual(snapshotSim(a.sim).sections.log);

    delete snap.sections.stats;
    delete snap.sections.log;
    const c = make();
    steps(c, 5);
    capture(c, [{ item: 'gear', qty: 20 }]);
    steps(c, 2);
    loadSnapshot(c.sim, snap);
    steps(c, 1);
    expect(c.stats.log.entries()).toEqual([]);
    expect(c.stats.flows.activeItems()).toEqual([]);
    c.sim.events.emit('construction.completed', { def: 'platform', eid: -1, tx: 0, ty: 0, x: 0, z: 0 });
    steps(c, 1);
    expect(kinds(c)).toEqual([]);
  });
});

describe('station log', () => {
  it('merges repeats inside the window and caps its length', () => {
    const log = new StationLog({ ...LOG_TUNING, cap: 5, mergeTicks: 100 });
    log.add(0, 'breach', {}, { x: 1, z: 1 });
    log.add(10, 'sealed');
    log.add(90, 'breach', {}, { x: 2, z: 2 });
    log.add(180, 'breach', {}, { x: 3, z: 3 });
    expect(log.entries().map((e) => [e.kind, e.n])).toEqual([['breach', 3], ['sealed', 1]]);
    expect(log.entries()[0]!.at).toEqual({ x: 3, z: 3 });
    log.add(281, 'breach');
    expect(log.entries()).toHaveLength(3);
    for (let i = 0; i < 10; i++) log.add(300, 'item', { item: `i${i}` }, undefined, ['item']);
    expect(log.entries()).toHaveLength(5);
    expect(log.entries().at(-1)!.params.item).toBe('i9');
  });

  it('logs firsts once and only catches that beat the record clearly', () => {
    const g = make();
    steps(g, 1);
    for (const qty of [4, 10, 11, 12, 30]) {
      capture(g, [{ item: 'wire', qty }]);
      steps(g, 1);
    }
    expect(g.stats.log.entries().filter((e) => e.kind === 'record').map((e) => e.params.qty)).toEqual([10, 12, 30]);
    g.sim.discoverItem('gear');
    g.sim.discoverItem('gear');
    for (let i = 0; i < 2; i++) g.sim.events.emit('construction.completed', { def: 'charger', eid: -1, tx: 0, ty: 0, x: 5, z: 6 });
    g.sim.events.emit('ejecta.lost', { debris: 1, kind: 'cargo' });
    g.sim.events.emit('ejecta.lost', { debris: 2, kind: 'drone' });
    steps(g, 1);
    expect(kinds(g).slice(3)).toEqual(['item', 'building', 'droneLost']);
    expect(g.stats.log.entries().find((e) => e.kind === 'building')!.at).toEqual({ x: 5, z: 6 });
  });

  it('phrases every kind, the same way each time', () => {
    const names = { item: (i: string) => i, building: (i: string) => i, research: (i: string) => i };
    const params = { item: 'wire', def: 'smelter', node: 'Optics', level: 2, id: 'q', qty: 40, hits: 1, breaches: 0, reason: 'left' };
    const all = ['item', 'building', 'research', 'level', 'quota', 'jackpot', 'breach', 'sealed', 'storm', 'surge', 'derelictCaught', 'derelictMissed', 'droneEjected', 'droneRecovered', 'droneLost', 'droneDestroyed', 'record'] as const;
    for (const kind of all) {
      const lines = Array.from({ length: 40 }, (_, id) => logText({ id, tick: 0, last: 0, n: 1, kind, params }, names));
      expect({ kind, variants: new Set(lines).size }).toEqual({ kind, variants: 3 });
      for (const l of lines) {
        expect(l).not.toMatch(/undefined|human|crew|creature|people/i);
        expect(l.length).toBeLessThan(60);
      }
    }
  });
});

describe('formatting', () => {
  it('rates, axis and play time', () => {
    expect([0, 0.04, 0.5, 6, 9.94, 9.96, 41.6].map(rateNumber)).toEqual(['0', '<0.1', '0.5', '6', '9.9', '10', '42']);
    expect([0, 5, 6, 11, 21, 60, 100].map(niceMax)).toEqual([5, 5, 10, 20, 50, 100, 100]);
    expect([0, 20 * 247, 20 * 3729].map(playTime)).toEqual(['0:00', '4:07', '1:02:09']);
  });
});
