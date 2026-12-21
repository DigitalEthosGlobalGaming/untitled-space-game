// Adapter: builds the salvage sim's resolved debris + loot defs from the content registry, so
// adding a debris type or loot table is a data entry in src/content/base/salvage.ts.
import type { ContentRegistry } from '../../content/registry';
import type { DebrisDef as ContentDebrisDef, LootTableDef } from '../../content/types';
import type { DebrisDef, LootTable } from './types.ts';

export function salvageDebrisFromContent(d: ContentDebrisDef): DebrisDef {
  const out: DebrisDef = {
    id: d.id,
    shape: d.shape ? { ...d.shape } : { kind: 'ball', radius: d.radius },
    mass: d.mass,
    spawnWeight: d.spawnWeight,
    value: d.value ?? 1,
    lootTable: d.lootTable,
  };
  if (d.wreck) out.wreck = true;
  if (d.volatile) out.volatile = { ...d.volatile };
  if (d.restitution !== undefined) out.restitution = d.restitution;
  return out;
}

export function salvageLootFromContent(t: LootTableDef): LootTable {
  const entries = t.entries.map((e) => ({ ...e }));
  // "Roll nothing" becomes an entry that yields zero items (rollLoot skips qty <= 0).
  if (t.emptyWeight && t.emptyWeight > 0) entries.push({ item: '', weight: t.emptyWeight, min: 0, max: 0 });
  const out: LootTable = {
    id: t.id,
    rolls: t.rolls.min === t.rolls.max ? t.rolls.min : [t.rolls.min, t.rolls.max],
    entries,
  };
  if (t.guaranteed?.length) out.guaranteed = t.guaranteed.map((g) => ({ ...g }));
  return out;
}

export function salvageContentFromRegistry(registry: ContentRegistry): { defs: DebrisDef[]; lootTables: LootTable[] } {
  return {
    defs: registry.debris.all().map(salvageDebrisFromContent),
    lootTables: registry.lootTables.all().map(salvageLootFromContent),
  };
}
