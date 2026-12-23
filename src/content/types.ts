/**
 * Content definition shapes. Content is plain data: adding an item, building,
 * robot, recipe, research node or event is one definition entry. Behaviour is
 * code, referenced by id (see behaviours.ts).
 *
 * IDs are strings, unique per kind. IDs of stat-bearing kinds (item, building,
 * robot, debris) must also be unique across those kinds so `getStat(defId,
 * stat)` is unambiguous. All cross references are validated at startup.
 */

export type ItemId = string;
export type BuildingId = string;
export type RobotId = string;
export type RecipeId = string;
export type LootTableId = string;
export type DebrisId = string;
export type ResearchId = string;
export type EventId = string;
export type BehaviourId = string;
export type TestId = string;
export type QuotaId = string;

/** The kinds of content held by the registry. */
export type ContentKind = 'item' | 'building' | 'robot' | 'recipe' | 'lootTable' | 'debris' | 'research' | 'event' | 'test' | 'quota';

export interface ItemQty {
  item: ItemId;
  qty: number;
}

export interface ChanceYield {
  item: ItemId;
  /** Probability in [0, 1] this yield is produced at all. */
  chance: number;
  /** Quantity range, inclusive, rolled when the chance succeeds. */
  min: number;
  max: number;
}

// ---------------------------------------------------------------- items

export interface ItemDef {
  id: ItemId;
  name: string;
  tags: string[];
  stackSize: number;
  /** If present and non-empty, the item can be smelted; each yield rolls independently. */
  smeltsInto?: ChanceYield[];
  /** Seconds to smelt one unit (before modifiers). Default 2. */
  smeltTime?: number;
  /**
   * Combustion fuel: seconds one unit keeps a combustion generator at full output (it burns slower
   * at part load). Absent = not a fuel.
   */
  fuel?: number;
  description?: string;
  /** Render hint (data only): a model path relative to the assets root, drawn where the item lies on the floor. */
  model?: string;
}

// ---------------------------------------------------------------- buildings

export interface BuildingDef {
  id: BuildingId;
  name: string;
  footprint: { w: number; h: number };
  buildCost: ItemQty[];
  /** Seconds for a builder to construct (before modifiers). */
  buildTime: number;
  inputSlots: number;
  outputSlots: number;
  /** Base power drawn from the network while built, in W (features add more, e.g. charging). */
  powerUse: number;
  /** Power generated, in W. */
  powerSupply?: number;
  /** Stored energy capacity for the whole network (batteries, the Core). Shown in W like other power numbers. */
  powerStorage?: number;
  /** Radius in tiles that this building distributes power to (power nodes). */
  powerRadius?: number;
  /** Room O2 consumed per second. */
  o2Use: number;
  /** Room O2 produced per second. */
  o2Supply?: number;
  tags: string[];
  /** Behaviour module ids attached when spawned. */
  behaviours: BehaviourId[];
  /** Available without research. Only the Core: everything buildable is gated by research. */
  startsUnlocked?: boolean;
  /** Extra placement rules, checked by sim placement validation (the UI ghost reads the result). */
  placement?: BuildingPlacement;
  /** Not placeable by the player (e.g. the Core). */
  unbuildable?: boolean;
  /**
   * Defined for later but has no sim behaviour yet: hidden from the build palette and must not be
   * unlocked by research.
   */
  placeholder?: boolean;
  /** Build menu group (e.g. 'Structure', 'Storage', 'Power', 'Salvage'). Groups list in first-seen def order. */
  group?: string;
  /** Free-form numeric stats readable via modifiers.getStat (e.g. beamSpeed). */
  stats?: Record<string, number>;
  /**
   * Construction places a station tile instead of spawning a building entity (platform, wall,
   * door). Must be 1×1.
   */
  tile?: BuildTileKind;
  /** Blocks drone movement (default true). Ignored for tile defs (the tile kind decides). */
  solid?: boolean;
  /** Render hint (data only): a model path relative to the assets root. */
  model?: string;
  description?: string;
}

export interface BuildingPlacement {
  /**
   * Every footprint tile must be under open sky: not inside a room enclosed by walls/doors
   * (doors count as closed). Enclosed later, the building stops working (power producers make 0).
   */
  requiresOpenSky?: boolean;
}

/** Tile kinds construction can place. */
export type BuildTileKind = 'floor' | 'wall' | 'door' | 'airlock';

// ---------------------------------------------------------------- robots

export type PowerSource = 'battery' | 'combustion';

export interface RobotDef {
  id: RobotId;
  name: string;
  /** 'combustion' robots need room O2 to run. */
  powerSource: PowerSource;
  /** Tiles per second. */
  speed: number;
  carryCapacity: number;
  /** kJ; required when powerSource is 'battery'. */
  batteryCapacity?: number;
  /** O2 per second while active; combustion robots. */
  o2Use?: number;
  buildCost: ItemQty[];
  tags: string[];
  behaviours: BehaviourId[];
  startsUnlocked?: boolean;
  stats?: Record<string, number>;
  description?: string;
  /** Render hint (data only): a model path relative to the assets root. */
  model?: string;
}

// ---------------------------------------------------------------- recipes

export interface RecipeOutput {
  item: ItemId;
  qty: number;
  /** Probability in [0, 1]. Default 1. */
  chance?: number;
}

export interface RecipeDef {
  id: RecipeId;
  name: string;
  /** Where this recipe can be crafted: a building id and/or a building tag. */
  madeIn: { building?: BuildingId; tag?: string };
  inputs: ItemQty[];
  outputs: RecipeOutput[];
  /** Seconds per craft (before modifiers). */
  time: number;
  startsUnlocked?: boolean;
}

// ---------------------------------------------------------------- loot & debris

export interface LootEntry {
  item: ItemId;
  weight: number;
  min: number;
  max: number;
}

export interface LootTableDef {
  id: LootTableId;
  /** Number of weighted rolls (inclusive range). */
  rolls: { min: number; max: number };
  /** Weight of rolling nothing. Default 0. */
  emptyWeight?: number;
  entries: LootEntry[];
  /** Always granted on top of the weighted rolls (quantity range inclusive). */
  guaranteed?: { item: ItemId; min: number; max: number }[];
}

export type HazardFlag = 'volatile' | 'sharp' | 'radioactive' | 'pressurized';

/** Collision shape on the play plane, in tiles. Defaults to a ball of `radius`. */
export type DebrisShape =
  | { kind: 'ball'; radius: number }
  | { kind: 'box'; halfX: number; halfZ: number; halfY?: number };

/** Volatile debris detonates when pulled too fast or slammed into the hull. */
export interface VolatileSpec {
  /** Approach speed (toward the hopper, tiles/s) above which a beamed canister detonates. */
  maxPullSpeed: number;
  /** Wall impact impulse above which it detonates. */
  impactImpulse: number;
  /** Blast radius (tiles). */
  radius: number;
  /** Peak radial impulse at the centre (linear falloff). */
  impulse: number;
  /** Peak hull damage to wall tiles inside the radius (linear falloff). */
  wallDamage: number;
  /** Seconds of continuous over-pull before detonating (warning window). Default 0. */
  fuse?: number;
}

export interface DebrisDef {
  id: DebrisId;
  name: string;
  /** Mass in tonnes (affects tractor beam pull). */
  mass: number;
  /** Collision radius in tiles. */
  radius: number;
  lootTable: LootTableId;
  hazards: HazardFlag[];
  /** Relative spawn weight for the salvage field. */
  spawnWeight: number;
  /** Seconds of breaking work to salvage. */
  breakTime: number;
  tags: string[];
  /** Physics shape. Default: ball of `radius`. */
  shape?: DebrisShape;
  /** Rough worth for automated tractor targeting. Default 1. */
  value?: number;
  /** Rare wreck: automated arrays ignore it; needs several beams. */
  wreck?: boolean;
  volatile?: VolatileSpec;
  restitution?: number;
  /**
   * Render hint (data only, the sim ignores it): model paths relative to the assets root
   * (e.g. 'models/salvage/rock-a.glb'), one picked per
   * entity. The renderer falls back to a placeholder if empty.
   */
  models?: string[];
}

// ---------------------------------------------------------------- research

export type ModifierOp =
  /** Flat amount added to the base before percentages. */
  | 'add'
  /** Percentage summed with other 'pct' modifiers: 0.1 = +10%, -0.2 = -20%. */
  | 'pct'
  /** Multiplier applied after percentages. */
  | 'mul';

export type ModifierScope =
  | { kind: 'global' }
  | { kind: 'tag'; tag: string }
  | { kind: 'def'; id: string };

export interface ModifierSpec {
  stat: string;
  op: ModifierOp;
  value: number;
  scope: ModifierScope;
}

/**
 * Extra reveal gates on top of the base rule (a node is visible once ALL its prerequisites are
 * unlocked; a node without prerequisites is a root and always visible). If a node lists gates,
 * at least one must also match.
 */
export type RevealRule =
  /** Also needs a specific (non-prerequisite) node unlocked. */
  | { kind: 'nodeUnlocked'; node: ResearchId }
  /** Visible once the player has ever obtained an item. */
  | { kind: 'itemDiscovered'; item: ItemId }
  /** Visible once the parent's test has been passed (tiers opened by the test chain). */
  | { kind: 'testPassed'; test: TestId };

export interface ResearchUnlocks {
  buildings?: BuildingId[];
  recipes?: RecipeId[];
  robots?: RobotId[];
}

export interface ResearchDef {
  id: ResearchId;
  name: string;
  branch: string;
  prerequisites: ResearchId[];
  /** Items that must be delivered to the Core to complete this node. */
  cost: ItemQty[];
  unlocks: ResearchUnlocks;
  modifiers: ModifierSpec[];
  /** Extra reveal gates (empty = visible once all prerequisites are unlocked). */
  revealedBy: RevealRule[];
  /**
   * Optional layout hint for the research tree UI (radial, root in the centre). `lane` offsets the
   * node sideways within its branch (-1 left, 0 centre, 1 right; fractions allowed); `ring`
   * overrides its distance from the centre (default: its depth in the prerequisite graph).
   */
  layout?: { lane?: number; ring?: number };
  description?: string;
}

// ---------------------------------------------------------------- storyteller events

export type EventParam = number | string | boolean;

export interface EventDef {
  id: EventId;
  name: string;
  /** Relative weight when the storyteller picks an event. */
  weight: number;
  /** Earliest tick the event may fire. */
  minTick: number;
  cooldownTicks: number;
  tags: string[];
  /** Behaviour module that runs the event. */
  behaviour: BehaviourId;
  params: Record<string, EventParam>;
  description?: string;
}

// ---------------------------------------------------------------- parent tests

/**
 * What a parent test asks for. Progress is measured live (build / hold / drones / research) or
 * counted from the moment the test started (catch / survive).
 */
export type TestCondition =
  /** Have `count` finished buildings of `building`. */
  | { kind: 'build'; building: BuildingId; count: number }
  /** Hold `count` of `item` in the Core's output plus storage crates. */
  | { kind: 'hold'; item: ItemId; count: number }
  /** Catch `count` debris pieces (of `debris` if given, any otherwise) after the test starts. */
  | { kind: 'catch'; count: number; debris?: DebrisId }
  /** An instance of storyteller event `event` ends after the test starts. */
  | { kind: 'survive'; event: EventId }
  /** Research node `node` is unlocked. */
  | { kind: 'research'; node: ResearchId }
  /** Have `count` drones. */
  | { kind: 'drones'; count: number };

export interface TestReward {
  /** Items put in the Core's output (capped; overflow is dropped beside it). */
  items?: ItemQty[];
  /** Research nodes completed for free. */
  research?: ResearchId[];
  /** Storyteller events the parent sends (e.g. a bonus wreck), after `delayTicks`. */
  events?: { id: EventId; delayTicks: number }[];
}

export interface TestDef {
  id: TestId;
  /** Short goal text, a few words ("Build a collector"). */
  goal: string;
  condition: TestCondition;
  /**
   * Research nodes gated by `{ kind: 'testPassed', test: id }` also open when this passes (derived
   * from the research defs, not listed here).
   */
  reward: TestReward;
  /** Storyteller event the parent sets up for this test (e.g. the storm to survive). */
  event?: { id: EventId; delayTicks: number; /** Re-send this long after it ends while the test is still open. */ retryTicks?: number };
  /** Parent line when the test starts / passes (else a generic line from the table). */
  startLine?: string;
  passLine?: string;
}

// ---------------------------------------------------------------- parent quotas

/**
 * A quota (T119): the parent wants `item` arriving at the Core at `perMinute`, kept up for
 * `holdSeconds`. Quotas run one at a time, in definition order, beside the tests. Only new units
 * count (catches, machine products): see sim/storyteller/quota.ts.
 */
export interface QuotaDef {
  id: QuotaId;
  item: ItemId;
  /** Units a minute that must arrive. */
  perMinute: number;
  /** Seconds the rate must be kept up. */
  holdSeconds: number;
  /** Waits until this test has passed and this research is done. */
  after?: { test?: TestId; research?: ResearchId };
  reward: { items?: ItemQty[]; research?: ResearchId[] };
  /** Parent line when it starts / is met (else a generic line from the table). */
  startLine?: string;
  passLine?: string;
}

// ---------------------------------------------------------------- parent lines

export type ParentMood = 'dry' | 'curious' | 'approving' | 'testing' | 'warning';

export interface ParentLine {
  text: string;
  mood?: ParentMood;
}

// ---------------------------------------------------------------- packs

/** A bundle of content. The base game is one pack; mods/expansions add more. */
export interface ContentPack {
  id: string;
  version: string;
  items?: ItemDef[];
  buildings?: BuildingDef[];
  robots?: RobotDef[];
  recipes?: RecipeDef[];
  lootTables?: LootTableDef[];
  debris?: DebrisDef[];
  research?: ResearchDef[];
  events?: EventDef[];
  /** The parent's test chain, in order. */
  tests?: TestDef[];
  /** The parent's quotas, in order. */
  quotas?: QuotaDef[];
}
