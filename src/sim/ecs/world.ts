/**
 * Thin wrapper over bitECS 0.4. Components are ComponentDefs; each world owns
 * one SoA store per def, and that store object is the bitECS component ref.
 *
 * Caveat: typed arrays are re-allocated when the entity capacity grows (on
 * spawn), so don't hold a field array (e.g. `const xs = pos.x`) across a
 * spawn. Holding the store object itself is always safe.
 */
import {
  addComponent as bitAdd,
  addEntity,
  createEntityIndex,
  createWorld,
  entityExists,
  getAllEntities,
  hasComponent as bitHas,
  Not,
  query,
  removeComponent as bitRemove,
  removeEntity,
  type QueryResult,
  type World,
} from 'bitecs';
import type { ContentRegistry } from '../../content/registry';
import type { ContentKind } from '../../content/types';

export type EntityIndex = ReturnType<typeof createEntityIndex>;
import {
  allocField,
  growField,
  type AnyTypedArray,
  type ComponentDef,
  type ComponentInit,
  type FieldSpec,
  type Schema,
  type Store,
} from './component';

export interface EcsWorld {
  readonly raw: World;
  readonly entityIndex: EntityIndex;
  readonly registry: ContentRegistry | undefined;
  capacity: number;
  /** Registered components by name. */
  readonly components: ReadonlyMap<string, ComponentDef>;
  /** @internal */
  readonly stores: Map<ComponentDef, Record<string, AnyTypedArray | unknown[]>>;
}

export interface CreateEcsWorldOptions {
  components?: readonly ComponentDef[];
  /** Initial entity capacity (grows automatically). Default 4096. */
  capacity?: number;
  /** Needed to resolve def-ref fields from string ids. */
  registry?: ContentRegistry;
}

export function createEcsWorld(opts: CreateEcsWorldOptions = {}): EcsWorld {
  const entityIndex = createEntityIndex();
  const world: EcsWorld = {
    raw: createWorld(entityIndex),
    entityIndex,
    registry: opts.registry,
    capacity: opts.capacity ?? 4096,
    components: new Map(),
    stores: new Map(),
  };
  for (const c of opts.components ?? []) registerComponent(world, c);
  return world;
}

/** Register a component with the world (idempotent). Names must be unique. */
export function registerComponent<S extends Schema>(world: EcsWorld, def: ComponentDef<S>): Store<S> {
  const existing = world.stores.get(def);
  if (existing) return existing as unknown as Store<S>;
  const named = world.components.get(def.name);
  if (named && named !== def) throw new Error(`Component name '${def.name}' already registered`);
  const s: Record<string, AnyTypedArray | unknown[]> = {};
  for (const [k, spec] of Object.entries(def.schema)) s[k] = allocField(spec, world.capacity);
  world.stores.set(def, s);
  (world.components as Map<string, ComponentDef>).set(def.name, def);
  return s as unknown as Store<S>;
}

/** The SoA store for a component in this world. */
export function store<S extends Schema>(world: EcsWorld, def: ComponentDef<S>): Store<S> {
  const s = world.stores.get(def);
  if (!s) return registerComponent(world, def);
  return s as unknown as Store<S>;
}

export function spawn(world: EcsWorld): number {
  const eid = addEntity(world.raw);
  ensureCapacity(world, eid + 1);
  return eid;
}

export function despawn(world: EcsWorld, eid: number): void {
  // Clear object fields so they don't leak to a recycled id.
  for (const [def, s] of world.stores) {
    if (!bitHas(world.raw, eid, s)) continue;
    clearObjectFields(def, s, eid);
  }
  removeEntity(world.raw, eid);
}

export function exists(world: EcsWorld, eid: number): boolean {
  return entityExists(world.raw, eid);
}

/** Add a component, resetting its fields to defaults and applying `init`. */
export function addComponent<S extends Schema>(
  world: EcsWorld,
  eid: number,
  def: ComponentDef<S>,
  init?: ComponentInit<S>,
): void {
  const s = store(world, def) as unknown as Record<string, AnyTypedArray | unknown[]>;
  if (!bitHas(world.raw, eid, s)) {
    for (const [k, spec] of Object.entries(def.schema)) resetField(spec, s[k]!, eid);
    bitAdd(world.raw, eid, s);
  }
  if (init) setFields(world, def, eid, init);
}

/** Set several fields at once; def-ref fields take string ids. */
export function setFields<S extends Schema>(world: EcsWorld, def: ComponentDef<S>, eid: number, values: ComponentInit<S>): void {
  const s = store(world, def) as unknown as Record<string, AnyTypedArray | unknown[]>;
  for (const [k, v] of Object.entries(values)) {
    const spec = def.schema[k];
    if (spec === undefined || v === undefined) continue;
    const arr = s[k]!;
    if (typeof spec === 'string') (arr as AnyTypedArray)[eid] = v as number;
    else if (spec.kind === 'def') (arr as AnyTypedArray)[eid] = resolveDefIndex(world, spec.of, v as string);
    else (arr as unknown[])[eid] = v;
  }
}

export function removeComponent(world: EcsWorld, eid: number, def: ComponentDef): void {
  const s = world.stores.get(def);
  if (!s || !bitHas(world.raw, eid, s)) return;
  clearObjectFields(def, s, eid);
  bitRemove(world.raw, eid, s);
}

export function hasComponent(world: EcsWorld, eid: number, def: ComponentDef): boolean {
  const s = world.stores.get(def);
  return !!s && entityExists(world.raw, eid) && bitHas(world.raw, eid, s);
}

/**
 * Entities having all `all` components and none of `none`, as a sorted copy.
 * Sorted order keeps per-entity RNG use deterministic across save/load (bitECS
 * internal order depends on add/remove history), and being a copy it is safe
 * to despawn/remove components while iterating.
 */
export function queryEntities(
  world: EcsWorld,
  all: readonly ComponentDef[],
  none: readonly ComponentDef[] = [],
): Uint32Array {
  return Uint32Array.from(queryEntitiesUnordered(world, all, none)).sort();
}

/**
 * Live bitECS query view in internal (history-dependent) order. Faster; use only
 * where iteration order cannot affect sim state (e.g. render sync, sums), and
 * don't add/remove components on the queried set while iterating.
 */
export function queryEntitiesUnordered(
  world: EcsWorld,
  all: readonly ComponentDef[],
  none: readonly ComponentDef[] = [],
): QueryResult {
  const terms: unknown[] = all.map((d) => store(world, d));
  if (none.length > 0) terms.push(Not(...none.map((d) => store(world, d))));
  return query(world.raw, terms);
}

export function aliveEntities(world: EcsWorld): readonly number[] {
  return getAllEntities(world.raw);
}

/** Def id stored in a def-ref field, or undefined if none. */
export function defIdAt(world: EcsWorld, kind: ContentKind, index: number): string | undefined {
  if (index < 0 || !world.registry) return undefined;
  return world.registry.table(kind).at(index).id;
}

export function ensureCapacity(world: EcsWorld, needed: number): void {
  if (needed <= world.capacity) return;
  let cap = world.capacity;
  while (cap < needed) cap *= 2;
  for (const [def, s] of world.stores) {
    for (const [k, spec] of Object.entries(def.schema)) s[k] = growField(spec, s[k]!, cap);
  }
  world.capacity = cap;
}

function resolveDefIndex(world: EcsWorld, kind: ContentKind, id: string): number {
  if (!world.registry) throw new Error(`EcsWorld has no registry; cannot resolve ${kind} '${id}'`);
  return world.registry.table(kind).indexOf(id);
}

function resetField(spec: FieldSpec, arr: AnyTypedArray | unknown[], eid: number): void {
  if (typeof spec === 'string') (arr as AnyTypedArray)[eid] = 0;
  else if (spec.kind === 'def') (arr as AnyTypedArray)[eid] = -1;
  else (arr as unknown[])[eid] = undefined;
}

function clearObjectFields(def: ComponentDef, s: Record<string, AnyTypedArray | unknown[]>, eid: number): void {
  for (const [k, spec] of Object.entries(def.schema)) {
    if (typeof spec !== 'string' && spec.kind === 'object') (s[k] as unknown[])[eid] = undefined;
  }
}
