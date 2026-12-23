/** T114: the Core reach research chain widens the Core beam's range and its catch ring. */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { initRapier } from '../sim/physics/rapier';
import type { Game } from './game';
import { makeTestGame, steps } from './testing';

beforeAll(async () => {
  await initRapier();
});

const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

describe('Core reach research', () => {
  it('each tier raises the Core beam range and catch ring; costs scale up per tier', () => {
    const g = makeTestGame();
    games.push(g);
    steps(g, 1);
    const hopper = () => g.salvage.hoppers.getHopper(g.hopperId)!.radius;
    const range0 = g.coreEmitter()!.range;
    const standoff0 = g.coreStandoff();
    const catch0 = hopper();
    expect(standoff0).toBe(g.config.coreStandoff);

    const ranges = [range0];
    const standoffs = [standoff0];
    for (const id of ['core_uplink', 'salvage_collectors', 'core_reach_1', 'core_reach_2', 'core_reach_3']) {
      g.sim.completeResearch(id);
      steps(g, 1);
      if (!id.startsWith('core_reach')) continue;
      ranges.push(g.coreEmitter()!.range);
      standoffs.push(g.coreStandoff());
    }
    // salvage_collectors adds +2 before the chain; the chain adds +8, +12, +16.
    expect(ranges).toEqual([range0, range0 + 10, range0 + 22, range0 + 38]);
    expect(standoffs.map((s) => s - standoff0)).toEqual([0, 0.5, 1, 1.5]);
    expect(hopper()).toBeCloseTo(catch0 + 1.5);
    expect(g.coreEmitter()!.hopperStandoff).toBeCloseTo(standoff0 + 1.5);

    const reg = g.sim.registry;
    const qty = (id: string) => reg.research.get(id).cost.reduce((n, c) => n + c.qty, 0);
    expect(qty('core_reach_1')).toBeLessThan(qty('core_reach_2'));
    expect(qty('core_reach_2')).toBeLessThan(qty('core_reach_3'));
  });
});
