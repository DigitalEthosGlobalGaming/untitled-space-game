import { describe, expect, it } from 'vitest';
import { Rng } from '../core/rng';
import { createBaseBehaviours } from './base';
import { baseContent } from './base';
import { defineBuilding, defineItem, defineResearch } from './define';
import { isSmeltable, rollLoot, rollSmelt } from './loot';
import { loadBaseContent } from './index';
import { Modifiers } from './modifiers';
import { ContentValidationError, createRegistry } from './registry';

describe('content registry', () => {
  it('loads and validates base content', () => {
    const { registry } = loadBaseContent();
    expect(registry.items.has('data_core')).toBe(true);
    expect(registry.buildings.get('core').unbuildable).toBe(true);
    expect(registry.recipesFor('fabricator').map((r) => r.id)).toContain('press_gear');
    expect(registry.recipesFor('smelter')).toHaveLength(0);
    expect(registry.version).toBe('base@2');
    expect(registry.items.at(registry.items.indexOf('gear')).id).toBe('gear');
  });

  it('reports dangling references, duplicates and cycles', () => {
    const behaviours = createBaseBehaviours();
    const bad = {
      id: 'bad',
      version: '0',
      items: [defineItem({ id: 'thing', name: 'T', smeltsInto: [{ item: 'nope', chance: 1, min: 1, max: 1 }] })],
      buildings: [defineBuilding({ id: 'thing', name: 'Dup', behaviours: ['missing_behaviour'] })],
      research: [
        defineResearch({ id: 'a', name: 'A', branch: 'x', prerequisites: ['b'], cost: [{ item: 'ghost', qty: 1 }] }),
        defineResearch({ id: 'b', name: 'B', branch: 'x', prerequisites: ['a'], cost: [], unlocks: { buildings: ['zzz'] } }),
      ],
    };
    let err: ContentValidationError | undefined;
    try {
      createRegistry([baseContent, bad], { behaviourIds: behaviours.ids() });
    } catch (e) {
      err = e as ContentValidationError;
    }
    expect(err).toBeInstanceOf(ContentValidationError);
    const text = err!.problems.join('\n');
    expect(text).toMatch(/unknown item 'nope'/);
    expect(text).toMatch(/used by both/);
    expect(text).toMatch(/unknown behaviour 'missing_behaviour'/);
    expect(text).toMatch(/unknown item 'ghost'/);
    expect(text).toMatch(/unlocks unknown building 'zzz'/);
    expect(text).toMatch(/research cycle/);
  });

  it('makes smeltability explicit and rolls loot deterministically', () => {
    const { registry } = loadBaseContent();
    expect(isSmeltable(registry.items.get('scrap_plate'))).toBe(true);
    expect(isSmeltable(registry.items.get('data_core'))).toBe(false);
    const a = rollLoot(registry.lootTables.get('hull_chunk_loot'), new Rng(5));
    const b = rollLoot(registry.lootTables.get('hull_chunk_loot'), new Rng(5));
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThan(0);
    const iron = rollSmelt(registry.items.get('gear'), new Rng(1));
    expect(iron).toEqual([{ item: 'iron', qty: 1 }]);
  });
});

describe('model paths', () => {
  it('every model named by a building, robot, item or debris def is a file under public/assets', () => {
    const onDisk = new Set(Object.keys(import.meta.glob('../../public/assets/**/*.glb')).map((k) => k.replace('../../public/assets/', '')));
    const { registry } = loadBaseContent();
    const named = [
      ...registry.buildings.all().map((d) => d.model),
      ...registry.robots.all().map((d) => d.model),
      ...registry.items.all().map((d) => d.model),
      ...registry.debris.all().flatMap((d) => d.models ?? []),
    ].filter((p) => p !== undefined);
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter((p) => !onDisk.has(p))).toEqual([]);
  });
});

describe('base tier loot', () => {
  it('only drops scrap, wire, gear, circuit and data (raw materials are a later tier)', () => {
    const { registry } = loadBaseContent();
    const allowed = new Set(['scrap_plate', 'wire', 'gear', 'circuit', 'data_core']);
    for (const t of registry.lootTables.all()) {
      for (const e of t.entries) expect(allowed.has(e.item), `${t.id}: ${e.item}`).toBe(true);
      for (const e of t.guaranteed ?? []) expect(allowed.has(e.item), `${t.id}: ${e.item}`).toBe(true);
    }
    // Still defined for later.
    for (const id of ['silicon', 'iron', 'copper', 'gold']) expect(registry.items.has(id)).toBe(true);
  });
});

describe('Modifiers', () => {
  it('resolves base x (1 + pct) with scopes and caches/invalidate', () => {
    const { registry } = loadBaseContent();
    const m = new Modifiers(registry);
    expect(m.getStat('collector', 'powerUse')).toBe(5);
    expect(m.getStat('collector', 'beamPower')).toBe(4);
    expect(m.getStat('core', 'beamSpeed')).toBe(7);
    m.add('research:efficient_collectors', registry.research.get('efficient_collectors').modifiers);
    expect(m.getStat('collector', 'beamPower')).toBeCloseTo(3);
    expect(m.getStat('collector', 'powerUse')).toBe(5);
    expect(m.getStat('core', 'powerUse')).toBe(0);
    m.add('research:compressed_stacking', registry.research.get('compressed_stacking').modifiers);
    expect(m.getStat('storage_crate', 'storageCapacity')).toBeCloseTo(15);
    expect(m.getStat('collector', 'storageCapacity')).toBe(0);
    m.add('research:tractor_tuning', registry.research.get('tractor_tuning').modifiers);
    expect(m.getStat('core', 'beamSpeed')).toBeCloseTo(8.4);
    m.add('research:salvage_collectors', registry.research.get('salvage_collectors').modifiers);
    expect(m.getStat('core', 'beamRange')).toBe(20);
    m.add('event:x', [{ stat: 'beamPower', op: 'mul', value: 2, scope: { kind: 'tag', tag: 'collector' } }]);
    expect(m.getStat('collector', 'beamPower')).toBeCloseTo(6);
    m.remove('research:efficient_collectors');
    expect(m.getStat('collector', 'beamPower')).toBe(8);
    const m2 = new Modifiers(registry);
    m2.setState(JSON.parse(JSON.stringify(m.getState())));
    expect(m2.getStat('collector', 'beamPower')).toBe(8);
  });
});
