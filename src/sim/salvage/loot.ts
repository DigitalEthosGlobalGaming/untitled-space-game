import { pickWeightedIndex, randInt, stochasticRound } from './random.ts';
import type { LootDrop, LootTable, Rng } from './types.ts';

/**
 * Roll a loot table. Quantities are drawn from each entry's [min, max], scaled by `multiplier`
 * (clean-catch bonus) with stochastic rounding, and merged per item in first-seen order.
 */
export function rollLoot(table: LootTable, rng: Rng, multiplier = 1): LootDrop[] {
  const out: LootDrop[] = [];
  const add = (item: string, qty: number) => {
    if (qty <= 0) return;
    for (const d of out) {
      if (d.item === item) {
        d.qty += qty;
        return;
      }
    }
    out.push({ item, qty });
  };
  if (table.guaranteed) {
    for (const g of table.guaranteed) add(g.item, stochasticRound(rng, randInt(rng, g.min, g.max) * multiplier));
  }
  const rolls = typeof table.rolls === 'number' ? table.rolls : randInt(rng, table.rolls[0], table.rolls[1]);
  for (let r = 0; r < rolls; r++) {
    const i = pickWeightedIndex(rng, table.entries);
    if (i < 0) break;
    const e = table.entries[i];
    add(e.item, stochasticRound(rng, randInt(rng, e.min, e.max) * multiplier));
  }
  return out;
}
