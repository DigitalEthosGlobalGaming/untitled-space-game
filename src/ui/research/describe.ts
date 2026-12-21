/** Plain-text descriptions of research effects (UI only, read-only over content). */
import type { ContentRegistry } from '../../content/registry';
import type { ModifierSpec, ResearchDef } from '../../content/types';

const STAT_NAMES: Record<string, string> = {
  beamRange: 'beam range',
  catchRadius: 'catch radius',
  beamSpeed: 'pull speed',
  beamStrength: 'beam strength',
  beamCapacity: 'beam targets',
  speed: 'speed',
  carryCapacity: 'carry',
  reach: 'reach',
  buildSpeed: 'build speed',
  repairRate: 'repair rate',
  batteryCapacity: 'battery',
  moveDrain: 'move drain',
  idleDrain: 'idle drain',
  chargeRate: 'charge rate',
  powerUse: 'power use',
  beamPower: 'beam power',
  storageCapacity: 'capacity',
};

export function describeModifier(reg: ContentRegistry, m: ModifierSpec): string {
  const stat = STAT_NAMES[m.stat] ?? m.stat;
  const value =
    m.op === 'add' ? `${m.value >= 0 ? '+' : ''}${m.value}` : m.op === 'pct' ? `${m.value >= 0 ? '+' : ''}${Math.round(m.value * 100)}%` : `×${m.value}`;
  const s = m.scope;
  const who =
    s.kind === 'global' ? 'all' : s.kind === 'tag' ? `${s.tag}s` : (reg.statDef(s.id)?.name ?? s.id);
  return `${who} ${stat} ${value}`;
}

/** One line per effect: unlocked buildings/robots/recipes, then modifiers. */
export function describeEffects(reg: ContentRegistry, d: ResearchDef): string[] {
  const out: string[] = [];
  for (const b of d.unlocks.buildings ?? []) out.push(`unlocks ${reg.buildings.tryGet(b)?.name ?? b}`);
  for (const r of d.unlocks.robots ?? []) out.push(`unlocks ${reg.robots.tryGet(r)?.name ?? r}`);
  for (const r of d.unlocks.recipes ?? []) out.push(`recipe ${reg.recipes.tryGet(r)?.name ?? r}`);
  for (const m of d.modifiers) out.push(describeModifier(reg, m));
  return out;
}
