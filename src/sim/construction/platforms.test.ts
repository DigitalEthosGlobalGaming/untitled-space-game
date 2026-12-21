import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { SimEventMap } from '../../core/events';
import type { Game } from '../../game/game';
import { BASIC_BUILDINGS, floorRect, makeTestGame, placeBuilt, send, steps, STATION, unlock } from '../../game/testing';
import { loadSnapshot, parseSnapshot, serializeSnapshot, snapshotSim } from '../../save/serializer';
import { Position } from '../ecs/components';
import { queryEntities, store } from '../ecs/world';
import { TileKind } from '../grid/tileGrid';
import { getBox } from '../inventory/inventory';
import { dropPile, Pile } from '../logistics/piles';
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

function game(drones = 0): Game {
  const g = makeTestGame({ drones: { startingDrones: drones } });
  unlock(g, BASIC_BUILDINGS);
  games.push(g);
  return g;
}

function collect<K extends keyof SimEventMap & string>(g: Game, type: K): SimEventMap[K][] {
  const out: SimEventMap[K][] = [];
  g.sim.events.on(type, (p) => void out.push(p));
  return out;
}

/** A corridor of platforms south of the starter airlock: (23, 27..31). */
function corridor(g: Game): void {
  const [ax, ay] = STATION.airlock;
  floorRect(g, ax, ay + 1, ax, ay + 5);
}

describe('platform deconstruct / destroy (T111)', () => {
  it('starting-station platforms are permanent; its walls still come down', () => {
    const g = game();
    const c = g.construction;
    const grid = g.station.grid;
    const floor = grid.index(22, 22);
    expect(c.isStartTile(floor)).toBe(true);
    expect(c.platformRemovable(floor)).toBe('part of the starting station');
    send(g, 'build.destroyTile', { x: 22, y: 22 });
    send(g, 'build.deconstruct', { x0: 21, y0: 22, x1: 22, y1: 22 });
    g.sim.step();
    expect(g.sim.commandResults[0]!.ok).toBe(false);
    expect(grid.kinds[floor]).toBe(TileKind.Floor);
    expect(c.isTileMarked(floor)).toBe(false);
    expect(c.isTileMarked(grid.index(21, 22))).toBe(true); // the wall beside it
  });

  it('protection is derived from the config, so it holds after save / load', () => {
    const g = game();
    corridor(g);
    g.sim.step();
    const json = serializeSnapshot(snapshotSim(g.sim));
    const b = makeTestGame();
    games.push(b);
    expect(loadSnapshot(b.sim, parseSnapshot(json))).toEqual([]);
    const grid = b.station.grid;
    expect(b.construction.platformRemovable(grid.index(22, 22))).toBe('part of the starting station');
    expect(b.construction.platformRemovable(grid.index(23, 28))).toBeUndefined();
  });

  it('destroy removes a bare platform at once with no refund; piles move off; paths update', () => {
    const g = game();
    corridor(g);
    const grid = g.station.grid;
    const st = g.station;
    const t = grid.index(23, 29);
    dropPile(g.sim, t, st.tileCenterX(23), st.tileCenterZ(29), [{ item: 'wire', qty: 3 }]);
    const pf = new Pathfinder(grid);
    expect(pf.findPathUncached(grid.index(23, 28), grid.index(23, 31))).not.toBeNull();
    const destroyed = collect(g, 'construction.destroyed');
    const decon = collect(g, 'construction.deconstructed');
    send(g, 'build.destroyTile', { x: 23, y: 29 });
    g.sim.step();
    expect(g.sim.commandResults[0]!.ok).toBe(true);
    expect(grid.kinds[t]).toBe(TileKind.Vacuum);
    expect(destroyed).toHaveLength(1);
    expect(decon).toHaveLength(0);
    // The pile moved to a platform nearby with its items.
    const piles = queryEntities(g.sim.world, [Pile]);
    expect(piles.length).toBe(1);
    const pt = store(g.sim.world, Pile).tile[piles[0]!]!;
    expect(grid.kinds[pt]).toBe(TileKind.Floor);
    expect(getBox(g.sim.world, piles[0]!, 'output')!.items).toEqual({ wire: 3 });
    // The corridor is cut.
    expect(new Pathfinder(grid).findPathUncached(grid.index(23, 28), grid.index(23, 31))).toBeNull();
  });

  it('a building or blueprint on a platform blocks both', () => {
    const g = game();
    corridor(g);
    const grid = g.station.grid;
    placeBuilt(g, 'storage_crate', 23, 30);
    expect(g.construction.place('storage_crate', 23, 29)).toBeUndefined();
    expect(g.construction.platformRemovable(grid.index(23, 30))).toBe('a building stands on it');
    expect(g.construction.platformRemovable(grid.index(23, 29))).toBe('a blueprint is on it');
    send(g, 'build.destroyTile', { x: 23, y: 30 });
    g.sim.step();
    expect(g.sim.commandResults[0]!.ok).toBe(false);
    expect(grid.kinds[grid.index(23, 30)]).toBe(TileKind.Floor);
  });

  it('a drone on a destroyed platform hops to the next platform, or is blown out if there is none', () => {
    const g = game();
    corridor(g);
    floorRect(g, 10, 10, 10, 10); // a lone platform far from everything
    const st = g.station;
    const grid = st.grid;
    const near = g.drones.spawnDrone();
    const lone = g.drones.spawnDrone();
    const pos = store(g.sim.world, Position);
    const put = (d: number, x: number, y: number) => {
      pos.x[d] = st.tileCenterX(x);
      pos.y[d] = st.tileCenterZ(y);
    };
    put(near, 23, 30);
    put(lone, 10, 10);
    const ejected = collect(g, 'drone.ejected');
    send(g, 'build.destroyTile', { x: 23, y: 30 });
    send(g, 'build.destroyTile', { x: 10, y: 10 });
    g.sim.step();
    expect(ejected.map((e) => e.eid)).toEqual([lone]);
    expect(g.drones.droneCount).toBe(1);
    expect(grid.kinds[g.drones.tileOf(near)]).toBe(TileKind.Floor);
    expect(g.breach.ejectaList()).toHaveLength(1);
  });

  it('drones deconstruct a marked platform for a refund', () => {
    const g = game(1);
    corridor(g);
    const grid = g.station.grid;
    const t = grid.index(23, 31);
    const decon = collect(g, 'construction.deconstructed');
    send(g, 'build.deconstruct', { x0: 23, y0: 31, x1: 23, y1: 31 });
    steps(g, 600, () => grid.kinds[t] !== TileKind.Floor);
    expect(grid.kinds[t]).toBe(TileKind.Vacuum);
    expect(decon).toHaveLength(1);
    expect(decon[0]!.def).toBe('platform');
  });

  it('removing a platform from a sealed room opens it to space (breach)', () => {
    const g = game();
    const grid = g.station.grid;
    // A sealed 3×3 room east of the starter ring, sharing its wall.
    grid.buildRoom(26, 22, 30, 26);
    g.sim.step();
    const room = g.station.rooms.roomId[grid.index(28, 24)]!;
    expect(room).toBeGreaterThanOrEqual(0);
    expect(g.station.rooms.getRoom(room)!.exposed).toBe(false);
    g.station.atmosphere.fillRoom(room, 1);
    const breaches = collect(g, 'atmo.breach');
    send(g, 'build.destroyTile', { x: 28, y: 24 });
    g.sim.step();
    g.sim.step();
    expect(breaches.length).toBeGreaterThanOrEqual(1);
  });
});
