import { describe, expect, it } from 'vitest';
import { loadBaseContent } from '../../content/index.ts';
import { salvageContentFromRegistry } from './content.ts';

describe('salvage content adapter', () => {
  const { defs, lootTables } = salvageContentFromRegistry(loadBaseContent().registry);

  it('builds every registry debris with shape, value and hazards', () => {
    const byId = new Map(defs.map((d) => [d.id, d]));
    expect(byId.get('rubble')?.shape).toEqual({ kind: 'ball', radius: 0.45 });
    expect(byId.get('hull_chunk')?.shape.kind).toBe('box');
    expect(byId.get('volatile_canister')?.volatile?.maxPullSpeed).toBe(3);
    expect(byId.get('derelict_wreck')?.wreck).toBe(true);
    expect(byId.get('derelict_wreck')?.spawnWeight).toBe(0);
  });

  it('maps rolls, guaranteed drops and empty weight', () => {
    const wreck = lootTables.find((t) => t.id === 'derelict_wreck_loot')!;
    expect(wreck.rolls).toEqual([3, 5]);
    expect(wreck.guaranteed?.[0]?.item).toBe('data_core');
    const crate = lootTables.find((t) => t.id === 'cargo_crate_loot')!;
    expect(crate.entries.some((e) => e.item === '' && e.weight === 2)).toBe(true);
  });
});
