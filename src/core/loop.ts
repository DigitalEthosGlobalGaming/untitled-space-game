/**
 * Fixed-timestep game loop with accumulator, capped catch-up and render
 * interpolation alpha. The sim step and render callbacks are separate.
 *
 * `pause()` here is an app-level pause (e.g. tab hidden / debug). The
 * gameplay pause lives in the sim (it is replicated state), and the sim still
 * gets stepped while gameplay-paused so it can process queued commands.
 */

export interface Clock {
  /** Monotonic time in milliseconds. */
  now(): number;
}

export const performanceClock: Clock = {
  now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
};

export interface LoopOptions {
  /** Called once per fixed step with dt in seconds. */
  step: (dtSeconds: number) => void;
  /** Called once per frame with interpolation alpha in [0, 1). */
  render?: (alpha: number, frameDtMs: number) => void;
  /** Sim rate in Hz. Default 20. */
  hz?: number;
  /** Max fixed steps per frame before the backlog is dropped. Default 5. */
  maxStepsPerFrame?: number;
  /** Injectable clock. Default performance.now(). */
  clock?: Clock;
  /** Injectable frame scheduler. Default requestAnimationFrame. */
  requestFrame?: (cb: (time: number) => void) => number;
  cancelFrame?: (handle: number) => void;
}

export interface LoopStats {
  /** Total fixed steps run. */
  steps: number;
  /** Total frames processed. */
  frames: number;
  /** Total sim time dropped due to the catch-up cap, in ms. */
  droppedMs: number;
  /** Steps run in the last frame. */
  lastFrameSteps: number;
}

export class FixedStepLoop {
  readonly stepMs: number;
  readonly dtSeconds: number;
  readonly maxStepsPerFrame: number;
  readonly stats: LoopStats = { steps: 0, frames: 0, droppedMs: 0, lastFrameSteps: 0 };

  private readonly stepFn: (dt: number) => void;
  private readonly renderFn: ((alpha: number, frameDtMs: number) => void) | undefined;
  private readonly clock: Clock;
  private readonly requestFrame: ((cb: (time: number) => void) => number) | undefined;
  private readonly cancelFrame: ((handle: number) => void) | undefined;
  /** Use the frame callback's timestamp (vsync-aligned) instead of reading the clock. */
  private readonly useFrameTime: boolean;

  private accumulator = 0;
  private lastTime: number | null = null;
  private handle: number | null = null;
  private _running = false;
  private _paused = false;
  private _alpha = 0;

  constructor(opts: LoopOptions) {
    const hz = opts.hz ?? 20;
    this.stepMs = 1000 / hz;
    this.dtSeconds = 1 / hz;
    this.maxStepsPerFrame = opts.maxStepsPerFrame ?? 5;
    this.stepFn = opts.step;
    this.renderFn = opts.render;
    this.clock = opts.clock ?? performanceClock;
    // requestAnimationFrame's timestamp is the frame's vsync time (same timebase as
    // performance.now()). Reading the clock inside the callback instead adds however late the
    // callback started (input handlers, GC, layout) to alpha, which reads as positional judder.
    this.useFrameTime = !opts.clock;
    const raf = typeof requestAnimationFrame !== 'undefined' ? requestAnimationFrame : undefined;
    const caf = typeof cancelAnimationFrame !== 'undefined' ? cancelAnimationFrame : undefined;
    this.requestFrame = opts.requestFrame ?? (raf ? (cb) => raf(cb) : undefined);
    this.cancelFrame = opts.cancelFrame ?? (caf ? (h) => caf(h) : undefined);
  }

  /** Interpolation factor between previous and current sim state. */
  get alpha(): number {
    return this._alpha;
  }
  get running(): boolean {
    return this._running;
  }
  get paused(): boolean {
    return this._paused;
  }

  start(): void {
    if (this._running) return;
    this._running = true;
    this.lastTime = null;
    this.schedule();
  }

  stop(): void {
    this._running = false;
    if (this.handle !== null && this.cancelFrame) this.cancelFrame(this.handle);
    this.handle = null;
  }

  /** Stop stepping the sim; rendering continues. */
  pause(): void {
    this._paused = true;
  }

  resume(): void {
    if (!this._paused) return;
    this._paused = false;
    // Don't let paused wall time turn into a catch-up burst.
    this.accumulator = 0;
    this.lastTime = null;
  }

  /**
   * Process one frame. Called by the RAF driver, or manually (tests, headless).
   * Returns the number of sim steps run.
   */
  frame(now: number = this.clock.now()): number {
    const frameDt = this.lastTime === null ? 0 : Math.max(0, now - this.lastTime);
    this.lastTime = now;
    let steps = 0;
    if (!this._paused) {
      this.accumulator += frameDt;
      while (this.accumulator >= this.stepMs && steps < this.maxStepsPerFrame) {
        this.stepFn(this.dtSeconds);
        this.accumulator -= this.stepMs;
        steps++;
      }
      if (this.accumulator >= this.stepMs) {
        // Too far behind: drop whole steps of backlog so the frame rate holds.
        const keep = this.accumulator % this.stepMs;
        this.stats.droppedMs += this.accumulator - keep;
        this.accumulator = keep;
      }
      this._alpha = this.accumulator / this.stepMs;
    }
    this.stats.steps += steps;
    this.stats.frames++;
    this.stats.lastFrameSteps = steps;
    this.renderFn?.(this._alpha, frameDt);
    return steps;
  }

  private schedule(): void {
    if (!this._running || !this.requestFrame) return;
    this.handle = this.requestFrame((time) => {
      if (!this._running) return;
      this.frame(this.useFrameTime && Number.isFinite(time) ? time : this.clock.now());
      this.schedule();
    });
  }
}
