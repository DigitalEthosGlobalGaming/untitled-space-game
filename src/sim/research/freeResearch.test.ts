import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Game } from '../../game/game';
import { giveCore, makeTestGame, send, steps } from '../../game/testing';
import { loadSnapshot, snapshotSim } from '../../save/serializer';
import { getBox } from '../inventory/inventory';
import { initRapier } from '../physics/rapier';

beforeAll(async () => {
  await initRapier();
});

const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

function game(): Game {
  const g = makeTestGame();
  games.push(g);
  return g;
}

describe('debug.freeResearch', () => {
  it('while on, a started node completes at once at no cost; only picked nodes unlock', () => {
    const g = game();
    giveCore(g, 'scrap_plate', 10);
    send(g, 'debug.freeResearch', { on: true });
    g.sim.step();
    expect(g.research.free).toBe(true);
    send(g, 'research.start', { node: 'core_uplink' });
    g.sim.step();
    expect(g.sim.research.isUnlocked('core_uplink')).toBe(true);
    expect(g.sim.research.active).toBeNull();
    expect(g.itemCount('scrap_plate')).toBe(10);
    // Nothing else was unlocked, and nothing was requested at the Core.
    expect([...g.sim.research.unlocked]).toEqual(['core_uplink']);
    expect(getBox(g.sim.world, g.coreEid, 'input')!.caps ?? {}).toEqual({});
  });

  it('turning it on finishes the active node (refunding what was delivered); off restores normal costs', () => {
    const g = game();
    giveCore(g, 'scrap_plate', 1);
    send(g, 'research.start', { node: 'core_uplink' });
    steps(g, 3);
    expect(g.sim.research.active).toBe('core_uplink');
    expect(g.sim.research.delivered.scrap_plate).toBe(1);
    send(g, 'debug.freeResearch', { on: true });
    g.sim.step();
    expect(g.sim.research.isUnlocked('core_uplink')).toBe(true);
    expect(g.itemCount('scrap_plate')).toBe(1);

    send(g, 'debug.freeResearch', { on: false });
    send(g, 'research.start', { node: 'storage_crates' });
    steps(g, 3);
    expect(g.sim.research.active).toBe('storage_crates');
    expect(g.sim.research.isUnlocked('storage_crates')).toBe(false);
  });

  it('is not saved: a load turns it off', () => {
    const g = game();
    send(g, 'debug.freeResearch', { on: true });
    g.sim.step();
    const snap = snapshotSim(g.sim);
    const g2 = game();
    loadSnapshot(g2.sim, snap);
    expect(g2.research.free).toBe(false);
  });
});
