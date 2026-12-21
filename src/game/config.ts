/**
 * Game-level tuning for the salvage slice. The salvage module's own defaults
 * (sim/salvage/tuning.ts) stay as the tested baseline; these override them for play.
 */
import type { ThinkSchedulerOptions } from '../core/thinkScheduler';
import type { ConstructionTuning } from '../sim/construction/construction';
import type { DroneTuning } from '../sim/drones/tuning';
import type { ItemCounts } from '../sim/inventory/inventory';
import type { PowerGridTuning } from '../sim/power/powerGrid';
import type { StreamConfig } from '../sim/salvage/debrisField';
import type { SalvageTuning } from '../sim/salvage/tuning';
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
  /** Hull damage per N·s of impact impulse (explosions deal their own damage). */
  hullDamagePerImpulse: 1.5,
  /** Default priority (0..10) of a new storage crate. */
  defaultStoragePriority: 5,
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
  // Default job order: recharge > repair > build > deconstruct > haul > top-up.
  weights: { recharge: 100, repair: 8, build: 6, deconstruct: 4, haul: 2, topUp: 0.5 },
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
  batteryRateFactor: 2.5,
  batteryStartFraction: 1,
};

export interface GameOptions {
  seed: string | number;
  tuning?: Partial<SalvageTuning>;
  stream?: Partial<StreamConfig>;
  storyteller?: Partial<StorytellerConfig>;
  config?: Partial<GameConfig>;
  drones?: Partial<DroneTuning>;
  construction?: Partial<ConstructionTuning>;
  power?: Partial<PowerGridTuning>;
  coreCaps?: ItemCounts;
  /** Think scheduler options (tests use an unlimited budget for determinism). */
  think?: ThinkSchedulerOptions;
  /** Clock for system timings (ms). */
  now?: () => number;
}
