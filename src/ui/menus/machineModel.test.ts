import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Game } from '../../game/game';
import { makeTestGame, placeBuilt, unlock } from '../../game/testing';
import { initRapier } from '../../sim/physics/rapier';
import { buildCatalog, unlockedGroups } from '../build/catalog';
import { fuelChoices, itemTooltip, MACHINE_STATUS, recipeRows, seconds, smeltLine, smelterChoices, yieldText } from './machineModel';

beforeAll(async () => {
  await initRapier();
});

const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

function game(): Game {
  const g = makeTestGame({ seed: 'machine-ui' });
  games.push(g);
  return g;
}

describe('machine panel model (T104/T105)', () => {
  it('writes yields as text: sure yields by quantity, chance yields by chance', () => {
    const g = game();
    expect(yieldText(g, [{ item: 'iron', chance: 1, min: 1, max: 2 }, { item: 'copper', chance: 0.15, min: 1, max: 1 }])).toBe('iron 1–2 · copper 15%');
    expect(yieldText(g, [{ item: 'gold', chance: 0.05, min: 1, max: 3 }])).toBe('gold 1–3 (5%)');
    expect(smeltLine(g, 'scrap_plate')).toMatch(/^scrap → iron 1–2/);
    expect(smeltLine(g, 'iron')).toBeNull();
  });

  it('item tooltips say what an item smelts into and how long it burns', () => {
    const g = game();
    expect(itemTooltip(g, 'scrap_plate')).toContain('smelts into iron');
    expect(itemTooltip(g, 'scrap_plate')).toContain('fuel: burns 20 s');
    expect(itemTooltip(g, 'steel_plate')).toBe('Steel Plate');
  });

  it('lists a fabricator recipes with unlocked first, locked greyed, and the selection', () => {
    const g = game();
    unlock(g, ['fabricator']);
    g.sim.completeResearch('fabrication');
    const fab = placeBuilt(g, 'fabricator', 22, 28);
    let rows = recipeRows(g, fab);
    expect(rows.length).toBeGreaterThan(3);
    const firstLocked = rows.findIndex((r) => !r.unlocked);
    expect(firstLocked).toBeGreaterThan(0);
    expect(rows.slice(firstLocked).every((r) => !r.unlocked)).toBe(true);
    const steel = rows.find((r) => r.id === 'steel_plate')!;
    expect(steel.unlocked).toBe(true);
    expect(steel.inputs).toEqual([{ item: 'iron', qty: 2 }]);
    expect(steel.outputs).toEqual([{ item: 'steel_plate', qty: 1, chance: 1 }]);
    expect(rows.some((r) => r.selected)).toBe(false);
    expect(g.production.setRecipe(fab, 'steel_plate')).toBeUndefined();
    rows = recipeRows(g, fab);
    expect(rows.filter((r) => r.selected).map((r) => r.id)).toEqual(['steel_plate']);
  });

  it('offers none / any / each item for smelter input and generator fuel', () => {
    const g = game();
    expect(smelterChoices(g).slice(0, 2)).toEqual(['none', null]);
    expect(smelterChoices(g)).toContain('scrap_plate');
    const fuels = fuelChoices(g);
    expect(fuels.slice(0, 2).map((f) => f.item)).toEqual(['none', null]);
    expect(fuels.find((f) => f.item === 'fuel_cell')?.seconds).toBe(120);
  });

  it('has a label and tone for every status, and readable seconds', () => {
    for (const s of Object.values(MACHINE_STATUS)) expect(s.label.length).toBeGreaterThan(0);
    expect(MACHINE_STATUS.onFire.tone).toBe('bad');
    expect(seconds(4.2)).toBe('5 s');
    expect(seconds(125)).toBe('2 m 05 s');
  });
});

describe('build palette (T103)', () => {
  it('lists the airlock once researched, after the door', () => {
    const g = game();
    expect(unlockedGroups(g).flatMap((x) => x.entries).some((e) => e.def.id === 'airlock')).toBe(false);
    unlock(g, ['door', 'airlock']);
    const keys = buildCatalog(g).map((e) => e.key);
    expect(keys.indexOf('airlock')).toBeGreaterThan(keys.indexOf('door'));
    const entry = unlockedGroups(g).flatMap((x) => x.entries).find((e) => e.def.id === 'airlock');
    expect(entry?.brush).toBe('single');
  });
});
