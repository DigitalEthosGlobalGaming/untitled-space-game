import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { TileKind } from '../sim/grid/tileGrid';
import { initRapier } from '../sim/physics/rapier';
import { COLLECTOR, type Game } from './game';
import { makeTestGame, placeBuilt, steps } from './testing';

beforeAll(async () => {
  await initRapier();
});

const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

function game(seed = 'structure-strikes'): Game {
  const g = makeTestGame({ seed });
  games.push(g);
  return g;
}

type Wrecked = { eid: number; cause: string; tile: number; building: number };
function watchWrecks(g: Game): Wrecked[] {
  const out: Wrecked[] = [];
  g.sim.events.on('salvage.wrecked', (e) => out.push(e));
  return out;
}

describe('collector power (T80)', () => {
  it('draws its standby power while idle and more while its beam holds a piece', () => {
    const g = game();
    const col = placeBuilt(g, COLLECTOR, 17, 22); // world (-6.5, -1.5), inside the Core's power radius
    steps(g, 2);
    const base = g.sim.modifiers.getStat(COLLECTOR, 'powerUse');
    const beam = g.sim.modifiers.getStat(COLLECTOR, 'beamPower');
    expect(base).toBeGreaterThan(0);
    expect(beam).toBeGreaterThan(0);
    expect(g.power.system.getDemand(col)).toBe(base);
    expect(g.collectorPowered(col)).toBe(true); // idle and powered: ready to grab

    const id = g.salvage.field.spawn('rubble', -11.5, -3.5, 0, 0, 0, g.sim.tick, 0, 0, 0);
    steps(g, 40, () => g.salvage.tractor.locks.has(id));
    expect(g.salvage.tractor.locks.has(id)).toBe(true);
    g.sim.step();
    expect(g.power.system.getDemand(col)).toBe(base + beam);

    steps(g, 400, () => !g.salvage.field.get(id));
    g.sim.step();
    expect(g.power.system.getDemand(col)).toBe(base);
  });
});

describe('debris that hits station structure is wrecked (T81)', () => {
  it('a piece drifting into a wall is destroyed and the wall takes damage', () => {
    const g = game();
    const grid = g.station.grid;
    const tile = grid.index(21, 24); // west wall of the starter room
    const before = grid.integrity[tile]!;
    const wrecks = watchWrecks(g);
    let hits = 0;
    g.sim.events.on('salvage.hullHit', (e) => e.tile === tile && hits++);
    const id = g.salvage.field.spawn('hull_chunk', -9, 0.5, 4, 0, 0, g.sim.tick, 0, 4, 0);
    steps(g, 120, () => wrecks.length > 0);
    expect(wrecks).toHaveLength(1);
    expect(wrecks[0]).toMatchObject({ eid: id, cause: 'hull', tile, building: -1 });
    expect(g.salvage.field.get(id)).toBeUndefined();
    expect(hits).toBe(1);
    expect(grid.integrity[tile]!).toBeLessThan(before);
    // Gone for good: no more hits from it.
    steps(g, 40);
    expect(hits).toBe(1);
  });

  it('a free piece that touches a building on its platform is destroyed', () => {
    const g = game();
    const crate = placeBuilt(g, 'storage_crate', 10, 24); // world (-13.5, 0.5), off the station
    steps(g, 2);
    const wrecks = watchWrecks(g);
    const id = g.salvage.field.spawn('rubble', -20, 0.5, 3, 0, 0, g.sim.tick, 0, 3, 0);
    steps(g, 200, () => wrecks.length > 0);
    expect(wrecks).toHaveLength(1);
    expect(wrecks[0]).toMatchObject({ eid: id, cause: 'building', building: crate });
  });

  it('a piece pulled into a collector zone past a wall is caught, not destroyed', () => {
    const g = game();
    const col = placeBuilt(g, COLLECTOR, 17, 24); // world (-6.5, 0.5)
    // A wall tile inside the catch zone, between the collector and the piece (world x -9..-8).
    const wall = g.station.grid.index(15, 24);
    g.station.grid.setKind(wall, TileKind.Wall);
    steps(g, 2);
    expect(g.collectorPowered(col)).toBe(true);
    const wrecks = watchWrecks(g);
    let caught: number | undefined;
    g.sim.events.on('salvage.captured', (e) => (caught = e.catcher));
    const id = g.salvage.field.spawn('hull_chunk', -12.5, 0.5, 0, 0, 0, g.sim.tick, 0, 0, 0);
    steps(g, 400, () => caught !== undefined || wrecks.length > 0);
    expect(wrecks).toHaveLength(0);
    expect(caught).toBe(col);
    expect(g.salvage.field.get(id)).toBeUndefined();
  });

  it('pieces pulled to the Core are still caught, never wrecked on its hull', () => {
    const g = game();
    const wrecks = watchWrecks(g);
    let caught = 0;
    g.sim.events.on('salvage.captured', () => caught++);
    for (const [x, z] of [[-12, 0], [0, -12], [10, 8]] as const) {
      const id = g.salvage.field.spawn('rubble', x, z, 0, 0, 0, g.sim.tick, 0, 0, 0);
      g.sim.step();
      g.salvage.tractor.lock(g.salvage.tractor.emitters[0]!.id, id);
      const n = caught;
      steps(g, 600, () => caught > n);
    }
    expect(caught).toBe(3);
    expect(wrecks).toHaveLength(0);
  });
});
