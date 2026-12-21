/**
 * Storyteller stub: schedules a derelict wreck every few minutes (seeded). The full storyteller
 * will pick weighted EventDefs from content (see content/base/events.ts) and run their behaviour
 * modules; this stub only drives the salvage "derelict drift" beat.
 */
import type { Rng } from '../../core/rng';

export interface StorytellerConfig {
  /** Ticks before the first wreck can appear (min, max). */
  firstWreck: [number, number];
  /** Ticks between wrecks (min, max). */
  wreckInterval: [number, number];
}

export const DEFAULT_STORYTELLER: StorytellerConfig = {
  firstWreck: [20 * 120, 20 * 180],
  wreckInterval: [20 * 120, 20 * 180],
};

export interface StorytellerState {
  nextWreckTick: number;
  wrecks: number;
}

export class Storyteller {
  config: StorytellerConfig;
  nextWreckTick = -1;
  wrecks = 0;

  constructor(config: Partial<StorytellerConfig> = {}) {
    this.config = { ...DEFAULT_STORYTELLER, ...config };
  }

  /** Returns true when a wreck should spawn this tick. */
  update(tick: number, rng: Rng): boolean {
    if (this.nextWreckTick < 0) this.nextWreckTick = tick + rng.int(...this.config.firstWreck);
    if (tick < this.nextWreckTick) return false;
    this.wrecks++;
    this.nextWreckTick = tick + rng.int(...this.config.wreckInterval);
    return true;
  }

  save(): StorytellerState {
    return { nextWreckTick: this.nextWreckTick, wrecks: this.wrecks };
  }

  load(s: StorytellerState): void {
    this.nextWreckTick = s.nextWreckTick;
    this.wrecks = s.wrecks;
  }
}
