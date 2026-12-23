/**
 * One running game: owns the Game, its views (gameViews.ts), the 20 Hz loop and the autosave,
 * from `GameSession.create` to `dispose`. The shell (app.ts) decides what to start and shows the
 * menus around it. Main thread only.
 *
 * Co-op: a session runs whatever Game it is given (e.g. one downloaded from the host), as
 * `playerId`, and a `StepDriver` stands in for the plain `sim.step()` and for where this player's
 * commands go. When the game's state is replaced under it (a resync), or the player becomes
 * someone else (a guest keeps the station), `rebuild` makes the views again from scratch.
 */
import type { AudioLevels } from '../audio/levels';
import { FixedStepLoop } from '../core/loop';
import type { Game } from '../game/game';
import { makeCommand, type Command } from '../net/commands';
import type { GameRenderer } from '../render/gameRenderer';
import { snapshotSim, type SaveSnapshot } from '../save/serializer';
import { autosaveSlot, type GameIdentity, type SaveStore } from '../save/store';
import type { SettingsStore } from '../settings/settings';
import type { PlayerController } from '../ui/playerController';
import { GameViews, type CoopRole } from './gameViews';
import { startHeartbeat } from './heartbeat';
import { PauseHold } from './pauseHold';
import { dropOthers } from './startGame';

/** How often a session that runs in the background checks on itself, and how long without a frame counts as that (ms). */
const BEAT_MS = 250;
const NO_FRAMES_MS = 400;

/** What advances the game and carries this player's commands. */
export interface StepDriver {
  /** Called 20 times a second. Steps the sim zero or more times. */
  step?(game: Game): void;
  /**
   * For a driver with its own clock (a CoopSession): called every frame instead of `step`, runs
   * whatever steps are due and returns the interpolation fraction to draw at.
   */
  frame?(game: Game): number;
  /** Send this player's command on its way (default: queue it in the local sim). */
  send?(command: Command, game: Game): void;
  /** Keep calling `frame` while the tab is hidden: others depend on this game. */
  background?: boolean;
  dispose?(): void;
}

export const LOCAL_DRIVER: StepDriver = { step: (game) => game.sim.step() };

export interface SessionOptions {
  container: HTMLElement;
  /** A game ready to run; the session disposes it. */
  game: Game;
  who: GameIdentity;
  settings: SettingsStore;
  levels: AudioLevels;
  /** Where to autosave; null never saves (a co-op guest). */
  saves: SaveStore | null;
  playerId?: string;
  driver?: StepDriver;
  /** The pause menu stops the world (default true; false with other players in the game). */
  menuPauses?: boolean;
}

export class GameSession {
  readonly game: Game;
  who: GameIdentity;
  playerId: string;
  /** Where this session saves, or null. */
  saves: SaveStore | null;
  /** Esc with nothing left to cancel, or gamepad Start. */
  onMenu: (() => void) | null = null;
  /** Debug: delete this game's autosave and start over. */
  onWipe: (() => void) | null = null;
  /** Debug: leave for a test scene. */
  onScene: ((id: string) => void) | null = null;
  /** The autosave started or stopped failing. */
  onSaveProblem: ((problem: string | null) => void) | null = null;
  /** After every drawn frame. */
  onFrame: ((view: GameRenderer, controller: PlayerController, dtMs: number) => void) | null = null;

  private readonly opts: SessionOptions;
  private driver: StepDriver;
  /** Null while they are being rebuilt. */
  private views: GameViews | null = null;
  private readonly loop: FixedStepLoop;
  private readonly hold: PauseHold;
  private readonly listeners = new AbortController();
  private stopWatching: () => void = () => undefined;
  private stopBeat: (() => void) | null = null;
  private lastFrame = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private timerMinutes = 0;
  private saving = true;
  private failing = false;
  private disposed = false;
  private menuOpen = false;
  private menuPauses: boolean;
  private coop: CoopRole = null;
  private rebuildJob: Promise<void> | null = null;
  /** The state was replaced again during a rebuild: what is being built is already out of date. */
  private stale = false;
  /** The views are loading: the game holds still, as they aren't ready for its events. */
  private loading = false;

  static async create(opts: SessionOptions): Promise<GameSession> {
    const session = new GameSession(opts);
    try {
      const views = await session.makeViews();
      await views.warmUp();
      session.showViews(views);
      return session;
    } catch (e) {
      session.dispose();
      throw e;
    }
  }

  private constructor(opts: SessionOptions) {
    const { game } = opts;
    this.opts = opts;
    this.game = game;
    this.who = opts.who;
    this.saves = opts.saves;
    this.playerId = opts.playerId ?? 'local';
    this.menuPauses = opts.menuPauses ?? true;
    this.driver = opts.driver ?? LOCAL_DRIVER;
    this.hold = new PauseHold(game.sim, (type) => this.send(makeCommand(type, {}, this.playerId, game.sim.tick) as Command));
    this.loop = new FixedStepLoop({
      hz: 20,
      step: () => {
        if (this.driver.frame || this.loading) return;
        const t0 = performance.now();
        this.driver.step?.(game);
        this.views?.simTime(performance.now() - t0);
      },
      render: (loopAlpha, dtMs) => this.frame(loopAlpha, dtMs, true),
    });
  }

  start(): void {
    this.loop.start();
    this.watchBackground();
    this.stopWatching = this.opts.settings.watch((s) => this.setAutosaveMinutes(s.gameplay.autosaveMinutes));
    const { signal } = this.listeners;
    // Closing or leaving the tab: 'hidden' is the last event a page is sure to get.
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.visibilityState === 'hidden') void this.autosave();
      },
      { signal },
    );
    window.addEventListener('pagehide', () => void this.autosave(), { signal });
  }

  private frame(loopAlpha: number, dtMs: number, draw: boolean): void {
    this.lastFrame = performance.now();
    let alpha = loopAlpha;
    if (this.driver.frame && !this.loading) {
      const { tick } = this.game.sim;
      const t0 = performance.now();
      alpha = this.driver.frame(this.game);
      if (this.game.sim.tick !== tick) this.views?.simTime(performance.now() - t0);
    }
    // `driver.frame` can end up in `rebuild`, which takes the views away.
    this.views?.frame(alpha, dtMs, draw);
    if (draw && this.views) this.onFrame?.(this.views.view, this.views.controller, dtMs);
  }

  // ------------------------------------------------------------------ drivers

  /** Change what drives the game while it runs (opening it to other players, or closing it again). */
  setDriver(driver: StepDriver): void {
    if (driver === this.driver) return;
    this.driver.dispose?.();
    this.driver = driver;
    this.watchBackground();
  }

  private send(cmd: Command): void {
    if (this.driver.send) this.driver.send(cmd, this.game);
    else this.game.sim.enqueue(cmd);
  }

  private watchBackground(): void {
    this.stopBeat?.();
    this.stopBeat = null;
    if (!this.driver.background || this.disposed) return;
    this.stopBeat = startHeartbeat(BEAT_MS, () => {
      const since = performance.now() - this.lastFrame;
      if (since > NO_FRAMES_MS && !this.disposed) this.frame(1, since, false);
    });
  }

  // ------------------------------------------------------------------ views

  private makeViews(): Promise<GameViews> {
    const { container, settings, levels } = this.opts;
    return GameViews.create({
      container,
      game: this.game,
      settings,
      levels,
      playerId: this.playerId,
      dispatch: (cmd) => this.send(cmd),
      onMenu: () => this.onMenu?.(),
      onWipe: () => this.onWipe?.(),
      onScene: (id) => this.onScene?.(id),
    });
  }

  private showViews(views: GameViews): void {
    this.views = views;
    views.setCoop(this.coop);
    if (this.menuOpen) views.setMenuOpen(true);
    // Handy in the console while prototyping (read-only poking; real actions go through commands).
    Object.assign(window as unknown as Record<string, unknown>, { game: this.game, view: views.view, session: this, audio: views.audio });
  }

  /** The views are being rebuilt. */
  get rebuilding(): boolean {
    return this.rebuildJob !== null;
  }

  /**
   * Build the renderer, HUD and audio again around the same Game, for when its whole state was
   * replaced or `playerId` changed. The last picture stays up meanwhile, the game keeps running,
   * and the camera, an open menu and all settings carry over. Rejects if it can't be done.
   */
  rebuild(): Promise<void> {
    this.stale = true;
    this.rebuildJob ??= this.doRebuild().finally(() => (this.rebuildJob = null));
    return this.rebuildJob;
  }

  private async doRebuild(): Promise<void> {
    const old = this.views;
    if (!old || this.disposed) return;
    const { pose } = old;
    const still = old.still();
    if (still) {
      still.className = 'game-still';
      this.opts.container.append(still);
    }
    // The new controller won't know that a button is down.
    old.controller.releaseHeld();
    this.views = null;
    old.dispose();
    try {
      while (this.stale) {
        this.stale = false;
        this.loading = true;
        let views: GameViews;
        try {
          views = await this.makeViews();
        } finally {
          this.loading = false;
        }
        views.pose = pose;
        // If this fails the first frames compile the shaders instead.
        if (!this.disposed && !this.stale) await views.warmUp().catch((e: unknown) => console.warn('warm-up', e));
        if (this.disposed) return views.dispose();
        if (this.stale) views.dispose();
        else this.showViews(views);
      }
    } finally {
      still?.remove();
    }
  }

  /**
   * A guest's station becomes their own single-player game, under `who`'s fresh id. Their
   * controls and beam were player "p2"'s until now, so the views are rebuilt as well.
   */
  async becomeOwn(saves: SaveStore | null): Promise<void> {
    this.playerId = 'local';
    this.saves = saves;
    dropOthers(this.game);
    this.setCoop(null);
    this.setMenuPauses(true);
    await this.rebuild();
    this.setDriver(LOCAL_DRIVER);
    await this.autosave();
  }

  /** Playing with others (or not): what the debug panel may do. */
  setCoop(role: CoopRole): void {
    this.coop = role;
    this.views?.setCoop(role);
  }

  // ------------------------------------------------------------------ menu

  /** Hand the input to a menu (the world pauses unless others are playing), or take it back. */
  setMenuOpen(open: boolean): void {
    if (open === this.menuOpen) return;
    this.menuOpen = open;
    this.views?.setMenuOpen(open);
    if (!this.menuPauses) return;
    if (open) this.hold.hold();
    else this.hold.release();
  }

  /** Whether an open menu pauses the world; also applies to one that is open now. */
  setMenuPauses(on: boolean): void {
    if (on === this.menuPauses) return;
    this.menuPauses = on;
    if (!this.menuOpen) return;
    if (on) this.hold.hold();
    else this.hold.release();
  }

  // ------------------------------------------------------------------ saving

  /** The game as it should be saved now (never paused by our own menu). */
  snapshot(): SaveSnapshot {
    return this.hold.unhold(snapshotSim(this.game.sim));
  }

  /** Slot this session autosaves to. */
  get slot(): string {
    return autosaveSlot(this.who.gameId);
  }

  /** True once written. Starts the write synchronously, so it also works while the page closes. */
  async autosave(): Promise<boolean> {
    const { saves } = this;
    if (!saves || !this.saving || this.disposed) return false;
    let problem: string | null = null;
    try {
      await saves.autosave(this.who, this.snapshot());
    } catch (e) {
      console.warn('autosave failed', e);
      problem = 'Autosave failed';
    }
    if ((problem !== null) !== this.failing) {
      this.failing = problem !== null;
      this.onSaveProblem?.(problem);
    }
    return problem === null;
  }

  /** No more autosaves (the slot was wiped, or the final save is done). */
  stopSaving(): void {
    this.saving = false;
  }

  private setAutosaveMinutes(minutes: number): void {
    if (minutes === this.timerMinutes) return;
    this.timerMinutes = minutes;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = setInterval(() => void this.autosave(), minutes * 60_000);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.loop.stop();
    this.listeners.abort();
    this.stopWatching();
    this.stopBeat?.();
    if (this.timer !== null) clearInterval(this.timer);
    this.driver.dispose?.();
    this.views?.dispose();
    this.views = null;
    this.game.dispose();
  }
}
