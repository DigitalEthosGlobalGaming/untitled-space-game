/**
 * When to re-read sim state that only changes on a sim step (contents, membership, progress):
 * once per tick instead of every rendered frame. While paused the tick stands still but commands
 * still apply (players queue builds), so it also opens every `pausedPeriod` seconds then.
 */
export interface GateSim {
  readonly tick: number;
  readonly paused: boolean;
}

export class SimGate {
  private tick = Number.NaN;
  private t = 0;
  private readonly sim: () => GateSim;
  private readonly pausedPeriod: number;

  constructor(sim: () => GateSim, pausedPeriod = 0.1) {
    this.sim = sim;
    this.pausedPeriod = pausedPeriod;
  }

  /** Advance by `dt` seconds; true when sim-derived data should be refreshed this frame. */
  poll(dt: number): boolean {
    const s = this.sim();
    this.t += dt;
    if (s.tick !== this.tick || (s.paused && this.t >= this.pausedPeriod)) {
      this.tick = s.tick;
      this.t = 0;
      return true;
    }
    return false;
  }

  /** Open on the next poll. */
  invalidate(): void {
    this.tick = Number.NaN;
  }
}
