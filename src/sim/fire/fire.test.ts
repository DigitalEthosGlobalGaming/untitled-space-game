import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { SimEventMap } from '../../core/events';
import type { Game } from '../../game/game';
import { makeTestGame, placeBuilt, steps, unlockAll } from '../../game/testing';
import { parseSnapshot, loadSnapshot, snapshotSim, serializeSnapshot } from '../../save/serializer';
import { initRapier } from '../physics/rapier';

beforeAll(async () => {
  await initRapier();
});

const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

function collect<K extends keyof SimEventMap & string>(g: Game, type: K): SimEventMap[K][] {
  const out: SimEventMap[K][] = [];
  g.sim.events.on(type, (p) => void out.push(p));
  return out;
}

/** A sealed 8×8 room (interior 31..38) with batteries in a row at the given columns. */
function setup(cols: readonly number[], air = 1, fire: object = {}): { g: Game; eids: number[] } {
  const g = makeTestGame({ seed: 'fire', fire });
  games.push(g);
  g.station.grid.buildRoom(30, 30, 39, 39);
  const eids = cols.map((x) => placeBuilt(g, 'battery', x, 33));
  g.station.rooms.update();
  g.station.atmosphere.fillRoom(g.station.rooms.roomId[g.station.grid.index(31, 38)]!, air);
  g.sim.step();
  return { g, eids };
}

describe('fire (T143)', () => {
  it('burns a building out, which stops it but destroys nothing', () => {
    const { g, eids } = setup([33]);
    const [b] = eids as [number];
    const ends = collect(g, 'fire.out');
    expect(g.fire.ignite(b, 'overload')).toBe(true);
    expect(g.fire.ignite(b, 'overload')).toBe(false);
    steps(g, 20 * 30);
    expect(g.fire.condition(b)).toBeLessThan(0.9);
    expect(g.fire.condition(b)).toBeGreaterThan(0.5);
    steps(g, 20 * 120, () => ends.length > 0);
    expect(ends.map((e) => e.how)).toEqual(['burnt']);
    expect(g.fire.isDown(b)).toBe(true);
    expect(g.power.isPowered(b)).toBe(false);
    expect(g.station.grid.getBuilding(b)).toBeTruthy();
    // Burnt out, it can't burn again; repaired, it works.
    expect(g.fire.ignite(b, 'spread')).toBe(false);
    while (!g.fire.repair(b, 25));
    expect(g.fire.isDown(b)).toBe(false);
  });

  it('spreads to what is close, not across a wide gap, and never to the Core', () => {
    // One empty tile between the first two; three before the last.
    const { g, eids } = setup([31, 33, 37], 1, { spreadSeconds: 1 });
    expect(g.fire.neighbours(eids[0]!)).toEqual([eids[1]]);
    g.fire.ignite(eids[0]!, 'overload');
    steps(g, 20 * 40);
    expect(g.fire.isBurning(eids[1]!)).toBe(true);
    expect(g.fire.condition(eids[2]!)).toBe(1);
    expect(g.fire.ignite(g.coreEid, 'spread')).toBe(false);
  });

  it('uses up the air, and goes out without it', () => {
    const { g, eids } = setup([33]);
    const before = g.fire.o2At(eids[0]!);
    g.fire.ignite(eids[0]!, 'overload');
    steps(g, 20 * 20);
    expect(g.fire.o2At(eids[0]!)).toBeLessThan(before);

    const none = setup([33], 0);
    const ends = collect(none.g, 'fire.out');
    none.g.fire.ignite(none.eids[0]!, 'overload');
    steps(none.g, 2);
    expect(ends.map((e) => e.how)).toEqual(['air']);
  });

  it('survives save and load, and carries on the same', () => {
    const { g, eids } = setup([31, 33, 35]);
    g.fire.ignite(eids[0]!, 'overload');
    steps(g, 20 * 15);
    const copy = makeTestGame({ seed: 'other' });
    games.push(copy);
    loadSnapshot(copy.sim, parseSnapshot(serializeSnapshot(snapshotSim(g.sim))));
    expect(copy.fire.getState()).toEqual(g.fire.getState());
    steps(g, 20 * 40);
    steps(copy, 20 * 40);
    expect(copy.fire.getState()).toEqual(g.fire.getState());
  });

  it('a drone drops building work for a fire, then repairs the damage', () => {
    const g = makeTestGame({ seed: 'crew' });
    games.push(g);
    unlockAll(g);
    const b = placeBuilt(g, 'battery', 22, 24);
    g.drones.spawnDrone();
    steps(g, 20);
    expect(g.fire.ignite(b, 'overload')).toBe(true);
    const kinds = new Set<string>();
    steps(g, 20 * 60, () => {
      const t = g.drones.mind(g.drones.drones()[0]!)?.task;
      if (t) kinds.add(t.kind);
      return g.fire.burning().length === 0 && g.fire.damaged().length === 0;
    });
    expect(kinds.has('douse')).toBe(true);
    expect(kinds.has('mend')).toBe(true);
    expect(g.fire.condition(b)).toBe(1);
  });
});

describe('O2 Generator (T149)', () => {
  it('is researched, then fills an airless room for as long as it has power', () => {
    const g = makeTestGame({ seed: 'o2' });
    games.push(g);
    expect(g.sim.isBuildingUnlocked('o2_generator')).toBe(false);
    unlockAll(g);
    expect(g.sim.isBuildingUnlocked('o2_generator')).toBe(true);
    g.station.grid.buildRoom(30, 30, 35, 35);
    const gen = placeBuilt(g, 'o2_generator', 32, 32);
    const node = placeBuilt(g, 'power_node', 31, 31);
    placeBuilt(g, 'battery', 34, 34);
    steps(g, 20 * 10);
    const o2 = g.fire.o2At(gen);
    expect(o2).toBeGreaterThan(0.2);
    g.sim.despawn(node);
    g.station.grid.removeBuilding(node);
    steps(g, 5);
    const cut = g.fire.o2At(gen);
    steps(g, 20 * 10);
    expect(g.fire.o2At(gen)).toBeCloseTo(cut, 5);
  });
});
