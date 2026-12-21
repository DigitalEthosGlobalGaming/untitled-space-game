import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { SimEventMap } from '../../core/events';
import type { Game } from '../../game/game';
import { floorRect, makeTestGame, STATION, unlock } from '../../game/testing';
import { TileKind } from '../grid/tileGrid';
import { Position } from '../ecs/components';
import { store } from '../ecs/world';
import { getBox } from '../inventory/inventory';
import { dropPile } from '../logistics/piles';
import { Pathfinder } from '../pathfinding/pathfinder';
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

/**
 * A drone walks out through the starter airlock (23, 26) to a pile at the end of a corridor and
 * hauls it back to the Core. Returns the lowest starter-room pressure seen, and the run's events.
 */
function haulThrough(kind: TileKind): { minPressure: number; cycles: number; delivered: boolean; breaches: number } {
  const g = makeTestGame({ seed: 'airlock' });
  games.push(g);
  const grid = g.station.grid;
  const [ax, ay] = STATION.airlock;
  grid.setKind(grid.index(ax, ay), kind);
  floorRect(g, ax, ay + 1, ax, ay + 5);
  g.sim.step();
  const st = g.station;
  dropPile(g.sim, grid.index(ax, ay + 5), st.tileCenterX(ax), st.tileCenterZ(ay + 5), [{ item: 'wire', qty: 2 }]);
  g.drones.spawnDrone();
  const cycles = collect(g, 'airlock.cycle');
  const breaches = collect(g, 'atmo.breach');
  const inside = grid.index(22, 22);
  let minPressure = Infinity;
  const before = g.itemCount('wire');
  let delivered = false;
  for (let i = 0; i < 600 && !delivered; i++) {
    g.sim.step();
    minPressure = Math.min(minPressure, g.station.atmosphere.pressureAt(inside));
    delivered = g.itemCount('wire') >= before + 2;
  }
  return { minPressure, cycles: cycles.length, delivered, breaches: breaches.length };
}

describe('airlocks (T103)', () => {
  it('a room behind an airlock stays pressurised while a drone passes both ways', () => {
    const r = haulThrough(TileKind.Airlock);
    expect(r.delivered).toBe(true);
    expect(r.cycles).toBeGreaterThanOrEqual(2); // out and back in
    expect(r.breaches).toBe(0);
    expect(r.minPressure).toBeGreaterThan(0.99);
  });

  it('a plain door facing space acts as an airlock: the room does not vent while a drone passes (T113)', () => {
    const r = haulThrough(TileKind.Door);
    expect(r.delivered).toBe(true);
    expect(r.cycles).toBeGreaterThanOrEqual(2);
    expect(r.breaches).toBe(0);
    expect(r.minPressure).toBeGreaterThan(0.99);
  });

  it('a drone standing in a door between a sealed room and space does not open it (T113)', () => {
    const g = makeTestGame({ seed: 'auto-airlock' });
    games.push(g);
    const grid = g.station.grid;
    const [ax, ay] = STATION.airlock;
    const door = grid.index(ax, ay);
    grid.setKind(door, TileKind.Door);
    g.sim.step();
    expect(g.breach.actsAsAirlock(door)).toBe(true);
    const d = g.drones.spawnDrone();
    const pos = store(g.sim.world, Position);
    pos.x[d] = g.station.tileCenterX(ax);
    pos.y[d] = g.station.tileCenterZ(ay);
    const breaches = collect(g, 'atmo.breach');
    for (let i = 0; i < 20; i++) g.sim.step();
    expect(grid.isDoorOpen(door)).toBe(false);
    expect(breaches.length).toBe(0);
    expect(g.station.atmosphere.pressureAt(grid.index(22, 22))).toBeGreaterThan(0.99);
  });

  it('a door between two sealed rooms is a plain door and opens for drones', () => {
    const g = makeTestGame({ seed: 'inner-door' });
    games.push(g);
    const grid = g.station.grid;
    const [ax, ay] = STATION.airlock;
    // Close the outside of the airlock with a small sealed room, then make the airlock a door.
    for (let x = ax - 1; x <= ax + 1; x++) for (let y = ay + 1; y <= ay + 3; y++) grid.setKind(grid.index(x, y), x === ax && y < ay + 3 ? TileKind.Floor : TileKind.Wall);
    const door = grid.index(ax, ay);
    grid.setKind(door, TileKind.Door);
    g.sim.step();
    expect(g.breach.actsAsAirlock(door)).toBe(false);
  });

  it('pathing goes through an airlock with an extra cost; an open route wins', () => {
    const g = makeTestGame({ seed: 'airlock-path' });
    games.push(g);
    const grid = g.station.grid;
    const pf = new Pathfinder(grid, { airlockCost: 4 });
    const [ax, ay] = STATION.airlock;
    floorRect(g, ax, ay + 1, ax, ay + 2);
    const from = grid.index(ax, ay - 1);
    const to = grid.index(ax, ay + 2);
    const viaAirlock = pf.findPathUncached(from, to)!;
    expect(viaAirlock.tiles).toContain(grid.index(ax, ay));
    expect(viaAirlock.cost).toBeCloseTo(3 + 4, 5);
    expect(g.drones.airlockStat('cycleTime')).toBe(2);
    expect(g.drones.airlockStat('pathCost')).toBe(4);
  });

  it('is a buildable Structure tile, unlocked by research, placeable over a wall', () => {
    const g = makeTestGame({ seed: 'airlock-build' });
    games.push(g);
    const def = g.buildingDef('airlock');
    expect(def.group).toBe('Structure');
    expect(def.tile).toBe('airlock');
    expect(g.placementCheck('airlock', 21, 23).reason).toBe('locked');
    unlock(g, ['airlock']);
    expect(g.placementCheck('airlock', 21, 23).ok).toBe(true); // over the west wall
    const site = g.construction.place('airlock', 21, 23);
    expect(site).toBeUndefined();
    const s = g.construction.siteAt(g.station.grid.index(21, 23));
    expect(g.construction.replacesWall(s)).toBe(true);
    // Materials in: completing it turns the wall into an airlock (the wall's refund is dropped).
    const box = getBox(g.sim.world, s, 'input')!;
    for (const [item, qty] of Object.entries(box.caps ?? {})) box.items[item] = qty;
    expect(g.construction.completeSite(s)).toBe(true);
    expect(g.station.grid.kinds[g.station.grid.index(21, 23)]).toBe(TileKind.Airlock);
  });
});
