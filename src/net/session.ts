/**
 * What the app sees of a co-op game, whichever side it is on: call `update()` every frame (and
 * from a timer while the tab is hidden) instead of stepping the sim, draw with `alpha`, and send
 * commands through `dispatch`. See hostSession.ts and clientSession.ts.
 */
import { performanceClock } from '../core/loop';
import { NET_TUNING, type NetTuning } from '../game/config';
import type { Game } from '../game/game';
import { SIM_HZ } from '../sim/world';
import type { Command, CommandPayloads, CommandType } from './commands';
import type { CloseCode, PlayerInfo, PresenceData, StepCommand } from './protocol';

const STEP_MS = 1000 / SIM_HZ;

export type SessionStatus =
  | 'connecting' // waiting for the host's answer
  | 'joining' // downloading the station (see `progress`)
  | 'playing'
  | 'closed'; // see `closed`

export interface SessionOptions {
  /** This player's name. */
  name: string;
  /**
   * Identifies the app build (any string). Peers on different builds are refused: the same content
   * can still behave differently in changed code.
   */
  build?: string;
  tuning?: Partial<NetTuning>;
  /** Monotonic wall clock in ms. */
  now?: () => number;
  /** Wraps every sim step (e.g. to time it). Must call `step` exactly once. */
  runStep?: (step: () => void) => void;
}

export interface SessionClosed {
  code: CloseCode;
  /** Extra detail in English (e.g. both versions on a mismatch); may be empty. */
  detail: string;
}

export interface OtherPlayer extends PlayerInfo, PresenceData {}

export abstract class CoopSession {
  abstract readonly role: 'host' | 'client';
  status: SessionStatus = 'connecting';
  /** Set once the session has ended. */
  closed: SessionClosed | null = null;
  /** Everyone in the game, host first. */
  players: PlayerInfo[] = [];
  /** Fraction between the previous and current sim state to draw at, 0..1 (holds at 1 when starved). */
  alpha = 0;
  /** Status, players, progress or `closed` changed. */
  onChange: (() => void) | null = null;

  readonly tuning: NetTuning;
  protected readonly now: () => number;
  protected readonly build: string;
  protected readonly presenceById = new Map<string, PresenceData>();
  protected myPresence: PresenceData | null = null;
  private readonly runStep: (step: () => void) => void;
  /** Time owed to the sim, in steps. */
  protected acc = 0;
  private savedThink: { budgetMs: number; maxPerTick: number } | null = null;

  constructor(opts: SessionOptions) {
    this.tuning = { ...NET_TUNING, ...opts.tuning };
    this.now = opts.now ?? performanceClock.now;
    this.build = opts.build ?? '';
    this.runStep = opts.runStep ?? ((step) => step());
  }

  /** The shared game; null on a client until it has joined. */
  abstract readonly game: Game | null;
  /** This player's id: use it wherever the UI or a command needs one. Empty until joined. */
  abstract readonly playerId: string;

  /** Process time and run the sim steps that are due. Returns how many ran. */
  abstract update(): number;
  /** Send a command of this player's. Ignored while joining. */
  abstract send<K extends CommandType>(type: K, data: CommandPayloads[K]): void;
  /**
   * Leave (client) or end co-op for everyone (host). However a session ends, the game goes on
   * alone: `update` and `send` keep working, just without the others.
   */
  abstract close(): void;

  /** As `send`, for a ready-made command; its playerId and tick are ignored. */
  readonly dispatch = (cmd: Command): void => {
    this.send(cmd.type, cmd.data as CommandPayloads[CommandType]);
  };

  /** This player's cursor and camera; sent about 10 times a second. Call as often as you like. */
  setPresence(p: PresenceData): void {
    this.myPresence = p;
  }

  /** The other players with where they point and look (only those heard from). */
  others(): OtherPlayer[] {
    const out: OtherPlayer[] = [];
    for (const p of this.players) {
      const pres = p.id === this.playerId ? undefined : this.presenceById.get(p.id);
      if (pres) out.push({ ...p, ...pres });
    }
    return out;
  }

  /** Run one sim step with exactly these commands. */
  protected step(game: Game, commands: readonly StepCommand[]): void {
    const { sim } = game;
    for (const c of commands) sim.commands.enqueue({ type: c.type, playerId: c.playerId, tick: sim.tick, data: c.data } as Command);
    this.runStep(() => sim.step());
  }

  /** Drone thinking normally has a time budget, which would differ per machine; in co-op it is a count. */
  protected useCoopThinking(game: Game): void {
    const { think } = game.sim;
    this.savedThink ??= { budgetMs: think.budgetMs, maxPerTick: think.maxPerTick };
    think.budgetMs = Infinity;
    think.maxPerTick = this.tuning.thinksPerStep;
  }

  /** Run the steps due after `dt` ms at the normal pace; time that can't be caught up is dropped. */
  protected runSteady(dt: number, step: () => void): number {
    this.acc += dt / STEP_MS;
    // The epsilon keeps rounding from delaying a step that is due exactly now.
    const due = Math.min(Math.floor(this.acc + 1e-9), this.tuning.maxStepsPerUpdate);
    for (let i = 0; i < due; i++) step();
    this.acc = Math.max(0, this.acc - due) % 1;
    this.alpha = this.acc;
    return due;
  }

  /** Playing on after the session ended. */
  protected updateAlone(dt: number): number {
    const { game } = this;
    return game ? this.runSteady(dt, () => this.step(game, [])) : 0;
  }

  protected sendAlone(type: CommandType, data: unknown, playerId = this.playerId): void {
    const { game } = this;
    if (game) game.sim.enqueue({ type, playerId, tick: game.sim.tick, data } as Command);
  }

  protected finish(code: CloseCode, detail: string): void {
    if (this.closed) return;
    this.closed = { code, detail };
    this.status = 'closed';
    this.presenceById.clear();
    if (this.game && this.savedThink) Object.assign(this.game.sim.think, this.savedThink);
    this.onChange?.();
  }
}

/** Allows `rate` a second on average, `burst` at once. */
export class RateLimit {
  private tokens: number;
  private last: number;
  private readonly rate: number;
  private readonly burst: number;

  constructor(rate: number, burst: number, now: number) {
    this.rate = rate;
    this.burst = burst;
    this.tokens = burst;
    this.last = now;
  }

  take(now: number): boolean {
    this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) / 1000) * this.rate);
    this.last = now;
    if (this.tokens < 1) return false;
    this.tokens--;
    return true;
  }
}
