import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { COLLECTOR, type Game } from '../../game/game';
import { makeTestGame, placeBuilt, STATION } from '../../game/testing';
import { TileKind } from '../grid/tileGrid';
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

describe('PowerGrid: walls stop power, doors carry it (T72)', () => {
  it('a collector outside the hull is powered through the airlock; sealing it cuts power, a door restores it', () => {
    const g = game();
    const grid = g.station.grid;
    // West of the ring, within the Core's radius; the only way out of the ring is the airlock.
    const col = placeBuilt(g, COLLECTOR, 17, 22);
    g.sim.step();
    expect(g.power.status(col)).not.toBe('disconnected');

    const [ax, ay] = STATION.airlock;
    const airlock = grid.index(ax, ay);
    grid.setKind(airlock, TileKind.Wall);
    g.sim.step();
    expect(g.power.status(col)).toBe('disconnected');
    expect(g.power.status(g.coreEid)).not.toBe('disconnected'); // the Core still powers its room

    grid.setKind(airlock, TileKind.Door);
    g.sim.step();
    expect(g.power.status(col)).not.toBe('disconnected');
  });

  it('coverage tints reached floor and open space, never walls; the preview flood matches the node', () => {
    const g = game();
    const grid = g.station.grid;
    const cover = g.power.coverage();
    const net = g.power.system.getBuildingNetwork(g.coreEid);
    expect(cover[grid.index(STATION.x0 + 1, STATION.x0 + 1)]).toBe(net); // floor inside the ring
    expect(cover[grid.index(STATION.x0, STATION.x0 + 2)]).toBe(-1); // a ring wall
    const fp = grid.getBuilding(g.coreEid)!;
    const radius = g.buildingDef('core').powerRadius!;
    expect([...g.power.previewReach(fp.x, fp.y, fp.w, fp.h, radius)]).toEqual([...g.power.nodeReach(g.coreEid)!]);
  });

  it('floor or door changes keep the cached floods; only wall changes redo them', () => {
    const g = game();
    const grid = g.station.grid;
    g.sim.step();
    const v = g.power.layoutVersion;
    grid.setKind(grid.index(10, 10), TileKind.Floor);
    g.sim.step();
    expect(g.power.layoutVersion).toBe(v);
    grid.setKind(grid.index(10, 10), TileKind.Wall);
    g.sim.step();
    expect(g.power.layoutVersion).not.toBe(v);
  });
});
