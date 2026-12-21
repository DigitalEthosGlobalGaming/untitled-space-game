/**
 * Game-level tuning for the salvage slice. The salvage module's own defaults
 * (sim/salvage/tuning.ts) stay as the tested baseline; these override them for play.
 */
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
  /** Tractor arrays must be within this Chebyshev distance of the structure. */
  arrayMaxDistance: 2,
  /** Wrecks spawn on lanes this far (min, max) to either side of the station centre. */
  wreckLaneOffset: [6, 11] as [number, number],
} as const;

type Widen<T> = T extends number ? number : T;
export type GameConfig = { -readonly [K in keyof typeof GAME_CONFIG]: Widen<(typeof GAME_CONFIG)[K]> };

export interface GameOptions {
  seed: string | number;
  tuning?: Partial<SalvageTuning>;
  stream?: Partial<StreamConfig>;
  storyteller?: Partial<StorytellerConfig>;
  config?: Partial<GameConfig>;
  /** Clock for system timings (ms). */
  now?: () => number;
}
