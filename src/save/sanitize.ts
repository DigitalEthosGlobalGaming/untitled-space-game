/**
 * Make an older snapshot fit today's content (T128). Content comes and goes between versions, and
 * a save must survive that: entities whose def is gone are removed together with everything that
 * refers to them, items that no longer exist leave the inventories, unknown research, tests and
 * events are forgotten. Research modifiers are refreshed from the current defs. Pure: works on a
 * copy. Anything removed is listed in `dropped` (content ids) so the player can be told.
 */
import type { ContentRegistry } from '../content/registry';
import type { ContentKind } from '../content/types';
import type { ComponentDef } from '../sim/ecs/component';
import { STORAGE_FILTER_NONE, type ItemBox } from '../sim/inventory/inventory';
import type { SaveSnapshot } from './serializer';

export interface SanitizeResult {
  snapshot: SaveSnapshot;
  /** Unknown content ids removed (unique, sorted). */
  dropped: string[];
  /** Entities removed because their def is gone. */
  removed: number[];
}

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (typeof v === 'object' && v !== null ? (v as Rec) : {});

/** Keep the array entries that pass (no-op when the field isn't an array). */
function keep<T>(o: Rec, key: string, ok: (v: T) => boolean): void {
  const v = o[key];
  if (Array.isArray(v)) o[key] = (v as T[]).filter(ok);
}

export function sanitizeSnapshot(source: SaveSnapshot, registry: ContentRegistry, components: readonly ComponentDef[]): SanitizeResult {
  const snap = structuredClone(source);
  const dropped = new Set<string>();
  const known = (kind: ContentKind, id: unknown): boolean => {
    if (typeof id === 'string' && registry.table(kind).has(id)) return true;
    if (typeof id === 'string') dropped.add(id);
    return false;
  };

  // ---- entities whose building / robot / debris def is gone
  const gone = new Set<number>();
  for (const def of components) {
    const cs = snap.ecs.components[def.name];
    if (!cs) continue;
    for (const [field, spec] of Object.entries(def.schema)) {
      if (typeof spec === 'string' || spec.kind !== 'def') continue;
      cs.fields[field]?.forEach((id, i) => {
        if (id !== null && id !== undefined && !known(spec.of, id)) gone.add(cs.eids[i]!);
      });
    }
  }
  if (gone.size > 0) removeEntities(snap, gone);

  // ---- items
  const item = (id: unknown): boolean => known('item', id);
  const filterOk = (id: unknown): boolean => id === null || id === undefined || id === STORAGE_FILTER_NONE || item(id);
  const before = dropped.size;
  const object = <T>(component: string, field: string): (T | null | undefined)[] => (snap.ecs.components[component]?.fields[field] ?? []) as (T | null | undefined)[];
  const boxes = ['output', 'input', 'storage'].flatMap((f) => object<ItemBox>('Inventory', f)).filter((b) => !!b);
  for (const b of boxes) {
    for (const counts of [b.items, b.out, b.in, b.caps]) for (const id of Object.keys(counts ?? {})) if (id !== '*' && !item(id)) delete counts![id];
    if (!filterOk(b.filter)) b.filter = STORAGE_FILTER_NONE;
  }
  for (const f of ['input', 'output'])
    for (const slots of object<({ item: string } | null)[]>('Slots', f)) slots?.forEach((s, i) => s && !item(s.item) && (slots[i] = null));
  const minds = object<Rec>('Drone', 'mind').filter((m) => !!m);
  for (const m of minds) if (m.carry && !item(rec(m.carry).item)) m.carry = null;
  for (const m of object<Rec>('Machine', 'state')) {
    if (!m) continue;
    const reset = (): void => void Object.assign(m, { current: null, progress: 0, burn: 0 });
    if (!filterOk(m.accept)) {
      m.accept = STORAGE_FILTER_NONE;
      reset();
    }
    if (m.recipe && !known('recipe', m.recipe)) {
      m.recipe = null;
      reset();
    }
    if (m.current && !known(m.kind === 'crafter' ? 'recipe' : 'item', m.current)) reset();
  }

  // Something was removed under the drones' feet: they drop their plans and choose again.
  if (gone.size > 0 || dropped.size > before) {
    for (const b of boxes) {
      b.in = {};
      b.out = {};
    }
    for (const m of minds) Object.assign(m, { task: null, nav: null, avoid: {}, activity: 'idle' });
    const logistics = rec(snap.sections.logistics);
    if (Array.isArray(logistics.jobs)) logistics.jobs = [];
    const drones = rec(snap.sections.drones);
    if (Array.isArray(drones.paths)) drones.paths = [];
  }

  // ---- state sections
  const research = rec(rec(snap.sections.core).research);
  const node = (id: unknown): boolean => known('research', id);
  keep(research, 'unlocked', node);
  keep(research, 'queue', node);
  keep(research, 'discoveredItems', item);
  keep(research, 'passedTests', (id) => known('test', id));
  if (research.active && !node(research.active)) research.active = null;
  for (const id of Object.keys(rec(research.delivered))) if (!item(id)) delete rec(research.delivered)[id];

  const modifiers = rec(snap.sections.modifiers);
  const RESEARCH = 'research:';
  keep<{ id: string }>(modifiers, 'sources', (s) => !s.id.startsWith(RESEARCH) || registry.research.has(s.id.slice(RESEARCH.length)));
  for (const s of (modifiers.sources ?? []) as { id: string; mods: unknown }[]) {
    const def = s.id.startsWith(RESEARCH) ? registry.research.tryGet(s.id.slice(RESEARCH.length)) : undefined;
    if (def) s.mods = structuredClone(def.modifiers);
  }

  keep<[number, Rec]>(rec(snap.sections.construction), 'siteSettings', ([, st]) => filterOk(st.filter));
  keep<Rec>(rec(rec(snap.sections.storyteller).events), 'instances', (i) => known('event', i.id));
  const parent = rec(snap.sections.parent);
  if (parent.active && !known('test', rec(parent.active).id)) {
    parent.active = null;
    parent.chainComplete = false;
  }

  return { snapshot: snap, dropped: [...dropped].sort(), removed: [...gone].sort((a, b) => a - b) };
}

/** Take entities out of the ECS tables and out of every section that names them. */
function removeEntities(snap: SaveSnapshot, gone: ReadonlySet<number>): void {
  const ecs = snap.ecs;
  const alive = ecs.dense.slice(0, ecs.aliveCount);
  const left = alive.filter((e) => !gone.has(e));
  // Alive first, then the recyclable ids.
  ecs.dense = [...left, ...alive.filter((e) => gone.has(e)), ...ecs.dense.slice(ecs.aliveCount)];
  ecs.aliveCount = left.length;
  for (const cs of Object.values(ecs.components)) {
    const idx = cs.eids.map((_, i) => i).filter((i) => !gone.has(cs.eids[i]!));
    cs.eids = idx.map((i) => cs.eids[i]!);
    for (const [k, values] of Object.entries(cs.fields)) cs.fields[k] = idx.map((i) => values[i]);
  }

  const s = snap.sections;
  const id = (o: { id: number }): boolean => !gone.has(o.id);
  const pair = ([eid]: [number, unknown]): boolean => !gone.has(eid);
  keep(rec(rec(s.station).grid), 'buildings', id);

  const salvage = rec(s.salvage);
  keep(salvage, 'emitters', pair);
  keep(salvage, 'collectorRetry', pair);
  keep(salvage, 'collectorHoppers', pair);
  if (gone.has(salvage.coreRedirect as number)) salvage.coreRedirect = -1;
  const sim = rec(salvage.sim);
  keep(rec(sim.field), 'list', id);
  const tractor = rec(sim.tractor);
  keep<{ targetId: number }>(tractor, 'locks', (l) => !gone.has(l.targetId));
  for (const e of (tractor.emitters ?? []) as Rec[]) keep<number>(e, 'targets', (t) => !gone.has(t));

  const construction = rec(s.construction);
  keep<number>(construction, 'buildingMarks', (e) => !gone.has(e));
  keep<number>(construction, 'pausedSites', (e) => !gone.has(e));
  keep(construction, 'siteSettings', pair);
  keep(rec(s.breach), 'ejecta', pair);
  keep(rec(s.power), 'outages', pair);
  keep(rec(s.fire), 'buildings', pair);

  const thinker = (key: string): boolean => !gone.has(Number(key.slice(key.lastIndexOf(':') + 1)));
  const think = rec(s.think);
  keep(think, 'queue', thinker);
  keep<{ key: string }>(think, 'intervals', (i) => thinker(i.key));
}
