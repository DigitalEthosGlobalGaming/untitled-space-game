/**
 * Pure helpers that roll content-defined randomness with the sim RNG.
 */
import type { Rng } from '../core/rng';
import type { ChanceYield, ItemDef, ItemQty, LootTableDef, RecipeDef } from './types';

/** Merge duplicate items, preserving first-seen order. */
function merge(out: ItemQty[]): ItemQty[] {
  const m = new Map<string, number>();
  for (const s of out) m.set(s.item, (m.get(s.item) ?? 0) + s.qty);
  return [...m].map(([item, qty]) => ({ item, qty }));
}

export function rollLoot(table: LootTableDef, rng: Rng): ItemQty[] {
  const rolls = rng.int(table.rolls.min, table.rolls.max);
  const empty = table.emptyWeight ?? 0;
  const out: ItemQty[] = [];
  for (const g of table.guaranteed ?? []) {
    const qty = rng.int(g.min, g.max);
    if (qty > 0) out.push({ item: g.item, qty });
  }
  for (let i = 0; i < rolls; i++) {
    const total = empty + table.entries.reduce((s, e) => s + e.weight, 0);
    if (empty > 0 && rng.next() * total < empty) continue;
    const e = rng.weightedPick(table.entries, (x) => x.weight);
    if (!e) continue;
    const qty = rng.int(e.min, e.max);
    if (qty > 0) out.push({ item: e.item, qty });
  }
  return merge(out);
}

export function rollYields(yields: readonly ChanceYield[], rng: Rng): ItemQty[] {
  const out: ItemQty[] = [];
  for (const y of yields) {
    if (!rng.chance(y.chance)) continue;
    const qty = rng.int(y.min, y.max);
    if (qty > 0) out.push({ item: y.item, qty });
  }
  return merge(out);
}

export function isSmeltable(item: ItemDef): boolean {
  return (item.smeltsInto?.length ?? 0) > 0;
}

/** Smelt one unit of an item. Empty array if not smeltable (or unlucky). */
export function rollSmelt(item: ItemDef, rng: Rng): ItemQty[] {
  return rollYields(item.smeltsInto ?? [], rng);
}

export function rollRecipeOutputs(recipe: RecipeDef, rng: Rng): ItemQty[] {
  const out: ItemQty[] = [];
  for (const o of recipe.outputs) if (rng.chance(o.chance ?? 1)) out.push({ item: o.item, qty: o.qty });
  return merge(out);
}
