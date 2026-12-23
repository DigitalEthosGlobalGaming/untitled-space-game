/**
 * Everything on screen and in the speakers for one Game: renderer, input, HUD, audio and the
 * player's controller. Owns no game state, so it can be thrown away and built again around the
 * same running Game (GameSession.rebuild).
 */
import { GameAudio } from '../audio/gameAudio';
import type { AudioLevels } from '../audio/levels';
import type { Game } from '../game/game';
import type { Command } from '../net/commands';
import type { CameraPose } from '../render/cameraRig';
import { GameRenderer } from '../render/gameRenderer';
import type { GameSettings, SettingsStore } from '../settings/settings';
import { PlacementMode } from '../ui/build/placementMode';
import { CoreHolo } from '../ui/coreHolo';
import { DebugPanel } from '../ui/debugPanel';
import { ActionState, InputManager, UiActionSource } from '../ui/input/actions';
import { GamepadSource } from '../ui/input/gamepad';
import { HudDeadZones } from '../ui/input/hudDeadZones';
import { setKeyHints } from '../ui/input/keyHints';
import { KeyboardMouseSource } from '../ui/input/keyboardMouse';
import { AudioPanel } from '../ui/menus/audioPanel';
import { BuildPalette } from '../ui/menus/buildPalette';
import { setItemTitles } from '../ui/menus/dom';
import { itemTooltip } from '../ui/menus/machineModel';
import { HoverPanel, SelectionMenu } from '../ui/menus/menus';
import { ResourceBar } from '../ui/menus/resourceBar';
import { Toolbar } from '../ui/menus/toolbar';
import { PerfHud } from '../ui/perfHud';
import { PlayerController } from '../ui/playerController';
import { ResearchScreen } from '../ui/research/researchScreen';
import { StatsUi } from '../ui/stats/statsUi';
import { StoryHud } from '../ui/story/storyHud';

/** Edge-scroll margin in px when it is on. */
const EDGE_MARGIN = 14;

export type CoopRole = 'host' | 'client' | null;

export interface ViewOptions {
  container: HTMLElement;
  game: Game;
  settings: SettingsStore;
  levels: AudioLevels;
  playerId: string;
  dispatch(cmd: Command): void;
  onMenu(): void;
  onWipe(): void;
  onScene(id: string): void;
}

export class GameViews {
  readonly view: GameRenderer;
  readonly controller: PlayerController;
  readonly audio: GameAudio;
  private readonly input = new InputManager();
  private readonly kbm: KeyboardMouseSource;
  private readonly uiLayer: HTMLElement;
  private readonly debug: DebugPanel;
  private readonly perf: PerfHud;
  private readonly perFrame: (dt: number, paused: boolean) => void;
  private readonly game: Game;
  private readonly cleanup: (() => void)[] = [];
  private menuOpen = false;
  /**
   * A menu has the input: the game sees `idle` instead. Lasts one polled frame longer than the
   * menu, so the button that closed it isn't a fresh press to the game.
   */
  private blocked = false;
  private readonly idle = new ActionState();
  private fpsAcc = 0;
  private fpsFrames = 0;

  /** Loads the models. Call `warmUp` before the first frame. Don't step the game until this resolves. */
  static async create(opts: ViewOptions): Promise<GameViews> {
    const view = new GameRenderer(opts.container, opts.game);
    try {
      // Before the first frame, so its shaders are the right ones.
      applyGraphics(view, opts.settings.current);
      await view.load();
      return new GameViews(opts, view);
    } catch (e) {
      view.dispose();
      throw e;
    }
  }

  private constructor(opts: ViewOptions, view: GameRenderer) {
    const { game, container, settings, levels, playerId } = opts;
    this.game = game;
    this.view = view;
    view.playerId = playerId;

    // Every item icon in the UI tells what the item is and what it smelts into.
    setItemTitles((item) => itemTooltip(game, item));
    const { input } = this;
    const kbm = (this.kbm = new KeyboardMouseSource(view.ctx.canvas));
    input.add(kbm);
    input.add(new GamepadSource());
    const uiActions = new UiActionSource();
    input.add(uiActions);

    const placement = new PlacementMode(view.ctx.scene, game, view.buildings, view.rangeRing, view.previewBoxes, view.ctx.labelScene);
    const uiLayer = (this.uiLayer = document.createElement('div'));
    uiLayer.className = 'ui-layer';
    container.append(uiLayer);
    const palette = new BuildPalette(uiLayer, game);
    const hover = new HoverPanel(uiLayer, game);
    let controller: PlayerController | null = null;
    const menu = new SelectionMenu(uiLayer, game, (type, data) => controller?.send(type, data));
    const toolbar = new Toolbar(uiLayer, (a) => uiActions.tap(a));
    palette.anchor = () => toolbar.buttonRect('construct');
    const resources = new ResourceBar(uiLayer, game);
    const stats = new StatsUi(uiLayer, game);
    const audioPanel = new AudioPanel(uiLayer, levels);
    const hudZones = new HudDeadZones(() => [...toolbar.hudElements(), resources.root, ...stats.hudElements(), ...audioPanel.hudElements()]);
    kbm.edgeDeadZone = (x, y) => hudZones.contains(x, y);
    const research = new ResearchScreen(uiLayer, game, (type, data) => controller?.send(type, data));
    research.onClose = () => uiActions.tap('research');
    const coreHolo = new CoreHolo(game, view.flyers, view.ctx.labelAnchor(view.station.core));
    const storyHud = new StoryHud(game, view, uiLayer, research);
    const debug = (this.debug = new DebugPanel(game, view.rig, opts.onWipe, opts.onScene));
    const knobs = {
      get pixelRatio(): number {
        return settings.current.graphics.pixelRatioCap;
      },
      set pixelRatio(pixelRatioCap: number) {
        settings.set('graphics', { pixelRatioCap });
      },
      get shadows(): boolean {
        return settings.current.graphics.shadows;
      },
      set shadows(shadows: boolean) {
        settings.set('graphics', { shadows });
      },
    };
    this.perf = new PerfHud(debug.addFolder('Perf'), view, game, knobs);
    const audio = (this.audio = new GameAudio(game, view.rig.camera, uiLayer, levels, playerId));
    audio.addDebugFolder(debug.addFolder('Audio'));
    const ctl = new PlayerController(game, view, { placement, palette, hover, menu, toolbar, research, resources, stats }, playerId);
    controller = this.controller = ctl;
    ctl.dispatch = opts.dispatch;
    ctl.onToggleDebug = () => debug.toggle();
    ctl.onWipeSave = opts.onWipe;
    ctl.onMenu = () => {
      // The levels popup is one more thing Esc closes first.
      if (audioPanel.isOpen) audioPanel.setOpen(false);
      else opts.onMenu();
    };
    debug.selected = () => menu.selected;
    debug.send = ctl.send;
    this.perFrame = (dt, paused) => {
      coreHolo.update(paused);
      storyHud.update(dt);
      toolbar.setPulse('research', research.hasHints && !research.isOpen);
    };

    this.cleanup.push(
      settings.watch((s) => this.apply(s)),
      () => ctl.dispose(),
      () => input.dispose(),
      () => hudZones.dispose(),
      () => audioPanel.dispose(),
      () => research.dispose(),
      () => storyHud.dispose(),
      () => audio.dispose(),
      () => debug.dispose(),
      () => setItemTitles(null),
      () => uiLayer.remove(),
    );
  }

  /** Compile shaders (scene + shadow + post passes) before the first frame instead of during it. */
  warmUp(): Promise<void> {
    return this.view.warmUp();
  }

  /** One frame. `draw` false: a hidden tab, where only the feedback has to keep up with the game. */
  frame(alpha: number, dtMs: number, draw = true): void {
    const { game, view, debug, perf, input } = this;
    const dt = Math.min(draw ? 0.1 : 1, dtMs / 1000);
    const polled = input.poll(dt);
    const state = this.blocked ? this.idle : polled;
    this.controller.update(state, dt);
    this.audio.update(state, dt);
    input.endFrame();
    this.blocked = this.menuOpen;
    const paused = game.sim.paused;
    // While paused, physics prev/current don't advance: the renderer holds its last alpha.
    if (draw) view.update(alpha, dt, paused);
    else view.updateHidden(alpha, dt, paused);
    this.perFrame(dt, paused);

    this.fpsAcc += dtMs;
    this.fpsFrames++;
    if (this.fpsAcc >= 500) {
      debug.stats.fps = Math.round((this.fpsFrames * 1000) / this.fpsAcc);
      this.fpsAcc = 0;
      this.fpsFrames = 0;
    }
    debug.stats.debris = game.salvage.field.count;
    debug.stats.bodies = game.physics.bodyCount;
    debug.stats.drawCalls = view.ctx.frameInfo.calls;
    perf.frame(dtMs);
    debug.stats.tick = game.sim.tick;
    debug.update(dt);
  }

  /** Report how long the sim steps of a frame took. */
  simTime(ms: number): void {
    this.debug.stats.simMs = this.debug.stats.simMs * 0.9 + ms * 0.1;
    this.perf.simStep(ms);
  }

  setMenuOpen(open: boolean): void {
    this.menuOpen = open;
    if (open) this.blocked = true;
    this.uiLayer.inert = open;
    if (open) this.controller.releaseHeld();
  }

  setCoop(role: CoopRole): void {
    this.debug.setCoop(role);
  }

  get pose(): CameraPose {
    return this.view.rig.pose;
  }
  set pose(p: CameraPose) {
    this.view.rig.pose = p;
  }

  /** The current picture as a plain canvas, which outlives this view. */
  still(): HTMLCanvasElement | null {
    const { ctx } = this.view;
    const out = document.createElement('canvas');
    out.width = ctx.canvas.width;
    out.height = ctx.canvas.height;
    try {
      // Draws the scene as last synced; WebGL's own canvas is only readable right after.
      ctx.render(0);
      out.getContext('2d')?.drawImage(ctx.canvas, 0, 0);
      return out;
    } catch {
      return null;
    }
  }

  dispose(): void {
    for (const fn of this.cleanup.splice(0)) fn();
    this.view.dispose();
  }

  /** Put the settings into effect (now, and on every change). */
  private apply(s: GameSettings): void {
    applyGraphics(this.view, s);
    this.kbm.setBindings(s.controls.keys);
    this.kbm.edgeMargin = s.controls.edgeScroll ? EDGE_MARGIN : 0;
    this.controller.panScale = s.controls.panSpeed;
    setKeyHints(s.controls.keys);
  }
}

function applyGraphics(view: GameRenderer, { graphics }: GameSettings): void {
  view.ctx.pixelRatioCap = graphics.pixelRatioCap;
  view.ctx.bloomOn = graphics.bloom;
  view.shadows = graphics.shadows;
  view.reduceFlash = graphics.reduceFlash;
}
