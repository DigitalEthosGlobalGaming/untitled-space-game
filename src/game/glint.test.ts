import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadSnapshot, parseSnapshot, serializeSnapshot, snapshotSim } from '../save/serializer';
import { initRapier } from '../sim/physics/rapier';
import { pickPrize, rollGlint, undiscoveredStageItems } from '../sim/salvage/glint';
import { GLINT_TUNING, type GameOptions } from './config';
import { COLLECTOR, type Game } from './game';
import { giveCore, makeTestGame, placeBuilt, send, steps, unlock } from './testing';

beforeAll(async () => {
  await initRapier();
});

const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

function game(opts: Partial<GameOptions> = {}): Game {
  const g = makeTestGame({ seed: 'glint', ...opts });
  games.push(g);
  return g;
}

function glinting(g: Game, x: number, z: number, item = 'gear', qty = 9): number {
  const id = g.salvage.field.spawn('rubble', x, z, 0, 0, 0, g.sim.tick, 0, 0, 0);
  g.salvage.field.get(id)!.prize = { item, qty };
  return id;
}

describe('glinting debris (T117)', () => {
  it('is rare: about 1 in 200, never in the first minutes', () => {
    const g = game();
    const id = g.salvage.field.spawn('rubble', 0, 20, 0, 0, 0, 0);
    const d = g.salvage.field.get(id)!;
    for (let i = 0; i < 5000; i++) expect(rollGlint(g.sim, g.salvage.field, d, GLINT_TUNING)).toBe(false);
    expect(GLINT_TUNING.minTick).toBeGreaterThanOrEqual(20 * 120);
    let n = 0;
    for (let i = 0; i < 40000; i++) {
      if (rollGlint(g.sim, g.salvage.field, d, { ...GLINT_TUNING, minTick: 0 })) n++;
      d.prize = undefined;
    }
    expect(n).toBeGreaterThan(140);
    expect(n).toBeLessThan(260);
  });

  it('at most one is alive at a time, and never a wreck or a volatile', () => {
    const g = game({ glint: { chance: 1, minTick: 0 }, stream: { spawnRate: 2 } });
    let max = 0;
    let seen = 0;
    steps(g, 600, () => {
      const shiny = g.salvage.field.list.filter((d) => d.prize);
      max = Math.max(max, shiny.length);
      seen += shiny.length;
      for (const d of shiny) expect(d.def.wreck || d.def.volatile).toBeFalsy();
      return false;
    });
    expect(seen).toBeGreaterThan(0);
    expect(max).toBe(1);
  });

  it('collectors ignore it, even when it drifts through their zone', () => {
    const g = game();
    placeBuilt(g, COLLECTOR, 17, 22);
    steps(g, 2);
    const id = glinting(g, -8.5, -1.5);
    const plain = g.salvage.field.spawn('rubble', -11, -4, 0, 0, 0, g.sim.tick, 0, 0, 0);
    steps(g, 200);
    expect(g.salvage.field.get(id)).toBeDefined();
    expect(g.salvage.tractor.locks.has(id)).toBe(false);
    expect(g.salvage.field.get(plain)).toBeUndefined();
  });

  it('the Core beam brings it home past a nearer collector and pays the whole prize', () => {
    const g = game();
    placeBuilt(g, COLLECTOR, 17, 22);
    steps(g, 2);
    const wins: { item: string; qty: number }[] = [];
    g.sim.events.on('salvage.jackpot', (e) => wins.push({ item: e.item, qty: e.qty }));
    giveCore(g, 'gear', 15); // room for 5 of the 9: the rest must not be lost
    const id = glinting(g, -14, -1.5);
    send(g, 'beam.aim', { target: { x: 0, y: 0 }, entity: id });
    steps(g, 600, () => wins.length > 0);
    expect(wins).toEqual([{ item: 'gear', qty: 9 }]);
    expect(g.stockCount('gear')).toBeGreaterThanOrEqual(24);
    expect(g.sim.research.isItemDiscovered('gear')).toBe(true);
  });

  it('the debug command sends one, not two', () => {
    const g = game();
    send(g, 'debug.spawnGlint', {});
    send(g, 'debug.spawnGlint', {});
    steps(g, 1);
    expect(g.salvage.field.list.filter((d) => d.prize)).toHaveLength(1);
  });

  it('survives save / load', () => {
    const a = game();
    const id = glinting(a, 0, 15, 'data_core', 2);
    const b = game({ seed: 'other' });
    loadSnapshot(b.sim, parseSnapshot(serializeSnapshot(snapshotSim(a.sim))));
    expect(b.salvage.field.get(id)!.prize).toEqual({ item: 'data_core', qty: 2 });
  });

  it('offers only undiscovered items the station could get at its stage', () => {
    const g = game();
    const ids = (): string[] => undiscoveredStageItems(g.sim).map((i) => i.id).sort();
    expect(ids()).toEqual(['circuit', 'data_core', 'gear', 'scrap_plate', 'wire']);
    for (const i of ['scrap_plate', 'wire', 'gear', 'circuit', 'data_core']) g.sim.discoverItem(i);
    expect(ids()).toEqual([]);
    for (let i = 0; i < 50; i++) expect(['data_core', 'gear']).toContain(pickPrize(g.sim, GLINT_TUNING).item);
    unlock(g, ['smelter']);
    expect(ids()).toEqual(expect.arrayContaining(['copper', 'gold', 'iron', 'silicon']));
    expect(ids()).not.toContain('alloy_frame');
  });
});
