import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Game } from '../../game/game';
import { COLLECTOR } from '../../game/game';
import { BASIC_BUILDINGS, floorRect, giveCore, makeTestGame, placeBuilt, send, steps, unlock } from '../../game/testing';
import { NO_ROOM } from '../grid/rooms';
import { getBox } from '../inventory/inventory';
import { queryEntities } from '../ecs/world';
import { Pile } from '../logistics/piles';
import { initRapier } from '../physics/rapier';
import { TileKind } from '../grid/tileGrid';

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

describe('construction rules', () => {
  it('validates placement per def kind', () => {
    const g = game();
    const c = g.construction;
    // Platforms: open space attached to the structure.
    expect(c.canPlace('platform', 20, 24).ok).toBe(true);
    expect(c.canPlace('platform', 10, 10).reason).toBe('must connect to the station');
    expect(c.canPlace('platform', 22, 22).reason).toBe('needs open space');
    // Walls/doors: on a platform or on space next to the structure.
    expect(c.canPlace('wall', 22, 22).ok).toBe(true);
    expect(c.canPlace('door', 20, 24).ok).toBe(true);
    expect(c.canPlace('wall', 21, 21).reason).toBe('needs platform or space');
    // Buildings: on connected platforms, not on the Core.
    expect(c.canPlace('storage_crate', 22, 22).ok).toBe(true);
    expect(c.canPlace('storage_crate', 23, 23).reason).toBe('occupied');
    expect(c.canPlace(COLLECTOR, 20, 24).reason).toBe('needs platform');
    floorRect(g, 28, 28, 29, 29); // a detached island
    expect(c.canPlace('storage_crate', 28, 28).reason).toBe('must connect to the station');
    // Locked behind research.
    expect(c.canPlace('charger', 22, 22).reason).toBe('locked');
    expect(c.canPlace('storage_crate_large', 22, 22).reason).toBe('locked');
    g.sim.completeResearch('core_uplink');
    g.sim.completeResearch('power_distribution');
    g.sim.completeResearch('drone_chargers');
    expect(c.canPlace('charger', 22, 22).ok).toBe(true);
    // One blueprint per tile.
    expect(c.place('storage_crate', 22, 22)).toBeUndefined();
    expect(c.canPlace('wall', 22, 22).reason).toBe('blueprint already here');
  });

  it('drag-placed platform lines chain outward from the structure in any order', () => {
    const g = game();
    const tiles: [number, number][] = [
      [17, 24],
      [18, 24],
      [19, 24],
      [20, 24],
    ];
    expect(g.construction.placeMany('platform', tiles)).toBe(4);
    expect(g.construction.sites().length).toBe(4);
    const grid = g.station.grid;
    const site = (x: number) => g.construction.siteAt(grid.index(x, 24));
    for (const x of [17, 18, 19, 20]) {
      const input = getBox(g.sim.world, site(x), 'input')!;
      input.items.scrap_plate = 2;
    }
    // Only the attached end is buildable right now.
    expect(g.construction.siteReady(site(20))).toBe(true);
    expect(g.construction.siteReady(site(19))).toBe(false);
    expect(g.construction.completeSite(site(20))).toBe(true);
    expect(g.construction.siteReady(site(19))).toBe(true);
  });

  it('deconstruction marks tiles and buildings; cancelling unmarks; the Core and airlock are exempt', () => {
    const g = game();
    send(g, 'build.deconstruct', { x0: 21, y0: 21, x1: 26, y1: 26 });
    g.sim.step();
    const c = g.construction;
    const grid = g.station.grid;
    expect(c.isTileMarked(grid.index(21, 21))).toBe(true); // wall
    expect(c.isTileMarked(grid.index(22, 22))).toBe(false); // starting-station platform (T111)
    expect(c.isTileMarked(grid.index(23, 26))).toBe(false); // airlock
    expect(c.isBuildingMarked(g.coreEid)).toBe(false);
    expect(c.isTileMarked(grid.index(23, 23))).toBe(false); // under the Core
    send(g, 'build.cancelArea', { x0: 21, y0: 21, x1: 26, y1: 26 });
    g.sim.step();
    expect(c.deconTargets()).toEqual([]);
  });

  it('previewArea lists exactly what a deconstruct / unmark drag would affect, without changing state', () => {
    const g = game();
    const c = g.construction;
    const grid = g.station.grid;
    const before = c.previewArea(21, 21, 26, 26);
    expect(c.deconTargets()).toEqual([]); // read-only
    const keys = (l: { kind: string; x: number; y: number }[]) => l.map((t) => `${t.kind}:${t.x},${t.y}`).sort();
    send(g, 'build.deconstruct', { x0: 21, y0: 21, x1: 26, y1: 26 });
    g.sim.step();
    const marked = c.deconTargets().map((t) => c.targetFootprint(t)!);
    expect(keys(before)).toEqual(keys(marked.map((f) => ({ kind: 'tile', ...f })))); // only hull tiles in this rect
    expect(before.some((t) => t.x === 23 && t.y === 26)).toBe(false); // airlock exempt
    expect(c.previewArea(21, 21, 26, 26)).toEqual([]); // nothing left to mark
    expect(keys(c.previewArea(21, 21, 26, 26, true))).toEqual(keys(before));
    expect(c.isTileMarked(grid.index(21, 21))).toBe(true);
  });

  it('a deconstructed wall leaves a platform; a destroyed one leaves vacuum to rebuild', () => {
    const g = game(1);
    const grid = g.station.grid;
    const wall = grid.index(22, 21);
    send(g, 'build.deconstruct', { x0: 22, y0: 21, x1: 22, y1: 21 });
    steps(g, 400, () => grid.kinds[wall] !== TileKind.Wall);
    expect(grid.kinds[wall]).toBe(TileKind.Floor);
    const other = grid.index(24, 21);
    grid.damage(other, 1000);
    expect(grid.kinds[other]).toBe(TileKind.Vacuum);
    expect(g.construction.canPlace('wall', 24, 21).ok).toBe(true);
  });
});

describe('storage and power with drones', () => {
  it('drones move items from a priority-3 crate to a priority-7 crate', () => {
    const g = game(1);
    const low = placeBuilt(g, 'storage_crate', 22, 22);
    const high = placeBuilt(g, 'storage_crate', 25, 25);
    send(g, 'storage.configure', { entity: low, priority: 3, filter: null });
    send(g, 'storage.configure', { entity: high, priority: 7, filter: null });
    g.sim.step();
    getBox(g.sim.world, low, 'storage')!.items.wire = 6;
    steps(g, 800, () => (getBox(g.sim.world, high, 'storage')!.items.wire ?? 0) === 6);
    expect(getBox(g.sim.world, high, 'storage')!.items).toEqual({ wire: 6 });
    expect(getBox(g.sim.world, low, 'storage')!.items).toEqual({});
    // Clamped priority, validated filter.
    send(g, 'storage.configure', { entity: high, priority: 99, filter: 'nope' });
    g.sim.step();
    expect(g.sim.commandResults[0]!.ok).toBe(false);
    expect(getBox(g.sim.world, high, 'storage')!.priority).toBe(10);
  });

  it('a collector outside every power node has no power and does not pull', () => {
    const g = game();
    const near = placeBuilt(g, COLLECTOR, 20, 20);
    const far = placeBuilt(g, COLLECTOR, 6, 6);
    steps(g, 3);
    expect(g.power.status(near)).toBe('powered');
    expect(g.power.status(far)).toBe('disconnected');
    expect(g.collectorPowered(far)).toBe(false);
    const em = g.salvage.tractor.getEmitter(g.emitterByEid.get(far)!)!;
    expect(em.capacity).toBe(0);
  });
});

describe('door over a wall (T20)', () => {
  it('is valid on a built wall; cancelling leaves the wall; building swaps it and refunds the wall', () => {
    const g = game();
    const c = g.construction;
    const grid = g.station.grid;
    const i = grid.index(21, 23); // west wall of the starter ring
    expect(grid.kinds[i]).toBe(TileKind.Wall);
    expect(c.canPlace('door', 21, 23).ok).toBe(true);
    expect(c.canPlace('wall', 21, 23).reason).toBe('needs platform or space');
    expect(c.canPlace('door', 21, 21).ok).toBe(true); // corners too: still a wall tile

    // Cancel: the wall is untouched, nothing dropped.
    expect(c.place('door', 21, 23)).toBeUndefined();
    expect(grid.kinds[i]).toBe(TileKind.Wall);
    expect(c.cancelAt(21, 23)).toBe(true);
    expect(grid.kinds[i]).toBe(TileKind.Wall);
    expect(queryEntities(g.sim.world, [Pile]).length).toBe(0);

    // Build it: one job, door time + wall removal time.
    expect(c.place('door', 21, 23)).toBeUndefined();
    const site = c.siteAt(i);
    expect(c.replacesWall(site)).toBe(true);
    const door = g.buildingDef('door');
    const wall = g.buildingDef('wall');
    expect(c.buildTime(site)).toBeCloseTo(door.buildTime + wall.buildTime * c.tuning.deconstructTimeFactor);
    const input = getBox(g.sim.world, site, 'input')!;
    for (const k of door.buildCost) input.items[k.item] = k.qty;
    g.station.rooms.update();
    const inside = g.station.rooms.roomAt(grid.index(22, 23))!;
    expect(inside.exposed).toBe(false);
    expect(c.completeSite(site)).toBe(true);
    expect(grid.kinds[i]).toBe(TileKind.Door);
    // The wall's deconstruction refund lands as a pile.
    const piles = queryEntities(g.sim.world, [Pile]);
    const dropped: Record<string, number> = {};
    for (const p of piles) for (const [k, n] of Object.entries(getBox(g.sim.world, p, 'output')!.items)) dropped[k] = (dropped[k] ?? 0) + n;
    expect(dropped).toEqual(Object.fromEntries(c.refundOf(wall).map((r) => [r.item, r.qty])));
    // Rooms still work: a closed door bounds the room, which stays sealed.
    g.station.rooms.update();
    expect(g.station.rooms.roomId[i]).toBe(NO_ROOM);
    expect(g.station.rooms.roomAt(grid.index(22, 23))!.exposed).toBe(false);
  });

  it('a drone builds a door blueprint placed over a wall', () => {
    const g = game(1);
    for (const k of g.buildingDef('door').buildCost) giveCore(g, k.item, k.qty);
    send(g, 'build.placeMany', { building: 'door', tiles: [[26, 23]] });
    const grid = g.station.grid;
    const i = grid.index(26, 23);
    steps(g, 2000, () => grid.kinds[i] === TileKind.Door);
    expect(grid.kinds[i]).toBe(TileKind.Door);
  });
});

describe('open sky (T39)', () => {
  it('solar panels need open sky; walled in later they make no power', () => {
    const g = game();
    unlock(g, ['solar_panel']);
    const c = g.construction;
    const grid = g.station.grid;
    // Inside the starter ring: enclosed.
    expect(grid.openSkyMask()[grid.index(22, 22)]).toBe(0);
    expect(grid.openSkyMask()[grid.index(27, 23)]).toBe(1);
    // Outside platforms east of the ring: open.
    floorRect(g, 27, 22, 31, 25);
    expect(c.canPlace('solar_panel', 28, 23).ok).toBe(true);
    const panel = placeBuilt(g, 'solar_panel', 28, 23);
    g.sim.step();
    expect(g.power.noSky(panel)).toBe(false);
    const gen0 = g.power.networkOf(panel)!.generation;

    // Wall the platforms in (the ring's east wall is the fourth side).
    for (let x = 27; x <= 32; x++) for (const y of [21, 26]) grid.setKind(grid.index(x, y), TileKind.Wall);
    for (let y = 22; y <= 25; y++) grid.setKind(grid.index(32, y), TileKind.Wall);
    // Walls stop power (T72): a door in the ring's east wall keeps the panel on the Core's network.
    grid.setKind(grid.index(26, 23), TileKind.Door);
    expect(c.canPlace('solar_panel', 30, 22).reason).toBe('needs open sky');
    g.sim.step();
    g.sim.step();
    expect(g.power.noSky(panel)).toBe(true);
    expect(g.power.networkOf(panel)!.generation).toBeCloseTo(gen0 - g.buildingDef('solar_panel').powerSupply!);

    // A door counts as closed: still enclosed. Breaching the hull opens the sky again.
    grid.setKind(grid.index(32, 23), TileKind.Door);
    expect(g.power.noSky(panel)).toBe(true);
    grid.setKind(grid.index(32, 23), TileKind.Vacuum);
    expect(g.power.noSky(panel)).toBe(false);
    expect(c.canPlace('solar_panel', 30, 22).ok).toBe(true);
  });
});
