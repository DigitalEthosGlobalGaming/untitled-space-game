/**
 * `define*` helpers: fill defaults so content entries stay short.
 * Each returns a complete def; pass the result into a ContentPack array.
 */
import type {
  BuildingDef,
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

type Opt<T, K extends keyof T> = Omit<T, K> & Partial<Pick<T, K>>;

export function defineItem(d: Opt<ItemDef, 'tags' | 'stackSize'>): ItemDef {
  return { tags: [], stackSize: 50, ...d };
}

export function defineBuilding(
  d: Opt<
    BuildingDef,
    'footprint' | 'buildCost' | 'buildTime' | 'inputSlots' | 'outputSlots' | 'powerUse' | 'o2Use' | 'tags' | 'behaviours'
  >,
): BuildingDef {
  return {
    footprint: { w: 1, h: 1 },
    buildCost: [],
    buildTime: 5,
    inputSlots: 0,
    outputSlots: 0,
    powerUse: 0,
    o2Use: 0,
    tags: [],
    behaviours: [],
    ...d,
  };
}

export function defineRobot(d: Opt<RobotDef, 'buildCost' | 'tags' | 'behaviours'>): RobotDef {
  return { buildCost: [], tags: [], behaviours: [], ...d };
}

export function defineRecipe(d: RecipeDef): RecipeDef {
  return d;
}

export function defineLootTable(d: Opt<LootTableDef, 'rolls'>): LootTableDef {
  return { rolls: { min: 1, max: 1 }, ...d };
}

export function defineDebris(d: Opt<DebrisDef, 'hazards' | 'spawnWeight' | 'tags' | 'breakTime'>): DebrisDef {
  return { hazards: [], spawnWeight: 1, tags: [], breakTime: 2, ...d };
}

export function defineResearch(
  d: Opt<ResearchDef, 'prerequisites' | 'unlocks' | 'modifiers' | 'revealedBy'>,
): ResearchDef {
  return {
    prerequisites: [],
    unlocks: {},
    modifiers: [],
    revealedBy: [],
    ...d,
  };
}

export function defineEvent(d: Opt<EventDef, 'minTick' | 'cooldownTicks' | 'tags' | 'params'>): EventDef {
  return { minTick: 0, cooldownTicks: 0, tags: [], params: {}, ...d };
}

export function defineTest(d: Opt<TestDef, 'reward'>): TestDef {
  return { reward: {}, ...d };
}

export function defineQuota(d: Opt<QuotaDef, 'reward'>): QuotaDef {
  return { reward: {}, ...d };
}
