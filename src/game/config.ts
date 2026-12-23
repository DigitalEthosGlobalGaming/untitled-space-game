/**
 * Game-level tuning for the salvage slice. The salvage module's own defaults
 * (sim/salvage/tuning.ts) stay as the tested baseline; these override them for play.
 */
import type { ThinkSchedulerOptions } from '../core/thinkScheduler';
import type { ConstructionTuning } from '../sim/construction/construction';
import type { BreachTuning } from '../sim/atmosphere/breach';
import type { ProductionTuning } from '../sim/production/production';
import type { DroneTuning } from '../sim/drones/tuning';
import type { ItemCounts } from '../sim/inventory/inventory';
import type { PowerGridTuning } from '../sim/power/powerGrid';
import type { FireTuning } from '../sim/fire/fire';
import type { StreamConfig, StreamGrowth } from '../sim/salvage/debrisField';
import type { GlintTuning } from '../sim/salvage/glint';
import type { SalvageTuning } from '../sim/salvage/tuning';
import type { ParentTuning } from '../sim/storyteller/parent';
import type { QuotaTuning } from '../sim/storyteller/quota';
import type { FlowTuning } from '../sim/stats/flowStats';
import type { LogTuning } from '../sim/stats/stationLog';
import type { StorytellerConfig } from '../sim/storyteller/storyteller';

export const GAME_SALVAGE_TUNING: Partial<SalvageTuning> = {
  // Higher gain = debris keeps its speed until close to the catch ring, so a full-speed pull
  // arrives "rough" and a gentle (Shift) pull arrives "clean".
  beamApproachGain: 2.2,
  cleanCatchSpeed: 2.2,
  hopperCaptureSpeed: 1.1,
  // Hold to pull: a fresh grab is weak and slow, so passing debris first slows, then turns
  // toward the Core, and keeps accelerating the longer it's held.
  beamRampTime: 3,
  beamRampStartSpeed: 0.2,
  beamRampStartForce: 0.3,
  // Let go and debris eases back to the stream's left-to-right drift.
  driftReturnTime: 2,
};

// Raft-like trickle: a few pieces at a time, drifting slowly past within beam reach.
export const GAME_STREAM: Partial<StreamConfig> = {
  /** Pieces per second (~one every 7 s). */
  spawnRate: 0.14,
  /** Slow left-to-right drift (m/s); a piece takes about a minute to cross the field. */
  driftX: 1.3,
  /** Keep the stream in a band around the station so most pieces pass within beam range. */
  spawnLine: { ax: -42, az: -13, bx: -42, bz: 13 },
  maxDebris: 24,
};

/** At full Core Reach (56 tiles) the band is 40 tiles either side instead of 13. */
export const STREAM_GROWTH: StreamGrowth = { fromRange: 20, width: 0.75, out: 0.4 };

/** Glinting debris (T117): rare prizes for the player's own beam. At ~8.5 pieces a minute, 1 in 200 is about one per 24 min. */
export const GLINT_TUNING: GlintTuning = {
  chance: 1 / 200,
  /** None in the first 3 minutes. */
  minTick: 20 * 180,
  prizes: [
    { item: 'data_core', weight: 4, min: 2, max: 3 },
    { item: 'gear', weight: 3, min: 8, max: 12 },
  ],
  newItem: { weight: 3, min: 3, max: 5 },
};

export const GAME_CONFIG = {
  /** Station grid size in tiles (centred on world origin). */
  gridSize: 48,
  /** Starter station: walls ring of this size, Core in the middle. */
  stationSize: 6,
  /** Debris stops on a ring this far from the Core centre (+ its own radius): just outside the hull. */
  coreStandoff: 4.35,
  /** Capture margin beyond the stop ring. */
  coreCaptureMargin: 0.9,
  /** Gentle pull = beamSpeed × this. */
  gentlePullFactor: 0.3,
  /** Hand tug (T115): ticks before the same player can tug again. */
  tugCooldownTicks: 10,
  /** Tugs reach this much farther than the Core beam (× its range). */
  tugRangeFactor: 1.35,
  /** Hull damage per N·s of impact impulse (explosions deal their own damage). */
  hullDamagePerImpulse: 1.5,
  /** Default priority (0..10) of a new storage crate. */
  defaultStoragePriority: 5,
  /**
   * Requests (B4): a source's distance to the requester counts this many times over the drone's
   * walk to the source, so the source nearest the requester wins (a crate next door beats a far output).
   */
  requestSourceWeight: 3,
  /** Debug 'fill storage': item put in an unfiltered, empty crate. */
  debugFillItem: 'scrap_plate',
  /**
   * Radius (tiles) of a collector's own catch zone, centred on the collector: about a 6×6-tile
   * area. Collectors pull debris here, not to the Core; catches land in the collector's own hold.
   */
  collectorCatchRadius: 3,
  /** Pieces a collector's beam holds at once (its own pulls plus a Core redirect to it). Not a stat. */
  collectorMaxTargets: 1,
  /** Items a collector holds (any mix of types). Drones haul them out; a full collector stops pulling. */
  collectorStorage: 10,
  /** A collector that lost power while pulling waits this many ticks before trying again. */
  collectorRetryTicks: 40,
  /** Wrecks spawn on lanes this far (min, max) to either side of the station centre. */
  wreckLaneOffset: [6, 11] as [number, number],
  /** Platform colliders are rebuilt per square chunk of this many tiles (merged rects). */
  floorChunkSize: 16,
} as const;

type Widen<T> = T extends number ? number : T;
export type GameConfig = { -readonly [K in keyof typeof GAME_CONFIG]: Widen<(typeof GAME_CONFIG)[K]> };

/**
 * The Core's output inventory caps per item ('*' = anything else). Catches that would exceed a
 * cap are lost (with a fizzle effect).
 */
export const CORE_OUTPUT_CAPS: ItemCounts = {
  scrap_plate: 30,
  wire: 20,
  gear: 20,
  circuit: 10,
  data_core: 10,
  '*': 10,
};

/** Drone AI. Per-drone stats (speed, reach, carry, drains) are on the robot def (content/base/robots.ts). */
export const DRONE_TUNING: DroneTuning = {
  robot: 'drone',
  /** Drones spawned at new game, so the player can build right away; more come from the Core menu. Tests set their own. */
  startingDrones: 1,
  /** Drones the Core alone supports; each built Drone Hub adds its `droneCapacity` stat (see DroneSystem.capacity()). */
  maxDrones: 3,
  lowBattery: 0.25,
  topUpBelow: 0.7,
  parkRadius: 2,
  chargedAt: 0.98,
  flatSpeedFactor: 0.35,
  thinkIntervalTicks: 10,
  avoidTicks: 200,
  pathRequestsPerTick: 8,
  // Default job order: recharge > douse a fire > repair > build > deconstruct > haul > top-up.
  weights: { recharge: 100, douse: 40, repair: 8, build: 6, deconstruct: 4, haul: 2, topUp: 0.5 },
  distanceFalloff: 40,
  candidatesPerCategory: 6,
  chargerQueuePenalty: 6,
  unpoweredChargerTicks: 200,
  droneOrderPriority: 8,
};

export const CONSTRUCTION_TUNING: ConstructionTuning = {
  sitePriority: 5,
  deconstructRefund: 0.5,
  deconstructTimeFactor: 0.5,
};

export const POWER_TUNING: PowerGridTuning = {
  chargerPriority: 5,
  collectorPriority: 3,
  // Max charge/discharge rate = max(batteryMinRate, supply × batteryRateFactor, capacity × batteryCapacityRate):
  // Core 2000 J / 20 W → 50 W; Battery 5000 J → 50 W.
  batteryRateFactor: 2.5,
  batteryCapacityRate: 0.01,
  batteryMinRate: 10,
  batteryStartFraction: 1,
  // Player power priority (0 low … 3 critical) outranks the kind base above: shed key = priority × step + base.
  playerPriorityStep: 100,
};

/**
 * Storyteller pacing (T97–T99). Event-specific numbers (duration, warning lead, storm density,
 * derelict lane, minTier…) are params on the event defs in content/base/events.ts.
 */
export const STORYTELLER_TUNING: StorytellerConfig = {
  /** Routine derelict wreck beat (not the derelict signal event). */
  firstWreck: [20 * 120, 20 * 180],
  wreckInterval: [20 * 120, 20 * 180],
  /** Nothing random in the first several minutes (the parent's tests may still send events). */
  firstEventTick: 20 * 60 * 8,
  /** From one event's end to the next random pick: 4–7 min, divided by escalation. */
  eventGap: [20 * 60 * 4, 20 * 60 * 7],
  /** Always at least 90 s of quiet between events. */
  minGapTicks: 20 * 90,
  /** Nothing eligible: look again in 30 s. */
  retryTicks: 20 * 30,
  /** escalation = 1 + min(max, tier × perTier + buildings × perBuilding): shorter gaps, denser storms. */
  escalationPerTier: 0.06,
  escalationPerBuilding: 0.01,
  maxEscalation: 1.5,
};

/** The parent's tests and lines (T95/T96). The chain itself is content/base/tests.ts. */
export const PARENT_TUNING: ParentTuning = {
  enabled: true,
  /** First test (and the welcome line) 5 s in. */
  firstTestTick: 20 * 5,
  /** Pause after a pass before the next test, so the pass line isn't stepped on. */
  nextTestDelayTicks: 20 * 8,
  /** No player command for 3 min: an idle remark. */
  idleTicks: 20 * 60 * 3,
  voice: {
    /** The parent speaks rarely: at most one line every 20 s. */
    minGapTicks: 20 * 20,
    /** The same ambient remark (idle, breach…) at most once every 2 min. */
    keyCooldownTicks: 20 * 120,
    /** A test/event line that has to wait is dropped after 45 s. */
    pendingTtlTicks: 20 * 45,
  },
};

/** The parent's quotas (T119). The quotas themselves are content/base/quotas.ts. */
export const QUOTA_TUNING: QuotaTuning = {
  enabled: true,
  /** The rate is measured over this many seconds of arrivals. */
  windowSeconds: 60,
  /** While the rate is short, progress drains at this fraction of the speed it fills. */
  falloff: 0.25,
  /** Pause after a quota is met before the next one. */
  nextDelayTicks: 20 * 45,
  /** A quota never starts this soon after a test starts or passes: one thing at a time. */
  clearOfTestTicks: 20 * 8,
};

/**
 * Breaches (T102) and doors. Push and eject distances are in tiles; vent strength (0..1) comes
 * from the atmosphere (room pressure × how fast it vents).
 */
export const BREACH_TUNING: BreachTuning = {
  /** A venting room with at least this pressure counts as breached ('atmo.breach'). */
  breachMinPressure: 0.05,
  /** Drones and piles slide toward the hole at this speed (tiles/s) at vent strength 1. */
  pushSpeed: 6,
  /** No push below this vent strength. */
  minPushStrength: 0.05,
  /** Within this distance (tile centre to a hole tile's centre) a pushed thing is blown out. */
  ejectDistance: 0.6,
  /** Speed (tiles/s) ejected debris leaves the hole with. */
  ejectSpeed: 3,
  /** Debris def a blown-out drone becomes, and the one a blown-out pile becomes. */
  lostDroneDebris: 'lost_drone',
  cargoDebris: 'ejected_cargo',
  /** Doors open while a drone stands in them (gas flows through); airlocks never open. */
  doorsOpenForDrones: true,
};

/** Item rates (T120): 5 s buckets, 5 minutes of history; rates average 2 minutes, never over less than 30 s. */
export const FLOW_TUNING: FlowTuning = {
  bucketTicks: 20 * 5,
  buckets: 60,
  rateBuckets: 24,
  minRateSeconds: 30,
};

/** Station log (T121). */
export const LOG_TUNING: LogTuning = {
  cap: 200,
  /** The same thing again within 90 s raises the entry's count instead of adding one. */
  mergeTicks: 20 * 90,
  /** "Biggest catch so far" starts at this many units and must beat the last one by the factor. */
  recordMin: 10,
  recordFactor: 1.2,
};

/** Fire (T143): a setback. Left alone a building burns out in about 100 s; one drone puts a fresh fire out in seconds. */
export const FIRE_TUNING: FireTuning = {
  startHeat: 0.3,
  heatRate: 0.025,
  burnSeconds: 90,
  spreadSeconds: 25,
  spreadGap: 1,
  o2Use: 0.05,
  minO2: 0.03,
  wetSeconds: 20,
  dronesPerFire: 2,
  repairFactor: 0.4,
};

/** Smelters, fabricators, combustion generators and recyclers (T104–T106, T109). Per-building numbers are def stats. */
export const PRODUCTION_TUNING: ProductionTuning = {
  /** Logistics priority (0..10) of machine input requests: below blueprints (5), so building comes first. */
  inputPriority: 3,
  /** A new smelter accepts this item (null = any smeltable, 'none' = nothing). */
  defaultSmelterInput: 'scrap_plate',
  /** A new combustion generator burns this fuel (null = any fuel, 'none' = nothing). */
  defaultGeneratorFuel: null,
  /** A new recycler (T109) consumes nothing until the player picks an item. */
  defaultRecyclerItem: 'none',
  /** A new recycler's request priority: 0, the lowest, so every other request comes first. */
  recyclerPriority: 0,
  /** What recyclers yield (and so can't be set to recycle). */
  recyclerOutput: 'scrap_plate',
  /** Without this the first Fabricator presses every plate into gears and building stalls. */
  stockReserve: { scrap_plate: 10 },
};

/** Co-op networking (src/net). Steps are sim steps (20 a second). */
export const NET_TUNING = {
  maxPlayers: 4,
  /**
   * STUN servers for connecting by hand (long pasted codes), without the lobby service. Empty:
   * nothing is contacted, and players must be on the same network. Join codes use LOBBY_TUNING.
   */
  stunServers: [] as string[],
  /** Drone decisions per step in co-op. Replaces single player's time budget, which depends on the machine. */
  thinksPerStep: 12,
  /** Steps between state hashes. */
  hashEverySteps: 100,
  /** A diverged client gets a fresh snapshot at most this often (s); the wait doubles each time... */
  resyncMinSeconds: 10,
  /** ...and a client that needs more than this many (each forgiven after `resyncForgiveSeconds`) is dropped. */
  resyncLimit: 5,
  resyncForgiveSeconds: 300,
  /** Confirmed steps a client keeps in hand against jitter: starts at min, grows when it runs dry. */
  bufferMinSteps: 1,
  bufferMaxSteps: 6,
  /** A client with more than this many steps waiting asks for a snapshot instead of replaying them. */
  maxBacklogSteps: 900,
  /** Most sim steps one update() may run (covers a background tab's one timer a second). */
  maxStepsPerUpdate: 30,
  presenceHz: 10,
  pingSeconds: 1,
  /** No message for this long (s): the link is dead. */
  timeoutSeconds: 12,
  /** Time a new connection has to say hello and load its snapshot (s). */
  joinTimeoutSeconds: 60,
  /** A client without a confirmed step for this long (ms) reports `stalled`. */
  stallMs: 400,
  /** Per client: sustained commands a second, and burst. Extra ones are dropped. */
  commandsPerSecond: 30,
  commandBurst: 120,
  /** Per client: messages a second (sustained) and burst; more ends the connection. */
  messagesPerSecond: 120,
  messageBurst: 600,
  /** Characters per message from a client, and per snapshot chunk (safe for every browser's data channel). */
  maxMessageChars: 60_000,
  snapshotChunkChars: 16_000,
  maxSnapshotChars: 32_000_000,
  /** Unsent characters at which a client that isn't keeping up is dropped. */
  maxUnsentChars: 40_000_000,
};
export type NetTuning = typeof NET_TUNING;

export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

/** Internet play with short join codes (src/app/net). Contacted only when hosting or joining. */
export const LOBBY_TUNING = {
  /**
   * The PeerJS server that introduces players to each other. It sees their IP addresses and the
   * join code, never the game's data. Default: the public one; point this at your own to replace it.
   */
  broker: { host: '0.peerjs.com', port: 443, path: '/', key: 'peerjs', secure: true },
  /**
   * STUN and TURN servers for getting through routers. Null: the list PeerJS ships with. A TURN
   * relay of your own: [{ urls: 'turn:turn.example.org:3478', username: '...', credential: '...' }].
   */
  iceServers: null as IceServer[] | null,
  /** Longest wait for the broker, and for a direct connection after that (s). */
  brokerSeconds: 15,
  connectSeconds: 25,
  /** Waits between tries to reach the broker again (s); the last one repeats. */
  retrySeconds: [1, 2, 5, 10, 20, 30, 60],
  /** Connections that haven't been let in yet: how many at once, time to say hello and to enter a password (s). */
  maxWaiting: 8,
  helloSeconds: 10,
  passwordSeconds: 120,
  /** Wrong passwords before a connection is closed. */
  triesPerLink: 3,
  /** Wrong passwords before every further check waits, doubling from the first delay to the last (s). */
  freeFailures: 3,
  failureDelaySeconds: 0.25,
  maxFailureDelaySeconds: 5,
  /** One failure is forgotten after this long (s). */
  forgiveSeconds: 60,
};
export type LobbyTuning = typeof LOBBY_TUNING;

export interface GameOptions {
  seed: string | number;
  tuning?: Partial<SalvageTuning>;
  stream?: Partial<StreamConfig>;
  glint?: Partial<GlintTuning>;
  fire?: Partial<FireTuning>;
  storyteller?: Partial<StorytellerConfig>;
  /** Parent tests and lines; `voice` replaces the whole voice tuning when given. */
  parent?: Partial<ParentTuning>;
  /** Parent quotas (they also need the parent enabled). */
  quotas?: Partial<QuotaTuning>;
  config?: Partial<GameConfig>;
  drones?: Partial<DroneTuning>;
  construction?: Partial<ConstructionTuning>;
  power?: Partial<PowerGridTuning>;
  breach?: Partial<BreachTuning>;
  production?: Partial<ProductionTuning>;
  coreCaps?: ItemCounts;
  /** Think scheduler options (tests use an unlimited budget for determinism). */
  think?: ThinkSchedulerOptions;
  /** Clock for system timings (ms). */
  now?: () => number;
}
