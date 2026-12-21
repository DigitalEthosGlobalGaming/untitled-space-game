/**
 * Content registry: holds every definition by kind, assigns stable-per-session
 * numeric indices (for compact ECS storage), and validates references.
 */
import type {
  BuildingDef,
  ContentKind,
  ContentPack,
  DebrisDef,
  EventDef,
  ItemDef,
  LootTableDef,
  QuotaDef,
  RecipeDef,
  ResearchDef,
  RobotDef,
  TestDef,
} from './types';

export interface DefTable<T extends { id: string }> {
  readonly kind: ContentKind;
  get(id: string): T;
  tryGet(id: string): T | undefined;
  has(id: string): boolean;
  all(): readonly T[];
  ids(): readonly string[];
  /** 0-based numeric index for ECS storage. Throws on unknown id. */
  indexOf(id: string): number;
  /** Def at a numeric index (inverse of indexOf). */
  at(index: number): T;
  readonly size: number;
}

class Table<T extends { id: string }> implements DefTable<T> {
  private readonly byId = new Map<string, T>();
  private readonly list: T[] = [];
  private readonly index = new Map<string, number>();
  readonly kind: ContentKind;
  constructor(kind: ContentKind) {
    this.kind = kind;
  }

  add(def: T, errors: string[]): void {
    if (this.byId.has(def.id)) {
      // Later packs override earlier ones (mods). Keep the original index.
      const i = this.index.get(def.id)!;
      this.list[i] = def;
      this.byId.set(def.id, def);
      return;
    }
    if (!def.id || typeof def.id !== 'string') {
      errors.push(`${this.kind}: definition with empty id`);
      return;
    }
    this.index.set(def.id, this.list.length);
    this.list.push(def);
    this.byId.set(def.id, def);
  }

  get(id: string): T {
    const d = this.byId.get(id);
    if (!d) throw new Error(`Unknown ${this.kind} '${id}'`);
    return d;
  }
  tryGet(id: string): T | undefined {
    return this.byId.get(id);
  }
  has(id: string): boolean {
    return this.byId.has(id);
  }
  all(): readonly T[] {
    return this.list;
  }
  ids(): readonly string[] {
    return this.list.map((d) => d.id);
  }
  indexOf(id: string): number {
    const i = this.index.get(id);
    if (i === undefined) throw new Error(`Unknown ${this.kind} '${id}'`);
    return i;
  }
  at(index: number): T {
    const d = this.list[index];
    if (!d) throw new Error(`No ${this.kind} at index ${index}`);
    return d;
  }
  get size(): number {
    return this.list.length;
  }
}

export interface ContentRegistry {
  readonly items: DefTable<ItemDef>;
  readonly buildings: DefTable<BuildingDef>;
  readonly robots: DefTable<RobotDef>;
  readonly recipes: DefTable<RecipeDef>;
  readonly lootTables: DefTable<LootTableDef>;
  readonly debris: DefTable<DebrisDef>;
  readonly research: DefTable<ResearchDef>;
  readonly events: DefTable<EventDef>;
  /** The parent's test chain, in definition order. */
  readonly tests: DefTable<TestDef>;
  /** The parent's quotas, in definition order. */
  readonly quotas: DefTable<QuotaDef>;
  /** Pack ids and versions, e.g. "base@1". Stored in saves. */
  readonly version: string;
  /** Table for a kind. */
  table(kind: ContentKind): DefTable<{ id: string }>;
  /** Item/building/robot/debris def by id (ids are unique across these kinds). */
  statDef(id: string): StatBearingDef | undefined;
  /** Recipes craftable in a building (by id or tag). */
  recipesFor(buildingId: string): readonly RecipeDef[];
}

export type StatBearingDef = ItemDef | BuildingDef | RobotDef | DebrisDef;

export interface CreateRegistryOptions {
  /** Known behaviour ids; when given, behaviour references are validated. */
  behaviourIds?: Iterable<string>;
  /** Throw on validation errors (default true). */
  strict?: boolean;
}

export class ContentValidationError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`Content validation failed:\n  - ${problems.join('\n  - ')}`);
    this.problems = problems;
  }
}

/** Build a registry from packs (later packs override same-id defs) and validate. */
export function createRegistry(
  packs: readonly ContentPack[],
  opts: CreateRegistryOptions = {},
): ContentRegistry & { problems: string[] } {
  const errors: string[] = [];
  const items = new Table<ItemDef>('item');
  const buildings = new Table<BuildingDef>('building');
  const robots = new Table<RobotDef>('robot');
  const recipes = new Table<RecipeDef>('recipe');
  const lootTables = new Table<LootTableDef>('lootTable');
  const debris = new Table<DebrisDef>('debris');
  const research = new Table<ResearchDef>('research');
  const events = new Table<EventDef>('event');
  const tests = new Table<TestDef>('test');
  const quotas = new Table<QuotaDef>('quota');

  for (const p of packs) {
    p.items?.forEach((d) => items.add(d, errors));
    p.buildings?.forEach((d) => buildings.add(d, errors));
    p.robots?.forEach((d) => robots.add(d, errors));
    p.recipes?.forEach((d) => recipes.add(d, errors));
    p.lootTables?.forEach((d) => lootTables.add(d, errors));
    p.debris?.forEach((d) => debris.add(d, errors));
    p.research?.forEach((d) => research.add(d, errors));
    p.events?.forEach((d) => events.add(d, errors));
    p.tests?.forEach((d) => tests.add(d, errors));
    p.quotas?.forEach((d) => quotas.add(d, errors));
  }

  const tables: Record<ContentKind, Table<{ id: string }>> = {
    item: items,
    building: buildings,
    robot: robots,
    recipe: recipes,
    lootTable: lootTables,
    debris,
    research,
    event: events,
    test: tests,
    quota: quotas,
  };

  const statDefs = new Map<string, StatBearingDef>();
  for (const t of [items, buildings, robots, debris] as Table<StatBearingDef>[]) {
    for (const d of t.all()) {
      const prev = statDefs.get(d.id);
      if (prev) errors.push(`id '${d.id}' is used by both a ${kindOf(prev, tables)} and a ${t.kind}`);
      else statDefs.set(d.id, d);
    }
  }

  const recipeCache = new Map<string, RecipeDef[]>();

  const registry: ContentRegistry & { problems: string[] } = {
    items,
    buildings,
    robots,
    recipes,
    lootTables,
    debris,
    research,
    events,
    tests,
    quotas,
    version: packs.map((p) => `${p.id}@${p.version}`).join('+'),
    problems: errors,
    table: (kind) => tables[kind],
    statDef: (id) => statDefs.get(id),
    recipesFor(buildingId) {
      let list = recipeCache.get(buildingId);
      if (!list) {
        const b = buildings.tryGet(buildingId);
        list = recipes
          .all()
          .filter(
            (r) =>
              r.madeIn.building === buildingId || (r.madeIn.tag !== undefined && !!b && b.tags.includes(r.madeIn.tag)),
          );
        recipeCache.set(buildingId, list);
      }
      return list;
    },
  };

  validate(registry, errors, opts.behaviourIds ? new Set(opts.behaviourIds) : undefined);
  if (errors.length > 0 && opts.strict !== false) throw new ContentValidationError(errors);
  return registry;
}

function kindOf(def: StatBearingDef, tables: Record<ContentKind, Table<{ id: string }>>): string {
  for (const t of Object.values(tables)) if (t.tryGet(def.id) === def) return t.kind;
  return 'def';
}

function validate(r: ContentRegistry, errors: string[], behaviours: Set<string> | undefined): void {
  const item = (where: string, id: string) => {
    if (!r.items.has(id)) errors.push(`${where}: unknown item '${id}'`);
  };
  const qtys = (where: string, list: readonly { item: string; qty: number }[]) => {
    for (const q of list) {
      item(where, q.item);
      if (!(q.qty > 0)) errors.push(`${where}: qty for '${q.item}' must be > 0`);
    }
  };
  const behaviour = (where: string, id: string) => {
    if (behaviours && !behaviours.has(id)) errors.push(`${where}: unknown behaviour '${id}'`);
  };
  const range = (where: string, min: number, max: number) => {
    if (!(min >= 0) || !(max >= min)) errors.push(`${where}: invalid range ${min}..${max}`);
  };
  const chance = (where: string, c: number | undefined) => {
    if (c !== undefined && !(c >= 0 && c <= 1)) errors.push(`${where}: chance ${c} not in [0,1]`);
  };

  for (const d of r.items.all()) {
    const w = `item '${d.id}'`;
    if (!(d.stackSize >= 1)) errors.push(`${w}: stackSize must be >= 1`);
    // 'none' is the storage filter value for "accept nothing" (sim/inventory STORAGE_FILTER_NONE).
    if (d.id === 'none') errors.push(`${w}: 'none' is reserved`);
    for (const y of d.smeltsInto ?? []) {
      item(`${w} smeltsInto`, y.item);
      chance(`${w} smeltsInto`, y.chance);
      range(`${w} smeltsInto '${y.item}'`, y.min, y.max);
      if (y.item === d.id) errors.push(`${w}: smelts into itself`);
    }
    if (d.fuel !== undefined && !(d.fuel > 0)) errors.push(`${w}: fuel must be > 0`);
  }

  for (const d of r.buildings.all()) {
    const w = `building '${d.id}'`;
    if (!(d.footprint.w >= 1 && d.footprint.h >= 1)) errors.push(`${w}: footprint must be at least 1x1`);
    if (d.inputSlots < 0 || d.outputSlots < 0) errors.push(`${w}: negative slot count`);
    if (d.tile && (d.footprint.w !== 1 || d.footprint.h !== 1)) errors.push(`${w}: tile defs must be 1x1`);
    qtys(`${w} buildCost`, d.buildCost);
    d.behaviours.forEach((b) => behaviour(w, b));
  }

  for (const d of r.robots.all()) {
    const w = `robot '${d.id}'`;
    if (d.powerSource === 'battery' && !(d.batteryCapacity !== undefined && d.batteryCapacity > 0))
      errors.push(`${w}: battery robots need batteryCapacity > 0`);
    if (!(d.speed > 0)) errors.push(`${w}: speed must be > 0`);
    qtys(`${w} buildCost`, d.buildCost);
    d.behaviours.forEach((b) => behaviour(w, b));
  }

  for (const d of r.recipes.all()) {
    const w = `recipe '${d.id}'`;
    if (!d.madeIn.building && !d.madeIn.tag) errors.push(`${w}: madeIn needs a building or tag`);
    if (d.madeIn.building && !r.buildings.has(d.madeIn.building))
      errors.push(`${w}: unknown building '${d.madeIn.building}'`);
    if (d.madeIn.tag && !r.buildings.all().some((b) => b.tags.includes(d.madeIn.tag!)))
      errors.push(`${w}: no building has tag '${d.madeIn.tag}'`);
    qtys(`${w} inputs`, d.inputs);
    qtys(`${w} outputs`, d.outputs);
    d.outputs.forEach((o) => chance(`${w} output '${o.item}'`, o.chance));
    if (!(d.time > 0)) errors.push(`${w}: time must be > 0`);
  }

  for (const d of r.lootTables.all()) {
    const w = `lootTable '${d.id}'`;
    range(`${w} rolls`, d.rolls.min, d.rolls.max);
    if (d.entries.length === 0) errors.push(`${w}: no entries`);
    for (const e of d.entries) {
      item(w, e.item);
      if (!(e.weight > 0)) errors.push(`${w}: weight for '${e.item}' must be > 0`);
      range(`${w} '${e.item}'`, e.min, e.max);
    }
    for (const g of d.guaranteed ?? []) {
      item(w, g.item);
      range(`${w} guaranteed '${g.item}'`, g.min, g.max);
    }
  }

  for (const d of r.debris.all()) {
    const w = `debris '${d.id}'`;
    if (!r.lootTables.has(d.lootTable)) errors.push(`${w}: unknown lootTable '${d.lootTable}'`);
    if (!(d.mass > 0) || !(d.radius > 0)) errors.push(`${w}: mass and radius must be > 0`);
  }

  for (const d of r.research.all()) {
    const w = `research '${d.id}'`;
    for (const p of d.prerequisites) if (!r.research.has(p)) errors.push(`${w}: unknown prerequisite '${p}'`);
    qtys(`${w} cost`, d.cost);
    for (const b of d.unlocks.buildings ?? []) if (!r.buildings.has(b)) errors.push(`${w}: unlocks unknown building '${b}'`);
    for (const b of d.unlocks.recipes ?? []) if (!r.recipes.has(b)) errors.push(`${w}: unlocks unknown recipe '${b}'`);
    for (const b of d.unlocks.robots ?? []) if (!r.robots.has(b)) errors.push(`${w}: unlocks unknown robot '${b}'`);
    for (const m of d.modifiers) {
      if (m.scope.kind === 'def' && !r.statDef(m.scope.id)) errors.push(`${w}: modifier targets unknown def '${m.scope.id}'`);
    }
    for (const b of d.unlocks.buildings ?? []) if (r.buildings.tryGet(b)?.placeholder) errors.push(`${w}: unlocks placeholder building '${b}'`);
    for (const rule of d.revealedBy) {
      if (rule.kind === 'nodeUnlocked' && !r.research.has(rule.node)) errors.push(`${w}: reveal rule references unknown node '${rule.node}'`);
      if (rule.kind === 'itemDiscovered') item(`${w} revealedBy`, rule.item);
      if (rule.kind === 'testPassed' && !r.tests.has(rule.test)) errors.push(`${w}: reveal rule references unknown test '${rule.test}'`);
    }
  }
  // Prerequisite cycles.
  const state = new Map<string, 1 | 2>();
  const visit = (id: string, path: string[]): void => {
    const s = state.get(id);
    if (s === 2) return;
    if (s === 1) {
      errors.push(`research cycle: ${[...path, id].join(' -> ')}`);
      return;
    }
    state.set(id, 1);
    for (const p of r.research.tryGet(id)?.prerequisites ?? []) visit(p, [...path, id]);
    state.set(id, 2);
  };
  for (const d of r.research.all()) visit(d.id, []);

  for (const d of r.events.all()) {
    const w = `event '${d.id}'`;
    behaviour(w, d.behaviour);
    if (!(d.weight >= 0)) errors.push(`${w}: weight must be >= 0`);
  }

  for (const d of r.tests.all()) {
    const w = `test '${d.id}'`;
    const c = d.condition;
    if (!d.goal) errors.push(`${w}: empty goal`);
    if ('count' in c && !(c.count >= 1)) errors.push(`${w}: count must be >= 1`);
    if (c.kind === 'build' && !r.buildings.has(c.building)) errors.push(`${w}: unknown building '${c.building}'`);
    if (c.kind === 'hold') item(w, c.item);
    if (c.kind === 'catch' && c.debris !== undefined && !r.debris.has(c.debris)) errors.push(`${w}: unknown debris '${c.debris}'`);
    if (c.kind === 'survive' && !r.events.has(c.event)) errors.push(`${w}: unknown event '${c.event}'`);
    if (c.kind === 'research' && !r.research.has(c.node)) errors.push(`${w}: unknown research '${c.node}'`);
    qtys(`${w} reward`, d.reward.items ?? []);
    for (const n of d.reward.research ?? []) if (!r.research.has(n)) errors.push(`${w}: reward unknown research '${n}'`);
    for (const e of d.reward.events ?? []) if (!r.events.has(e.id)) errors.push(`${w}: reward unknown event '${e.id}'`);
    if (d.event && !r.events.has(d.event.id)) errors.push(`${w}: unknown event '${d.event.id}'`);
  }

  for (const d of r.quotas.all()) {
    const w = `quota '${d.id}'`;
    item(w, d.item);
    if (!(d.perMinute > 0)) errors.push(`${w}: perMinute must be > 0`);
    if (!(d.holdSeconds > 0)) errors.push(`${w}: holdSeconds must be > 0`);
    if (d.after?.test !== undefined && !r.tests.has(d.after.test)) errors.push(`${w}: after unknown test '${d.after.test}'`);
    if (d.after?.research !== undefined && !r.research.has(d.after.research)) errors.push(`${w}: after unknown research '${d.after.research}'`);
    qtys(`${w} reward`, d.reward.items ?? []);
    for (const n of d.reward.research ?? []) if (!r.research.has(n)) errors.push(`${w}: reward unknown research '${n}'`);
  }
}
