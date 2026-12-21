/**
 * Item codex data (T126), derived from the content defs: what an item is used in, what it turns
 * into and where it comes from. Read-only, no DOM. Anything the station hasn't met yet (an
 * undiscovered item, a locked building or recipe, hidden research) is `known: false`: the screen
 * shows that something is there, never its name.
 */
import { isResearchRevealed } from '../../content/research';
import type { ChanceYield } from '../../content/types';
import type { Game } from '../../game/game';

export interface CodexLine {
  /** What kind of link this is: 'build', 'craft', 'research', 'fuel', 'smelt', 'recycle', 'salvage'. */
  kind: string;
  name: string;
  /** Item to show an icon for. */
  item?: string;
  /** Quantity, chance or machine. */
  note?: string;
  known: boolean;
}

export interface CodexEntry {
  id: string;
  name: string;
  description: string;
  usedIn: CodexLine[];
  becomes: CodexLine[];
  sources: CodexLine[];
}

function amount(y: Pick<ChanceYield, 'chance' | 'min' | 'max'>): string {
  const n = y.min === y.max ? `×${y.min}` : `×${y.min}–${y.max}`;
  return y.chance >= 1 ? n : `${n} · ${Math.round(y.chance * 100)}%`;
}

export function codexEntry(game: Game, id: string): CodexEntry {
  const { sim } = game;
  const reg = sim.registry;
  const def = reg.items.get(id);
  const found = (item: string): boolean => sim.research.isItemDiscovered(item);
  const nameOf = (item: string): string => reg.items.get(item).name;
  const buildings = reg.buildings.all().filter((b) => !b.placeholder);
  const usedIn: CodexLine[] = [];
  const becomes: CodexLine[] = [];
  const sources: CodexLine[] = [];

  // Built from it.
  for (const b of buildings) {
    const c = b.unbuildable ? undefined : b.buildCost.find((q) => q.item === id);
    if (c) usedIn.push({ kind: 'build', name: b.name, note: `×${c.qty}`, known: sim.isBuildingUnlocked(b.id) });
  }
  for (const r of reg.robots.all()) {
    const c = r.buildCost.find((q) => q.item === id);
    if (c) usedIn.push({ kind: 'build', name: r.name, note: `×${c.qty}`, known: sim.isRobotUnlocked(r.id) });
  }
  // Crafting, both ways.
  for (const r of reg.recipes.all()) {
    const machines = buildings.filter((b) => reg.recipesFor(b.id).includes(r));
    const known = sim.isRecipeUnlocked(r.id) && machines.some((b) => sim.isBuildingUnlocked(b.id));
    const c = r.inputs.find((q) => q.item === id);
    if (c) {
      const out = r.outputs[0]?.item;
      usedIn.push({ kind: 'craft', name: r.name, note: `×${c.qty}`, known, ...(out ? { item: out } : {}) });
    }
    const made = r.outputs.find((q) => q.item === id);
    if (made) sources.push({ kind: 'craft', name: machines[0]?.name ?? r.name, note: `×${made.qty}`, known });
  }
  // Research.
  for (const d of reg.research.all()) {
    const c = d.cost.find((q) => q.item === id);
    if (c) usedIn.push({ kind: 'research', name: d.name, note: `×${c.qty}`, known: isResearchRevealed(d, sim.research) });
  }
  // Fuel.
  if (def.fuel)
    for (const b of buildings)
      if (b.behaviours.includes('combustion_generator')) usedIn.push({ kind: 'fuel', name: b.name, note: `${def.fuel} s`, known: sim.isBuildingUnlocked(b.id) });

  // Smelting and recycling, both ways.
  for (const y of def.smeltsInto ?? []) becomes.push({ kind: 'smelt', name: nameOf(y.item), item: y.item, note: amount(y), known: found(y.item) });
  for (const i of reg.items.all())
    if (i.smeltsInto?.some((y) => y.item === id)) sources.push({ kind: 'smelt', name: i.name, item: i.id, known: found(i.id) });
  const scrap = game.production.tuning.recyclerOutput;
  for (const b of buildings) {
    if (!b.behaviours.includes('recycler')) continue;
    const known = sim.isBuildingUnlocked(b.id);
    const stat = (s: string): number => sim.modifiers.getStat(b.id, s);
    if (id === scrap) sources.push({ kind: 'recycle', name: b.name, known });
    else if (stat('scrapQty') > 0 && stat('scrapChance') > 0) {
      const qty = Math.floor(stat('scrapQty'));
      becomes.push({ kind: 'recycle', name: nameOf(scrap), item: scrap, note: amount({ chance: stat('scrapChance'), min: qty, max: qty }), known: known && found(scrap) });
    }
  }

  // Salvage: debris whose loot can hold it.
  for (const d of reg.debris.all()) {
    const t = reg.lootTables.get(d.lootTable);
    if ([...t.entries, ...(t.guaranteed ?? [])].some((e) => e.item === id && e.max > 0)) sources.push({ kind: 'salvage', name: d.name, known: true });
  }
  return { id, name: def.name, description: def.description ?? '', usedIn, becomes, sources };
}

/** Every item in catalogue order, and whether the station has met it. */
export function codexItems(game: Game): { id: string; found: boolean }[] {
  return game.sim.registry.items.all().map((d) => ({ id: d.id, found: game.sim.research.isItemDiscovered(d.id) }));
}
