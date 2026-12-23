/**
 * Build palette entries, derived from content: every building def with a build cost (except the
 * Core, `unbuildable` defs and `placeholder` defs with no behaviour yet). Entries are grouped by
 * the def's `group` (data); groups list in first-seen order. Brushes are a UI concern: platforms paint rectangles, walls
 * paint lines, everything else is a single stamp. "Platform 2×2" is a brush over the 1×1 def.
 */
import type { BuildingDef } from '../../content/types';
import type { Game } from '../../game/game';

export type Brush = 'single' | 'rect' | 'line';

export interface BuildEntry {
  /** Unique entry key. */
  key: string;
  def: BuildingDef;
  label: string;
  brush: Brush;
  group: string;
}

export interface BuildGroup {
  name: string;
  entries: BuildEntry[];
}

/** Listed before the rest of their group; otherwise the menu follows the order of the defs. */
const FIRST = new Set(['collector']);

const TILE_ORDER: Record<string, number> = { floor: 0, wall: 1, door: 2, airlock: 3 };

export function buildCatalog(game: Game): BuildEntry[] {
  const defs = game.sim.registry.buildings
    .all()
    .filter((d) => d.id !== 'core' && !d.unbuildable && !d.placeholder && d.buildCost.length > 0);
  const tiles = defs.filter((d) => d.tile).sort((a, b) => (TILE_ORDER[a.tile!] ?? 9) - (TILE_ORDER[b.tile!] ?? 9));
  const others = defs.filter((d) => !d.tile).sort((a, b) => Number(FIRST.has(b.id)) - Number(FIRST.has(a.id)));
  const out: BuildEntry[] = [];
  for (const d of tiles) {
    if (d.tile === 'floor') out.push({ key: d.id, def: d, label: d.name, brush: 'rect', group: groupOf(d) });
    else out.push({ key: d.id, def: d, label: d.name, brush: d.tile === 'wall' ? 'line' : 'single', group: groupOf(d) });
  }
  for (const d of others) out.push({ key: d.id, def: d, label: d.name, brush: 'single', group: groupOf(d) });
  return out;
}

function groupOf(d: BuildingDef): string {
  return d.group ?? (d.tile ? 'Structure' : 'Other');
}

/** Entries bucketed by group, groups in first-seen order of their defs (entries keep catalog order). */
export function buildGroups(game: Game, entries: BuildEntry[]): BuildGroup[] {
  const order = new Map<string, number>();
  game.sim.registry.buildings.all().forEach((d, i) => {
    const g = groupOf(d);
    if (!order.has(g)) order.set(g, i);
  });
  const groups = new Map<string, BuildEntry[]>();
  for (const e of entries) {
    let list = groups.get(e.group);
    if (!list) groups.set(e.group, (list = []));
    list.push(e);
  }
  return [...groups]
    .sort((a, b) => (order.get(a[0]) ?? 999) - (order.get(b[0]) ?? 999))
    .map(([name, list]) => ({ name, entries: list }));
}

/**
 * What the build menu shows: only entries that are researched / unlocked, and only groups with at
 * least one of them (locked buildings don't appear at all, so the menu starts small).
 */
export function unlockedGroups(game: Game): BuildGroup[] {
  return buildGroups(game, buildCatalog(game))
    .map((g) => ({ name: g.name, entries: g.entries.filter((e) => game.sim.isBuildingUnlocked(e.def.id)) }))
    .filter((g) => g.entries.length > 0);
}

/**
 * Power infrastructure (placing one shows the power overlay): nodes (power radius), generators,
 * batteries, and anything tagged power / generator. Plain consumers don't count.
 */
export function isPowerBuilding(def: BuildingDef): boolean {
  return (
    (def.powerRadius ?? 0) > 0 ||
    (def.powerSupply ?? 0) > 0 ||
    (def.powerStorage ?? 0) > 0 ||
    def.tags.some((t) => t === 'power' || t === 'generator' || t === 'battery' || t === 'power_node')
  );
}
