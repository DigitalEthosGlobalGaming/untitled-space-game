/**
 * What the machine panels (T104/T105) and item tooltips show, as plain data: status label and
 * tone per machine status, smelt yields as text, a fabricator's recipe rows, fuel choices.
 * Read-only over sim state; no DOM, so it tests headless.
 */
import type { ChanceYield, ItemQty } from '../../content/types';
import type { Game } from '../../game/game';
import type { MachineInfo, MachineStatus } from '../../sim/production/production';
import { itemName, type Tone } from './inspect';

/** Status pill text and colour for each machine status. */
export const MACHINE_STATUS: Record<MachineStatus, { label: string; tone: Tone }> = {
  working: { label: 'working', tone: 'good' },
  noInput: { label: 'waiting for input', tone: 'warn' },
  noRecipe: { label: 'no recipe set', tone: 'warn' },
  noFuel: { label: 'no fuel', tone: 'warn' },
  noAir: { label: 'no air: needs O₂ in the room', tone: 'bad' },
  onFire: { label: 'on fire', tone: 'bad' },
  burnt: { label: 'burnt out: needs repair', tone: 'bad' },
  unpowered: { label: 'no power', tone: 'bad' },
  outputFull: { label: 'output full', tone: 'warn' },
  off: { label: 'off', tone: 'info' },
};

/** Status text; a machine held back by the stock reserve says so instead of just "waiting". */
export function statusLabel(game: Game, mi: MachineInfo): string {
  if (mi.status === 'noInput') {
    const wanted = mi.kind === 'crafter' ? mi.missing.map((m) => m.item) : mi.accept ? [mi.accept] : [];
    for (const item of wanted) {
      const keep = game.production.reserveFor(mi.eid, item);
      if (keep > 0 && game.stockCount(item) <= keep) return `keeping ${keep} ${itemName(game, item)} for building`;
    }
  }
  return MACHINE_STATUS[mi.status].label;
}

const pct = (p: number) => `${Math.round(p * 100)}%`;
const range = (min: number, max: number) => (min === max ? `${min}` : `${min}–${max}`);

/** "iron 1–2 · copper 15%": sure yields show their quantity, chance yields their chance. */
export function yieldText(game: Game, yields: readonly ChanceYield[]): string {
  return yields
    .map((y) => {
      const name = itemName(game, y.item);
      if (y.chance >= 1) return `${name} ${range(y.min, y.max)}`;
      return y.min === 1 && y.max === 1 ? `${name} ${pct(y.chance)}` : `${name} ${range(y.min, y.max)} (${pct(y.chance)})`;
    })
    .join(' · ');
}

/** "scrap → iron 1–2 · copper 15%", or null if the item can't be smelted. */
export function smeltLine(game: Game, item: string): string | null {
  const info = game.production.smeltInfo(item);
  if (!info?.smeltable || info.yields.length === 0) return null;
  return `${itemName(game, item)} → ${yieldText(game, info.yields)}`;
}

/** Tooltip for an item anywhere it is shown: its name, what it smelts into, its fuel value. */
export function itemTooltip(game: Game, item: string): string {
  const def = game.sim.registry.items.tryGet(item);
  if (!def) return item;
  const lines = [def.name];
  const info = game.production.smeltInfo(item);
  if (info?.smeltable && info.yields.length > 0) lines.push(`smelts into ${yieldText(game, info.yields)}`);
  if ((def.fuel ?? 0) > 0) lines.push(`fuel: burns ${def.fuel} s`);
  return lines.join('\n');
}

export interface RecipeRow {
  id: string;
  name: string;
  unlocked: boolean;
  selected: boolean;
  /** Seconds per craft at this machine's speed. */
  time: number;
  inputs: ItemQty[];
  outputs: { item: string; qty: number; chance: number }[];
}

/** A fabricator's recipe list: unlocked first (catalog order), then locked ones (greyed). */
export function recipeRows(game: Game, eid: number): RecipeRow[] {
  const info = game.production.machineInfo(eid);
  const def = game.sim.defOf(eid);
  const speed = Math.max(1e-6, def ? game.sim.modifiers.getStat(def.id, 'speed') || 1 : 1);
  const rows = game.production.recipesFor(eid).map(
    ({ recipe, unlocked }): RecipeRow => ({
      id: recipe.id,
      name: recipe.name,
      unlocked,
      selected: info?.recipe === recipe.id,
      time: recipe.time / speed,
      inputs: recipe.inputs.map((i) => ({ ...i })),
      outputs: recipe.outputs.map((o) => ({ item: o.item, qty: o.qty, chance: o.chance ?? 1 })),
    }),
  );
  return [...rows.filter((r) => r.unlocked), ...rows.filter((r) => !r.unlocked)];
}

/** Smelter input choices: none, any smeltable, then each smeltable item. */
export function smelterChoices(game: Game): (string | null)[] {
  return ['none', null, ...game.production.smeltableItems()];
}

/** Generator fuel choices: none, any fuel, then each fuel item (with its burn seconds). */
export function fuelChoices(game: Game): { item: string | null; seconds?: number }[] {
  return [{ item: 'none' }, { item: null }, ...game.production.fuelItems()];
}

/** Recycler item choices: none, then each item the station has found (never its scrap output). */
export function recyclerChoices(game: Game): string[] {
  return ['none', ...game.production.recyclableItems().filter((i) => game.sim.research.isItemDiscovered(i))];
}

/** "gear → scrap plate 50%": what recycling one unit of `item` in recycler `eid` gives. */
export function recycleLine(game: Game, eid: number, item: string): string {
  const def = game.sim.defOf(eid);
  const stat = (s: string) => (def ? game.sim.modifiers.getStat(def.id, s) : 0);
  const chance = Math.min(1, Math.max(0, stat('scrapChance')));
  const qty = Math.max(0, Math.floor(stat('scrapQty')));
  if (chance <= 0 || qty <= 0) return `${itemName(game, item)} → nothing`;
  return `${itemName(game, item)} → ${yieldText(game, [{ item: game.production.tuning.recyclerOutput, chance, min: qty, max: qty }])}`;
}

/** Whole seconds, "12 s" / "2 m 05 s". */
export function seconds(s: number): string {
  const t = Math.max(0, Math.ceil(s));
  if (t < 60) return `${t} s`;
  return `${Math.floor(t / 60)} m ${String(t % 60).padStart(2, '0')} s`;
}
