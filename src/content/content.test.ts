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
    expect(registry.version).toBe('base@1');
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

describe('Modifiers', () => {
  it('resolves base x (1 + pct) with scopes and caches/invalidate', () => {
    const { registry } = loadBaseContent();
    const m = new Modifiers(registry);
    expect(m.getStat('smelter', 'powerUse')).toBe(40);
    expect(m.getStat('core', 'beamSpeed')).toBe(7);
    m.add('research:efficient_machines', registry.research.get('efficient_machines').modifiers);
    expect(m.getStat('smelter', 'powerUse')).toBeCloseTo(34);
    expect(m.getStat('fabricator', 'powerUse')).toBeCloseTo(17);
    m.add('research:hot_crucibles', registry.research.get('hot_crucibles').modifiers);
    expect(m.getStat('smelter', 'speed')).toBeCloseTo(1.25);
    expect(m.getStat('fabricator', 'speed')).toBe(1);
    m.add('research:tractor_tuning', registry.research.get('tractor_tuning').modifiers);
    expect(m.getStat('core', 'beamSpeed')).toBeCloseTo(8.75);
    expect(m.getStat('core', 'beamRange')).toBe(22);
    m.add('event:x', [{ stat: 'powerUse', op: 'mul', value: 2, scope: { kind: 'tag', tag: 'smelter' } }]);
    expect(m.getStat('smelter', 'powerUse')).toBeCloseTo(68);
    m.remove('research:efficient_machines');
    expect(m.getStat('smelter', 'powerUse')).toBe(80);
    const m2 = new Modifiers(registry);
    m2.setState(JSON.parse(JSON.stringify(m.getState())));
    expect(m2.getStat('smelter', 'powerUse')).toBe(80);
  });
});
