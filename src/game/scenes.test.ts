/** T133: every test scene builds, and does what the to-do list says to look for in it. */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { SimEventMap } from '../core/events';
import { doorActsAsAirlock } from '../sim/atmosphere/autoAirlock';
import { Building } from '../sim/ecs/components';
import { queryEntities } from '../sim/ecs/world';
import { TileKind } from '../sim/grid/tileGrid';
import { getBox } from '../sim/inventory/inventory';
import { initRapier } from '../sim/physics/rapier';
import { Game } from './game';
import { buildScene, SCENES, sceneDef, sceneGameOptions } from './scenes';
import { send, steps } from './testing';

beforeAll(async () => {
  await initRapier();
});

const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

function scene(id: string): Game {
  const def = sceneDef(id)!;
  const g = new Game(sceneGameOptions(def, { seed: `scene-${id}`, think: { budgetMs: Infinity } }));
  games.push(g);
  g.newGame();
  buildScene(g, def);
  return g;
}

function find(g: Game, def: string): number[] {
  return [...queryEntities(g.sim.world, [Building])].filter((e) => g.sim.defOf(e)?.id === def);
}

function collect<K extends keyof SimEventMap>(g: Game, type: K): SimEventMap[K][] {
  const out: SimEventMap[K][] = [];
  g.sim.events.on(type, (e) => void out.push(e));
  return out;
}

const status = (g: Game, eid: number) => g.production.machineInfo(eid)!.status;

describe('test scenes', () => {
  it.each(SCENES.map((s) => s.id))('%s: builds, runs, and all its powered buildings have power', (id) => {
    const g = scene(id);
    steps(g, 60);
    expect(g.drones.droneCount).toBeGreaterThan(0);
    const dark = [...queryEntities(g.sim.world, [Building])].filter((e) => (g.buildingDef(g.sim.defOf(e)!.id).powerUse ?? 0) > 0 && g.power.status(e) !== 'powered');
    expect(dark.map((e) => g.sim.defOf(e)!.id)).toEqual([]);
  });

  it('smelting: iron and copper come out and are put away', () => {
    const g = scene('smelting');
    const smelted = collect(g, 'smelter.smelted');
    steps(g, 20 * 60);
    expect(smelted.length).toBeGreaterThan(5);
    const iron = find(g, 'storage_crate').map((e) => getBox(g.sim.world, e, 'storage')!.items.iron ?? 0);
    expect(Math.max(...iron)).toBeGreaterThan(0);
  });

  it('fabrication: every recipe can be made and carried away', () => {
    for (const r of scene('fabrication').sim.registry.recipes.all()) {
      const g = scene('fabrication');
      const [fab] = find(g, 'fabricator');
      send(g, 'crafter.setRecipe', { building: fab!, recipe: r.id });
      const out = r.outputs[0]!.item;
      const boxes = find(g, 'storage_crate').map((e) => getBox(g.sim.world, e, 'storage')!).filter((b) => b.filter === null);
      const n = steps(g, 20 * 90, () => boxes.some((b) => (b.items[out] ?? 0) > 0));
      expect([r.id, n < 20 * 90]).toEqual([r.id, true]);
    }
  });

  it('combustion: one runs and uses up air, the other has none; the debug fire starts in the running one', () => {
    const g = scene('combustion');
    const gens = find(g, 'combustion_generator');
    const o2 = () => g.production.machineInfo(gens[0]!)!.o2;
    steps(g, 20);
    const start = o2()!;
    steps(g, 20 * 40);
    expect(gens.map((e) => status(g, e))).toEqual(['working', 'noAir']);
    expect(o2()).toBeLessThan(start);
    const fires = collect(g, 'generator.fire');
    send(g, 'debug.startFire', {});
    steps(g, 2);
    expect(fires.map((f) => f.eid)).toEqual([gens[0]]);
    expect(status(g, gens[0]!)).toBe('onFire');
  });

  it('recycler: off until set, then the drone walks right up to it', () => {
    const g = scene('recycler');
    const [rec] = find(g, 'recycler');
    steps(g, 20);
    expect(status(g, rec!)).toBe('off');
    const done = collect(g, 'recycler.recycled');
    send(g, 'recycler.setItem', { building: rec!, item: 'gear' });
    const input = () => Object.values(getBox(g.sim.world, rec!, 'input')!.items).reduce((a, b) => a + b, 0);
    steps(g, 20 * 60, () => input() > 0);
    expect(input()).toBeGreaterThan(0);
    expect(distance(g, g.drones.drones()[0]!, g.station.grid.getBuilding(rec!)!)).toBe(1);
    steps(g, 20 * 20, () => done.length > 0);
    expect(done.length).toBeGreaterThan(0);
  });

  it('nearest source: the fabricator is only fed from the crate beside it', () => {
    const g = scene('nearest_source');
    const [fab] = find(g, 'fabricator');
    const [near] = find(g, 'storage_crate_large');
    const from = new Set<number>();
    steps(g, 20 * 60, () => {
      for (const j of g.logistics.list()) if (j.to === fab && j.from >= 0) from.add(j.from);
      return false;
    });
    expect([...from]).toEqual([near]);
  });

  it('power surge: can be triggered at once', () => {
    const g = scene('power_surge');
    const surges = collect(g, 'power.surge');
    steps(g, 20);
    send(g, 'debug.triggerEvent', { id: 'power_surge', warn: true });
    steps(g, 20 * 10);
    expect(surges.length).toBe(1);
  });

  it('doors: only the door to space is an airlock, drones use them all, and no air is lost', () => {
    const g = scene('doors');
    const { grid, rooms, atmosphere } = g.station;
    steps(g, 5);
    const doors: string[] = [];
    for (let i = 0; i < grid.kinds.length; i++) if (grid.kinds[i] === TileKind.Door && doorActsAsAirlock(grid, rooms, i)) doors.push(`${grid.xOf(i)},${grid.yOf(i)}`);
    expect(doors).toEqual(['17,28']);
    const crafted = collect(g, 'crafter.crafted');
    const [store] = find(g, 'storage_crate_large').filter((e) => getBox(g.sim.world, e, 'storage')!.filter === 'gear');
    steps(g, 20 * 120, () => (getBox(g.sim.world, store!, 'storage')!.items.gear ?? 0) > 0);
    expect(crafted.length).toBeGreaterThan(0);
    expect(getBox(g.sim.world, store!, 'storage')!.items.gear).toBeGreaterThan(0);
    steps(g, 20 * 120);
    // An open doorway spreads the air over one more tile; it comes back when the door shuts.
    const sealed = [...rooms.allRooms()].filter((r) => !r.exposed);
    expect(Math.min(...sealed.map((r) => atmosphere.getPressure(r.id)))).toBeGreaterThan(0.95);
  });

  it('core reach: each tier is left to research, for free', () => {
    const g = scene('core_reach');
    steps(g, 2);
    const ranges = [g.coreEmitter()!.range];
    for (const node of ['core_reach_1', 'core_reach_2', 'core_reach_3']) {
      expect(g.sim.research.isUnlocked(node)).toBe(false);
      send(g, 'research.start', { node });
      steps(g, 2);
      ranges.push(g.coreEmitter()!.range);
    }
    expect(ranges).toEqual([20, 24, 30, 38]);
  });

  it('drone contact: goods are handed over by contact, blueprints built from two tiles away', () => {
    const g = scene('drone_contact');
    expect(g.drones.reach).toBe(2);
    const hauls: number[] = [];
    const crates = [...find(g, 'storage_crate_large'), ...find(g, 'storage_crate'), ...find(g, 'fabricator')].map((e) => g.station.grid.getBuilding(e)!);
    const near = (e: { eid: number }) => void hauls.push(Math.min(...crates.map((fp) => distance(g, e.eid, fp))));
    g.sim.events.on('drone.pickup', near);
    g.sim.events.on('drone.dropoff', near);
    const builds: number[] = [];
    const seen = new Map<number, string>();
    steps(g, 20 * 60, () => {
      for (const d of g.drones.drones()) {
        const t = g.drones.mind(d)?.task;
        if (t?.kind !== 'build' || t.phase !== 'work' || seen.get(d) === `${t.site}`) continue;
        seen.set(d, `${t.site}`);
        builds.push(distance(g, d, g.construction.siteFootprint(t.site)));
      }
      return false;
    });
    expect(Math.max(...builds)).toBe(2);
    expect(hauls.length).toBeGreaterThan(5);
    expect(new Set(hauls)).toEqual(new Set([1]));
  });
});

function tile(g: Game, eid: number): [number, number] {
  const t = g.drones.tileOf(eid);
  return [g.station.grid.xOf(t), g.station.grid.yOf(t)];
}

function distance(g: Game, eid: number, fp: { x: number; y: number; w: number; h: number }): number {
  const [x, y] = tile(g, eid);
  return Math.max(fp.x - x, x - (fp.x + fp.w - 1), fp.y - y, y - (fp.y + fp.h - 1), 0);
}
