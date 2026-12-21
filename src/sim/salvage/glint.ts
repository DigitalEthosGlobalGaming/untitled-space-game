// Glinting debris (T117): very rarely a stream piece carries a prize only the player can win.
// The prize is chosen here, at spawn, and lives on the piece (`DebrisInstance.prize`), so it is
// saved with the field. Collectors ignore such pieces (tractorBeam.ts, hopper.ts).
import type { ItemDef } from '../../content/types.ts';
import type { Sim } from '../world.ts';
import type { DebrisField } from './debrisField.ts';
import type { DebrisInstance, LootDrop } from './types.ts';

export interface GlintTuning {
  /** Chance that an eligible stream piece glints. */
  chance: number;
  /** No glints before this tick. */
  minTick: number;
  /** Known prizes, by weight; quantity range inclusive. */
  prizes: readonly { item: string; weight: number; min: number; max: number }[];
  /** An item the station has not met yet but could at this stage (dropped when there is none). */
  newItem: { weight: number; min: number; max: number };
}

/** Maybe turn a freshly spawned stream piece into a glinting one. At most one is alive at a time. */
export function rollGlint(sim: Sim, field: DebrisField, d: DebrisInstance, t: GlintTuning): boolean {
  if (sim.tick < t.minTick || d.def.wreck || d.def.volatile) return false;
  if (field.list.some((o) => o.prize)) return false;
  if (!sim.rng.chance(t.chance)) return false;
  d.prize = pickPrize(sim, t);
  return true;
}

export function pickPrize(sim: Sim, t: GlintTuning): LootDrop {
  const { rng } = sim;
  const fresh = undiscoveredStageItems(sim);
  const options = t.prizes.map((p) => ({ ...p, fresh: false }));
  if (fresh.length > 0) options.push({ item: '', ...t.newItem, fresh: true });
  const p = rng.weightedPick(options, (o) => o.weight) ?? options[0]!;
  return { item: p.fresh ? rng.pick(fresh).id : p.item, qty: rng.int(p.min, p.max) };
}

/**
 * Items the station has not met but could get now: in the ambient stream's loot, smelted from a
 * known item once smelters are unlocked, or made by an unlocked recipe (in an unlocked machine)
 * from known items.
 */
export function undiscoveredStageItems(sim: Sim): ItemDef[] {
  const { registry: reg, research } = sim;
  const known = (id: string): boolean => research.isItemDiscovered(id);
  const reach = new Set<string>();
  for (const d of reg.debris.all()) {
    if (d.spawnWeight <= 0) continue;
    const table = reg.lootTables.get(d.lootTable);
    for (const e of [...table.entries, ...(table.guaranteed ?? [])]) reach.add(e.item);
  }
  const unlocked = reg.buildings.all().filter((b) => sim.isBuildingUnlocked(b.id));
  if (unlocked.some((b) => b.behaviours.includes('smelter')))
    for (const i of reg.items.all()) if (known(i.id)) for (const y of i.smeltsInto ?? []) reach.add(y.item);
  for (const b of unlocked)
    for (const r of reg.recipesFor(b.id))
      if (sim.isRecipeUnlocked(r.id) && r.inputs.every((i) => known(i.item))) for (const o of r.outputs) reach.add(o.item);
  return reg.items.all().filter((i) => reach.has(i.id) && !known(i.id));
}
