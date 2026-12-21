import { describe, expect, it } from 'vitest';
import { loadBaseContent } from './index';
import { isSmeltable } from './loot';

/** Integrity of the smelting / fabrication / airlock / combustion content (T102–T106). */
describe('industry content', () => {
  const { registry } = loadBaseContent();
  const items = registry.items.all();
  const research = registry.research.all();
  const costs = (pred: (id: string) => boolean) =>
    [...research.flatMap((r) => r.cost), ...registry.buildings.all().flatMap((b) => b.buildCost)].filter((c) => pred(c.item));

  it('every salvaged component can be smelted, only into raw materials', () => {
    for (const id of ['scrap_plate', 'wire', 'gear', 'circuit']) expect([id, isSmeltable(registry.items.get(id))]).toEqual([id, true]);
    for (const it of items.filter(isSmeltable))
      for (const y of it.smeltsInto!) expect([it.id, y.item, registry.items.get(y.item).tags.includes('raw')]).toEqual([it.id, y.item, true]);
    // Fabricated components and raw materials are not smeltable.
    for (const it of items.filter((i) => i.tags.includes('fabricated') || i.tags.includes('raw'))) expect([it.id, isSmeltable(it)]).toEqual([it.id, false]);
  });

  it('every fabricated component has a recipe from raw materials (or other components) and a use', () => {
    const fabricated = items.filter((i) => i.tags.includes('fabricated')).map((i) => i.id);
    expect(fabricated.length).toBeGreaterThanOrEqual(5);
    for (const id of fabricated) {
      const recipes = registry.recipes.all().filter((r) => r.outputs.some((o) => o.item === id));
      expect([id, recipes.length > 0]).toEqual([id, true]);
      for (const r of recipes) for (const i of r.inputs) expect(registry.items.get(i.item).tags.some((t) => ['raw', 'fabricated', 'salvage'].includes(t))).toBe(true);
      // Used by a building, research, a recipe or as fuel.
      const used =
        costs((i) => i === id).length > 0 || registry.recipes.all().some((r) => r.inputs.some((i) => i.item === id)) || (registry.items.get(id).fuel ?? 0) > 0;
      expect([id, used]).toEqual([id, true]);
    }
    // Every fabricated recipe is unlocked by some research node and made in the fabricator.
    for (const r of registry.recipes.all().filter((x) => !x.startsUnlocked)) {
      expect([r.id, research.some((n) => n.unlocks.recipes?.includes(r.id))]).toEqual([r.id, true]);
      expect(registry.recipesFor('fabricator')).toContain(r);
    }
  });

  it('smelter, fabricator, airlock, combustion generator and improved solar are real buildings unlocked by research', () => {
    for (const id of ['smelter', 'fabricator', 'airlock', 'combustion_generator', 'solar_panel_mk2']) {
      const b = registry.buildings.get(id);
      expect([id, !!b.placeholder]).toEqual([id, false]);
      expect([id, research.some((n) => n.unlocks.buildings?.includes(id))]).toEqual([id, true]);
    }
    expect(registry.buildings.get('airlock')).toMatchObject({ group: 'Structure', tile: 'airlock' });
    expect(registry.buildings.get('combustion_generator').behaviours).toEqual(['combustion_generator']);
  });

  it('research past Smelting costs raw metals; the late nodes cost fabricated components', () => {
    const raw = new Set(items.filter((i) => i.tags.includes('raw')).map((i) => i.id));
    const fab = new Set(items.filter((i) => i.tags.includes('fabricated')).map((i) => i.id));
    const after = (root: string): string[] => research.filter((n) => n.prerequisites.includes(root)).map((n) => n.id);
    for (const id of after('smelting')) expect([id, registry.research.get(id).cost.some((c) => raw.has(c.item))]).toEqual([id, true]);
    for (const id of ['airlocks', 'combustion_power', 'advanced_solar', 'reinforced_crates', 'drone_coprocessors'])
      expect([id, registry.research.get(id).cost.some((c) => fab.has(c.item))]).toEqual([id, true]);
    // Every raw metal and component a node costs is obtainable before it: smelting/fabrication unlocks come first.
    expect(registry.research.get('smelting').cost.every((c) => !raw.has(c.item) && !fab.has(c.item))).toBe(true);
  });

  it('fuel and ejecta content', () => {
    expect(items.filter((i) => (i.fuel ?? 0) > 0).map((i) => i.id).sort()).toEqual(['fuel_cell', 'scrap_plate']);
    for (const id of ['lost_drone', 'ejected_cargo']) expect(registry.debris.get(id).spawnWeight).toBe(0);
  });
});
