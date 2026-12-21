import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { SimEventMap } from '../../core/events';
import type { Game } from '../../game/game';
import { floorRect, giveCore, makeTestGame, placeBuilt, send, steps, unlock } from '../../game/testing';
import { loadSnapshot, parseSnapshot, serializeSnapshot, snapshotSim } from '../../save/serializer';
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

function game(seed: string | number = 'production'): Game {
  const g = makeTestGame({ seed });
  games.push(g);
  return g;
}

function collect<K extends keyof SimEventMap & string>(g: Game, type: K): SimEventMap[K][] {
  const out: SimEventMap[K][] = [];
  g.sim.events.on(type, (p) => void out.push(p));
  return out;
}

/** A 2×2 machine just south of the starter airlock (inside the Core's power reach). */
function machineOutside(g: Game, def: string): number {
  floorRect(g, 23, 27, 23, 27); // step out of the airlock
  const eid = placeBuilt(g, def, 22, 28);
  g.sim.step(); // power sync
  return eid;
}

function smeltRun(seed: string | number, units: number): Record<string, number> {
  const g = game(seed);
  const s = machineOutside(g, 'smelter');
  getBox(g.sim.world, s, 'input')!.items.scrap_plate = units;
  steps(g, 20 * 2 * units + 40);
  return { ...getBox(g.sim.world, s, 'output')!.items };
}

describe('smelting (T104)', () => {
  it('turns scrap into iron (and sometimes copper) by the item chances, deterministically by seed', () => {
    const a = smeltRun('smelt-a', 5);
    const b = smeltRun('smelt-a', 5);
    expect(a).toEqual(b);
    expect(a.iron).toBeGreaterThanOrEqual(5); // 1–2 iron per scrap plate, always
    expect(a.iron).toBeLessThanOrEqual(10);
    for (const k of Object.keys(a)) expect(['iron', 'copper']).toContain(k);
    // Over many seeds both outcomes of the 15% copper roll show up.
    const copper = [1, 2, 3, 4, 5, 6, 7, 8].map((s) => smeltRun(s, 4).copper ?? 0);
    expect(copper.some((c) => c > 0)).toBe(true);
    expect(copper.some((c) => c === 0)).toBe(true);
  });

  it('works one unit per smeltTime, reports progress, and emits smelter.smelted', () => {
    const g = game();
    const s = machineOutside(g, 'smelter');
    const events = collect(g, 'smelter.smelted');
    getBox(g.sim.world, s, 'input')!.items.wire = 2; // smeltTime 1
    steps(g, 10);
    const info = g.production.machineInfo(s)!;
    expect(info.status).toBe('working');
    expect(info.current).toBe('wire');
    expect(info.duration).toBe(1);
    expect(info.progress).toBeGreaterThan(0.4);
    expect(info.progress).toBeLessThan(0.6);
    steps(g, 40);
    expect(events.map((e) => [e.item, e.outputs])).toEqual([
      ['wire', [{ item: 'copper', qty: 1 }]],
      ['wire', [{ item: 'copper', qty: 1 }]],
    ]);
    expect(g.production.machineInfo(s)!.status).toBe('noInput');
    expect(g.sim.research.isItemDiscovered('copper')).toBe(true);
  });

  it('stops when unpowered', () => {
    const g = game();
    // Far outside the Core's power reach: no network.
    floorRect(g, 2, 2, 3, 3);
    const s = placeBuilt(g, 'smelter', 2, 2);
    getBox(g.sim.world, s, 'input')!.items.scrap_plate = 3;
    steps(g, 100);
    const info = g.production.machineInfo(s)!;
    expect(info.status).toBe('unpowered');
    expect(info.powered).toBe(false);
    expect(info.progress).toBe(0);
    expect(getBox(g.sim.world, s, 'output')!.items).toEqual({});
    expect(getBox(g.sim.world, s, 'input')!.items.scrap_plate).toBe(3);
  });

  it('logistics feeds it: drones bring the accepted input and haul the raw metal away', () => {
    const g = game();
    const s = machineOutside(g, 'smelter');
    g.drones.spawnDrone();
    giveCore(g, 'gear', 4);
    send(g, 'smelter.setInput', { building: s, item: 'gear' });
    g.sim.step();
    expect(g.production.state(s)!.accept).toBe('gear');
    expect(getBox(g.sim.world, s, 'input')!.caps).toEqual({ gear: 6 });
    // Gear -> iron (always 1). Iron goes back to the Core (no crates) once smelted.
    steps(g, 1500, () => g.itemCount('iron') >= 4);
    expect(g.itemCount('iron')).toBe(4);
    expect(g.itemCount('gear')).toBe(0);
  });

  it('input setting: any smeltable, none, and validation', () => {
    const g = game();
    const s = machineOutside(g, 'smelter');
    const box = getBox(g.sim.world, s, 'input')!;
    expect(g.production.state(s)!.accept).toBe('scrap_plate'); // default
    send(g, 'smelter.setInput', { building: s, item: null });
    g.sim.step();
    expect(Object.keys(box.caps!).sort()).toEqual(['circuit', 'gear', 'scrap_plate', 'wire']);
    send(g, 'smelter.setInput', { building: s, item: 'none' });
    g.sim.step();
    expect(box.caps).toEqual({});
    expect(g.production.machineInfo(s)!.status).toBe('off');
    send(g, 'smelter.setInput', { building: s, item: 'data_core' });
    send(g, 'smelter.setInput', { building: g.coreEid, item: 'wire' });
    g.sim.step();
    expect(g.sim.commandResults.map((r) => r.error)).toEqual(["'data_core' can't be smelted", 'not a smelter']);
  });

  it('smeltInfo describes every item: chances, quantities, time', () => {
    const g = game();
    const info = g.production.smeltInfo('scrap_plate')!;
    expect(info.smeltable).toBe(true);
    expect(info.time).toBe(2);
    expect(info.yields).toEqual([
      { item: 'iron', chance: 1, min: 1, max: 2 },
      { item: 'copper', chance: 0.15, min: 1, max: 1 },
    ]);
    expect(info.expected).toEqual([
      { item: 'iron', qty: 1.5 },
      { item: 'copper', qty: 0.15 },
    ]);
    expect(g.production.smeltInfo('iron')!.smeltable).toBe(false);
    expect(g.production.smeltInfo('nope')).toBeUndefined();
    expect(g.production.smeltableItems()).toEqual(['circuit', 'gear', 'scrap_plate', 'wire']);
  });
});

describe('fabrication (T105)', () => {
  it('crafter.setRecipe: locked until researched, then runs inputs -> outputs over time with power', () => {
    const g = game();
    const f = machineOutside(g, 'fabricator');
    expect(g.production.machineInfo(f)!.status).toBe('noRecipe');
    send(g, 'crafter.setRecipe', { building: f, recipe: 'steel_plate' });
    g.sim.step();
    expect(g.sim.commandResults[0]!.error).toBe('locked');
    unlock(g, ['fabricator']);
    g.sim.completeResearch('fabrication'); // steel plate, copper coil, fuel cell
    send(g, 'crafter.setRecipe', { building: f, recipe: 'steel_plate' });
    g.sim.step();
    expect(g.production.state(f)!.recipe).toBe('steel_plate');
    const input = getBox(g.sim.world, f, 'input')!;
    expect(input.caps).toEqual({ iron: 4 }); // 2 crafts' worth
    expect(g.production.missingInputs(f)).toEqual([{ item: 'iron', qty: 2 }]);
    expect(g.production.machineInfo(f)!.missing).toEqual([{ item: 'iron', qty: 2 }]);
    input.items.iron = 3;
    const crafted = collect(g, 'crafter.crafted');
    steps(g, 75); // 4 s recipe = 80 ticks
    expect(g.production.machineInfo(f)!.progress).toBeGreaterThan(0.9);
    expect(crafted).toEqual([]);
    steps(g, 10);
    expect(crafted.map((c) => [c.recipe, c.outputs])).toEqual([['steel_plate', [{ item: 'steel_plate', qty: 1 }]]]);
    expect(input.items.iron).toBe(1);
    expect(getBox(g.sim.world, f, 'output')!.items).toEqual({ steel_plate: 1 });
    expect(g.production.machineInfo(f)!.status).toBe('noInput');
  });

  it('changing recipe moves delivered inputs to the output; bad recipes are rejected', () => {
    const g = game();
    const f = machineOutside(g, 'fabricator');
    unlock(g, ['fabricator']);
    g.sim.completeResearch('fabrication');
    send(g, 'crafter.setRecipe', { building: f, recipe: 'copper_coil' });
    g.sim.step();
    getBox(g.sim.world, f, 'input')!.items.copper = 1;
    send(g, 'crafter.setRecipe', { building: f, recipe: 'steel_plate' });
    send(g, 'crafter.setRecipe', { building: f, recipe: 'processor' }); // Precision Fabrication not done
    send(g, 'crafter.setRecipe', { building: f, recipe: 'nope' });
    g.sim.step();
    expect(g.sim.commandResults.map((r) => r.error)).toEqual([undefined, 'locked', "unknown recipe 'nope'"]);
    expect(getBox(g.sim.world, f, 'input')!.items).toEqual({});
    expect(getBox(g.sim.world, f, 'output')!.items).toEqual({ copper: 1 });
    expect(g.production.recipesFor(f).map((r) => [r.recipe.id, r.unlocked])).toContainEqual(['steel_plate', true]);
    expect(g.production.recipesFor(f).map((r) => [r.recipe.id, r.unlocked])).toContainEqual(['processor', false]);
  });

  it('leaves a reserve of scrap in stock for building', () => {
    const g = game();
    const f = machineOutside(g, 'fabricator');
    unlock(g, ['fabricator']);
    g.drones.spawnDrone();
    giveCore(g, 'scrap_plate', 16);
    send(g, 'crafter.setRecipe', { building: f, recipe: 'press_gear' });
    steps(g, 1600);
    expect(g.itemCount('scrap_plate')).toBe(10);
    expect(g.itemCount('gear')).toBe(2);
  });

  it('logistics delivers recipe inputs and hauls the product away', () => {
    const g = game();
    const f = machineOutside(g, 'fabricator');
    unlock(g, ['fabricator']);
    g.sim.completeResearch('fabrication');
    g.drones.spawnDrone();
    giveCore(g, 'copper', 4);
    send(g, 'crafter.setRecipe', { building: f, recipe: 'copper_coil' });
    steps(g, 2000, () => g.itemCount('copper_coil') >= 2);
    expect(g.itemCount('copper_coil')).toBe(2);
    expect(g.itemCount('copper')).toBe(0);
  });

  it('machine state survives a save round-trip', () => {
    const g = game();
    const f = machineOutside(g, 'fabricator');
    unlock(g, ['fabricator']);
    g.sim.completeResearch('fabrication');
    send(g, 'crafter.setRecipe', { building: f, recipe: 'steel_plate' });
    g.sim.step();
    getBox(g.sim.world, f, 'input')!.items.iron = 2;
    steps(g, 30);
    const before = g.production.machineInfo(f)!;
    const h = game();
    loadSnapshot(h.sim, parseSnapshot(serializeSnapshot(snapshotSim(g.sim))));
    expect(h.production.machineInfo(f)).toEqual(before);
    steps(g, 20);
    steps(h, 20);
    expect(h.production.machineInfo(f)).toEqual(g.production.machineInfo(f));
  });
});
