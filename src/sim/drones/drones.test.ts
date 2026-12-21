import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Game } from '../../game/game';
import { BASIC_BUILDINGS, floorRect, giveCore, makeTestGame, placeBuilt, send, steps, unlock } from '../../game/testing';
import type { GameOptions } from '../../game/config';
import { loadSnapshot, parseSnapshot, serializeSnapshot, snapshotSim } from '../../save/serializer';
import { Battery, Position } from '../ecs/components';
import { exists, queryEntities, store } from '../ecs/world';
import { TileKind } from '../grid/tileGrid';
import { getBox } from '../inventory/inventory';
import { dropPile, Pile } from '../logistics/piles';
import { initRapier } from '../physics/rapier';
import { isWalkable } from '../pathfinding/walkability';
import { Drone } from './drone';

beforeAll(async () => {
  await initRapier();
});

const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

function game(opts: Partial<GameOptions> = {}): Game {
  const g = makeTestGame(opts);
  unlock(g, BASIC_BUILDINGS);
  games.push(g);
  return g;
}

function spawnDroneAt(g: Game, tx: number, ty: number): number {
  const st = g.station;
  return g.sim.spawn('robot', 'drone', st.tileCenterX(tx), st.tileCenterZ(ty));
}

function tileXY(g: Game, eid: number): [number, number] {
  const pos = store(g.sim.world, Position);
  return [g.station.worldToTileX(pos.x[eid]!), g.station.worldToTileY(pos.y[eid]!)];
}

/** Assert every drone stands on a walkable tile every tick. */
function stepsWalkable(g: Game, n: number, until?: () => boolean): number {
  const grid = g.station.grid;
  for (let i = 0; i < n; i++) {
    g.sim.step();
    for (const d of g.drones.drones()) {
      const [x, y] = tileXY(g, d);
      expect(isWalkable(grid, grid.index(x, y), 0), `drone ${d} on blocked tile ${x},${y} at tick ${g.sim.tick}`).toBe(true);
    }
    if (until?.()) return i + 1;
  }
  return n;
}

describe('drones', () => {
  it('construction: blueprint -> material request -> delivery -> built', () => {
    const g = game({ drones: { startingDrones: 1 } });
    giveCore(g, 'scrap_plate', 6);
    const grid = g.station.grid;
    const tile = grid.index(23, 27); // just outside the airlock
    send(g, 'build.placeMany', { building: 'platform', tiles: [[23, 27]] });
    g.sim.step();
    const site = g.construction.siteAt(tile);
    expect(site).toBeGreaterThan(0);
    const input = getBox(g.sim.world, site, 'input')!;
    expect(input.caps).toEqual({ scrap_plate: 2 });

    let delivered = -1;
    let completed = false;
    g.sim.events.on('drone.dropoff', (e) => e.to === site && (delivered = g.sim.tick));
    g.sim.events.on('construction.completed', () => (completed = true));
    stepsWalkable(g, 600, () => completed);
    expect(delivered).toBeGreaterThan(0);
    expect(completed).toBe(true);
    expect(grid.kinds[tile]).toBe(TileKind.Floor);
    expect(g.itemCount('scrap_plate')).toBe(4);
    expect(g.construction.siteAt(tile)).toBe(-1);
  });

  it('chained platforms are built outward and cancelling refunds delivered items as a pile', () => {
    const g = game({ drones: { startingDrones: 2 } });
    giveCore(g, 'scrap_plate', 12);
    const grid = g.station.grid;
    send(g, 'build.placeMany', {
      building: 'platform',
      tiles: [
        [23, 29],
        [23, 28],
        [23, 27],
      ],
    });
    g.sim.step();
    expect(g.construction.sites().length).toBe(3);
    // The outer two chain from the first: waiting, not unreachable.
    for (const s of g.construction.sites()) expect(g.drones.siteStatus(s)).toBe('waitingMaterials');
    stepsWalkable(g, 1500, () => g.construction.sites().length === 0);
    for (const y of [27, 28, 29]) expect(grid.kinds[grid.index(23, y)]).toBe(TileKind.Floor);

    // A cancelled, part-delivered blueprint drops what it got.
    send(g, 'build.place', { building: 'storage_crate', x: 23, y: 28, rotation: 0 });
    g.sim.step();
    const site = g.construction.siteAt(grid.index(23, 28));
    const input = getBox(g.sim.world, site, 'input')!;
    steps(g, 600, () => (input.items.scrap_plate ?? 0) >= 2);
    const got = input.items.scrap_plate ?? 0;
    expect(got).toBeGreaterThan(0);
    send(g, 'build.cancel', { x: 23, y: 28 });
    g.sim.step();
    const piles = queryEntities(g.sim.world, [Pile]);
    const total = [...piles].reduce((n, p) => n + (getBox(g.sim.world, p, 'output')!.items.scrap_plate ?? 0), 0);
    expect(total).toBeGreaterThanOrEqual(got);
  });

  it('deconstruction drops 50% of the cost as a pile on the drone tile, then a drone hauls it away', () => {
    const g = game({ drones: { startingDrones: 1 } });
    const crate = placeBuilt(g, 'storage_crate', 22, 22); // 4 scrap + 1 gear -> 2 scrap
    let pileTile = -1;
    let droneTile = -1;
    g.sim.events.on('pile.dropped', (e) => {
      pileTile = e.tile;
      const d = g.drones.drones()[0]!;
      const [x, y] = tileXY(g, d);
      droneTile = g.station.grid.index(x, y);
    });
    send(g, 'build.deconstruct', { x0: 22, y0: 22, x1: 22, y1: 22 });
    stepsWalkable(g, 400, () => pileTile >= 0);
    expect(exists(g.sim.world, crate) && g.station.grid.getBuilding(crate)).toBeFalsy();
    expect(pileTile).toBe(droneTile);
    const pile = [...queryEntities(g.sim.world, [Pile])][0]!;
    expect(getBox(g.sim.world, pile, 'output')!.items).toEqual({ scrap_plate: 2 });

    // No crate: the drone hauls the pile into the Core.
    stepsWalkable(g, 600, () => g.itemCount('scrap_plate') === 2);
    expect(queryEntities(g.sim.world, [Pile]).length).toBe(0);
    expect(g.itemCount('scrap_plate')).toBe(2);
  });

  it('damaged walls are repaired with drone energy, not items', () => {
    const g = game({ drones: { startingDrones: 1 } });
    const grid = g.station.grid;
    const wall = grid.index(22, 21);
    grid.damage(wall, 60);
    const bat = store(g.sim.world, Battery);
    const d = g.drones.drones()[0]!;
    const before = bat.charge[d]!;
    stepsWalkable(g, 400, () => grid.integrity[wall] >= 100);
    expect(grid.integrity[wall]).toBe(100);
    expect(bat.charge[d]!).toBeLessThan(before - 4);
  });

  it('low drones recharge at the Core, at most 3 at a time', () => {
    const g = game({ drones: { startingDrones: 5 } });
    const bat = store(g.sim.world, Battery);
    for (const d of g.drones.drones()) bat.charge[d] = bat.capacity[d]! * 0.1;
    let maxCharging = 0;
    stepsWalkable(g, 2000, () => {
      const use = g.drones.chargerUse(g.coreEid);
      maxCharging = Math.max(maxCharging, use.charging);
      return [...g.drones.drones()].every((d) => bat.charge[d]! >= bat.capacity[d]! * 0.95);
    });
    expect(maxCharging).toBe(3);
    for (const d of g.drones.drones()) expect(bat.charge[d]!).toBeGreaterThan(bat.capacity[d]! * 0.9);
    expect(g.power.status(g.coreEid)).toBe('powered');
  });

  it('pathing: walls and storage block, piles, closed doors and other drones do not', () => {
    const g = game();
    const grid = g.station.grid;
    // A 1-wide corridor east of the station: x 28..36 at y 30, walls around it.
    floorRect(g, 28, 30, 36, 30);
    const crate = placeBuilt(g, 'storage_crate', 32, 30);
    const pf = g.drones.pathfinder;
    const start = grid.index(28, 30);
    const goal = grid.index(36, 30);
    expect(pf.findPathUncached(start, goal, 0)).toBeNull(); // storage blocks
    grid.removeBuilding(crate);
    g.sim.despawn(crate);
    dropPile(g.sim, grid.index(32, 30), 0, 0, [{ item: 'wire', qty: 1 }]);
    grid.setKind(grid.index(33, 30), TileKind.Door); // closed door: passable for drones
    const blocker = spawnDroneAt(g, 34, 30); // drones don't collide
    expect(exists(g.sim.world, blocker)).toBe(true);
    const path = pf.findPathUncached(start, goal, 0);
    expect(path?.tiles.length).toBe(9);
    grid.setKind(grid.index(35, 30), TileKind.Wall);
    expect(pf.findPathUncached(start, goal, 0)).toBeNull(); // walls block

    // A drone actually walks the corridor over the pile and through the other drone and door.
    grid.setKind(grid.index(35, 30), TileKind.Floor);
    const walker = spawnDroneAt(g, 28, 30);
    const target = placeBuilt(g, 'storage_crate', 37, 30);
    send(g, 'build.deconstruct', { x0: 37, y0: 30, x1: 37, y1: 30 });
    stepsWalkable(g, 600, () => !exists(g.sim.world, target) || !g.station.grid.getBuilding(target));
    expect(g.station.grid.getBuilding(target)).toBeUndefined();
    const [wx] = tileXY(g, walker);
    const [bx] = tileXY(g, blocker);
    expect(Math.max(wx, bx)).toBe(36);
  });

  it('build reach includes diagonals (and reach is a stat)', () => {
    const g = game();
    // Island: target crate at (30,22) boxed in orthogonally by crates; only diagonals are free.
    floorRect(g, 28, 20, 32, 24);
    const target = placeBuilt(g, 'storage_crate', 30, 22);
    for (const [x, y] of [
      [29, 22],
      [31, 22],
      [30, 21],
      [30, 23],
    ] as const)
      placeBuilt(g, 'storage_crate', x, y);
    const d = spawnDroneAt(g, 28, 20);
    send(g, 'build.deconstruct', { x0: 30, y0: 22, x1: 30, y1: 22 });
    let at: [number, number] | null = null;
    g.sim.events.on('construction.deconstructed', () => (at = tileXY(g, d)));
    stepsWalkable(g, 400, () => at !== null);
    expect(at).not.toBeNull();
    const [x, y] = at!;
    expect(Math.abs(x - 30)).toBe(1);
    expect(Math.abs(y - 22)).toBe(1);
    void target;

    // Reach is a modifiable stat.
    const fp = { x: 30, y: 22, w: 1, h: 1 };
    const from = g.station.grid.index(28, 20);
    g.sim.modifiers.add('test', [{ stat: 'reach', op: 'add', value: 1, scope: { kind: 'def', id: 'drone' } }]);
    expect(g.drones.reach).toBe(2);
    const s = g.drones.standTile(fp, from);
    expect(Math.max(Math.abs(g.station.grid.xOf(s) - 30), Math.abs(g.station.grid.yOf(s) - 22))).toBe(2);
  });

  it('a blueprint reachable only diagonally is built from the diagonal tile', () => {
    const g = game({ drones: { startingDrones: 1 } });
    giveCore(g, 'scrap_plate', 6);
    const grid = g.station.grid;
    // (22,27): orthogonal neighbours are the ring wall and space; the airlock (23,26) is diagonal.
    send(g, 'build.place', { building: 'platform', x: 22, y: 27, rotation: 0 });
    g.sim.step();
    const site = g.construction.siteAt(grid.index(22, 27));
    expect(g.drones.siteStatus(site)).toBe('waitingMaterials');
    const d = g.drones.drones()[0]!;
    let at: [number, number] | null = null;
    g.sim.events.on('construction.completed', () => (at = tileXY(g, d)));
    stepsWalkable(g, 800, () => at !== null);
    expect(at).toEqual([23, 26]);
    expect(grid.kinds[grid.index(22, 27)]).toBe(TileKind.Floor);
  });

  it('unreachable blueprints report unreachable, get no deliveries and no path requests', () => {
    const g = game({ drones: { startingDrones: 1 } });
    giveCore(g, 'scrap_plate', 12);
    const grid = g.station.grid;
    // An island floor tile touching the station only at a corner (no corner cutting), and a
    // blueprint off it; another blueprint against the outside of the west wall.
    grid.setKind(grid.index(22, 27), TileKind.Floor);
    send(g, 'build.place', { building: 'platform', x: 21, y: 27, rotation: 0 });
    send(g, 'build.place', { building: 'platform', x: 20, y: 23, rotation: 0 });
    g.sim.step();
    const island = g.construction.siteAt(grid.index(21, 27));
    const west = g.construction.siteAt(grid.index(20, 23));
    expect(g.drones.siteStatus(island)).toBe('unreachable');
    expect(g.drones.siteStatus(west)).toBe('unreachable');

    const d = g.drones.drones()[0]!;
    const mind = () => store(g.sim.world, Drone).mind[d]!;
    let delivered = 0;
    g.sim.events.on('drone.dropoff', (e) => (e.to === island || e.to === west) && delivered++);
    let requests = 0;
    for (let i = 0; i < 600; i++) {
      g.sim.step();
      const t = mind().task;
      expect(t?.kind === 'build' && (t.site === island || t.site === west)).toBe(false);
      if (mind().nav?.pending) requests++;
    }
    expect(delivered).toBe(0);
    expect(g.construction.sites().length).toBe(2);
    expect(g.drones.siteStatus(island)).toBe('unreachable');
    expect(requests).toBe(0);

    // Open the wall next to the island: the blueprint becomes reachable and gets built.
    grid.setKind(grid.index(22, 26), TileKind.Floor);
    g.sim.step();
    expect(g.drones.siteStatus(island)).toBe('waitingMaterials');
    stepsWalkable(g, 800, () => g.construction.siteAt(grid.index(21, 27)) < 0);
    expect(grid.kinds[grid.index(21, 27)]).toBe(TileKind.Floor);
    expect(g.drones.siteStatus(west)).toBe('unreachable');
  });

  it('a drone lost mid-job releases its reservations and drops its cargo as a pile', () => {
    const g = game({ drones: { startingDrones: 1 } });
    giveCore(g, 'scrap_plate', 6);
    send(g, 'build.place', { building: 'platform', x: 23, y: 27, rotation: 0 });
    const d = g.drones.drones()[0]!;
    const mind = () => store(g.sim.world, Drone).mind[d]!;
    steps(g, 400, () => mind().carry !== null);
    expect(mind().carry).toEqual({ item: 'scrap_plate', qty: 2 });
    const site = g.construction.siteAt(g.station.grid.index(23, 27));
    expect(getBox(g.sim.world, site, 'input')!.in).toEqual({ scrap_plate: 2 });
    g.sim.despawn(d);
    expect(g.logistics.size).toBe(0);
    expect(getBox(g.sim.world, site, 'input')!.in).toEqual({});
    const piles = [...queryEntities(g.sim.world, [Pile])];
    expect(piles.length).toBe(1);
    expect(getBox(g.sim.world, piles[0]!, 'output')!.items).toEqual({ scrap_plate: 2 });
  });

  it('the Core builds a drone from its menu command, feeding the order from its output', () => {
    const g = game();
    send(g, 'core.buildDrone', {});
    g.sim.step();
    expect(g.sim.commandResults[0]!.error).toBe('cannot afford');
    for (const [item, qty] of [
      ['scrap_plate', 4],
      ['wire', 2],
      ['gear', 2],
      ['circuit', 1],
    ] as const)
      giveCore(g, item, qty);
    expect(g.drones.canAffordDrone()).toBe(true);
    send(g, 'core.buildDrone', {});
    let built = -1;
    g.sim.events.on('drone.fabricated', (e) => (built = e.eid));
    steps(g, 5, () => built >= 0);
    expect(built).toBeGreaterThan(0);
    expect(g.drones.droneCount).toBe(1);
    expect(g.itemCount('scrap_plate')).toBe(0);
  });

  it('save round-trip with drones mid-job restores identical state and continues identically', () => {
    const mk = (seed: string) => game({ seed, drones: { startingDrones: 3 } });
    const a = mk('drones-save');
    giveCore(a, 'scrap_plate', 30);
    giveCore(a, 'gear', 5);
    placeBuilt(a, 'storage_crate', 25, 22);
    a.station.grid.damage(a.station.grid.index(21, 23), 40);
    send(a, 'build.placeMany', {
      building: 'platform',
      tiles: [
        [23, 27],
        [23, 28],
        [24, 27],
      ],
    });
    send(a, 'build.place', { building: 'storage_crate', x: 22, y: 25, rotation: 0 });
    // Run until someone is carrying and someone is mid-path.
    steps(a, 400, () => [...a.drones.drones()].some((d) => store(a.sim.world, Drone).mind[d]!.carry !== null));
    steps(a, 7);
    const minds = [...a.drones.drones()].map((d) => store(a.sim.world, Drone).mind[d]!);
    expect(minds.some((m) => m.task !== null)).toBe(true);
    expect(a.logistics.size).toBeGreaterThan(0);

    const json = serializeSnapshot(snapshotSim(a.sim));
    const b = mk('other');
    expect(loadSnapshot(b.sim, parseSnapshot(json))).toEqual([]);
    expect(snapshotSim(b.sim)).toEqual(snapshotSim(a.sim));
    for (let i = 0; i < 400; i++) {
      a.sim.step();
      b.sim.step();
    }
    expect(snapshotSim(b.sim)).toEqual(snapshotSim(a.sim));
    expect(a.construction.sites().length).toBeLessThan(4);
  });
});
