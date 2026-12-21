/**
 * Stat modifiers (efficiency research, events, upgrades).
 *
 *   value = (base + sum(add)) * (1 + sum(pct)) * product(mul)
 *
 * A modifier applies to a def if its scope is global, matches the def's id,
 * or matches one of the def's tags. Modifiers are grouped by source (e.g. a
 * research node id) so they can be removed together. Results are cached per
 * (defId, stat) and the cache is cleared whenever sources change.
 */
import type { ContentRegistry, StatBearingDef } from './registry';
import type { ModifierSpec } from './types';

export interface ModifierState {
  sources: { id: string; mods: ModifierSpec[] }[];
}

export class Modifiers {
  private readonly registry: ContentRegistry;
  private sources = new Map<string, ModifierSpec[]>();
  /** stat -> modifiers for that stat (rebuilt on change). */
  private byStat = new Map<string, ModifierSpec[]>();
  private cache = new Map<string, number>();
  private _version = 0;

  constructor(registry: ContentRegistry) {
    this.registry = registry;
  }

  /** Increments whenever modifiers change; consumers can cache against it. */
  get version(): number {
    return this._version;
  }

  /** Add or replace the modifiers from a source. */
  add(sourceId: string, mods: readonly ModifierSpec[]): void {
    this.sources.set(sourceId, [...mods]);
    this.invalidate();
  }

  remove(sourceId: string): void {
    if (this.sources.delete(sourceId)) this.invalidate();
  }

  has(sourceId: string): boolean {
    return this.sources.has(sourceId);
  }

  /** Resolved stat for a content def. Base comes from the def's numeric field or `stats` map. */
  getStat(defId: string, stat: string): number {
    const key = `${defId}\u0000${stat}`;
    const cached = this.cache.get(key);
    if (cached !== undefined) return cached;
    const def = this.registry.statDef(defId);
    const base = def ? baseStat(def, stat) : 0;
    const v = this.apply(base, stat, defId, def?.tags ?? []);
    this.cache.set(key, v);
    return v;
  }

  /** Apply modifiers for `stat` to an arbitrary base (not cached). */
  resolve(base: number, stat: string, defId?: string, tags: readonly string[] = []): number {
    return this.apply(base, stat, defId, tags);
  }

  getState(): ModifierState {
    return { sources: [...this.sources].map(([id, mods]) => ({ id, mods })) };
  }

  setState(state: ModifierState): void {
    this.sources = new Map(state.sources.map((s) => [s.id, s.mods]));
    this.invalidate();
  }

  private apply(base: number, stat: string, defId: string | undefined, tags: readonly string[]): number {
    const mods = this.byStat.get(stat);
    if (!mods) return base;
    let add = 0;
    let pct = 0;
    let mul = 1;
    for (const m of mods) {
      const s = m.scope;
      const applies =
        s.kind === 'global' || (s.kind === 'def' && s.id === defId) || (s.kind === 'tag' && tags.includes(s.tag));
      if (!applies) continue;
      if (m.op === 'add') add += m.value;
      else if (m.op === 'pct') pct += m.value;
      else mul *= m.value;
    }
    return (base + add) * Math.max(0, 1 + pct) * mul;
  }

  private invalidate(): void {
    this.cache.clear();
    this.byStat.clear();
    // Deterministic order: by source insertion order.
    for (const mods of this.sources.values()) {
      for (const m of mods) {
        let list = this.byStat.get(m.stat);
        if (!list) {
          list = [];
          this.byStat.set(m.stat, list);
        }
        list.push(m);
      }
    }
    this._version++;
  }
}

function baseStat(def: StatBearingDef, stat: string): number {
  const direct = (def as unknown as Record<string, unknown>)[stat];
  if (typeof direct === 'number') return direct;
  const stats = 'stats' in def ? def.stats : undefined;
  return stats?.[stat] ?? 0;
}
