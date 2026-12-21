/**
 * Browser bootstrap: builds (or loads) the Game, the renderer, input and UI, and runs the
 * fixed-step loop (sim at 20 Hz, render every frame interpolating with alpha). Main thread only.
 */
import { GameAudio } from '../audio/gameAudio';
import { FixedStepLoop } from '../core/loop';
import { GameRenderer } from '../render/gameRenderer';
import { DebugPanel } from '../ui/debugPanel';
import { GamepadSource } from '../ui/input/gamepad';
import { InputManager, UiActionSource } from '../ui/input/actions';
import { HudDeadZones } from '../ui/input/hudDeadZones';
import { KeyboardMouseSource } from '../ui/input/keyboardMouse';
import { CoreHolo } from '../ui/coreHolo';
import { PlacementMode } from '../ui/build/placementMode';
import { BuildPalette } from '../ui/menus/buildPalette';
import { HoverPanel, SelectionMenu } from '../ui/menus/menus';
import { ResourceBar } from '../ui/menus/resourceBar';
import { Toolbar } from '../ui/menus/toolbar';
import { ResearchScreen } from '../ui/research/researchScreen';
import { PlayerController } from '../ui/playerController';
import { PerfHud } from '../ui/perfHud';
import { SaveManager, STRESS_SLOT, stressSavedFromUrl, stressSizeFromUrl } from './saveManager';

export async function startApp(container: HTMLElement): Promise<void> {
  const saves = new SaveManager();
  await saves.open();
  const seed = `jev-${Date.now()}`;
  const gameOpts = { seed, now: () => performance.now() };
  const stressSize = stressSizeFromUrl(location.search);
  const { game } =
    stressSize !== null
      ? await saves.newStress(stressSize, gameOpts)
      : await saves.loadOrNew(gameOpts, stressSavedFromUrl(location.search) ? STRESS_SLOT : undefined);

  const view = new GameRenderer(container, game);
  await view.load();

  const input = new InputManager();
  const kbm = new KeyboardMouseSource(view.ctx.canvas);
  input.add(kbm);
  input.add(new GamepadSource());
  const uiActions = new UiActionSource();
  input.add(uiActions);

  const placement = new PlacementMode(view.ctx.scene, game, view.buildings, view.rangeRing, view.previewBoxes);
  const uiLayer = document.createElement('div');
  uiLayer.className = 'ui-layer';
  container.append(uiLayer);
  const palette = new BuildPalette(uiLayer, game);
  const hover = new HoverPanel(uiLayer, game);
  let controller: PlayerController | null = null;
  const menu = new SelectionMenu(uiLayer, game, (type, data) => controller?.send(type, data));
  const toolbar = new Toolbar(uiLayer, (a) => uiActions.tap(a));
  palette.anchor = () => toolbar.buttonRect('construct');
  const resources = new ResourceBar(uiLayer, game);
  const hudZones = new HudDeadZones(() => [...toolbar.hudElements(), resources.root]);
  kbm.edgeDeadZone = (x, y) => hudZones.contains(x, y);
  const research = new ResearchScreen(uiLayer, game, (type, data) => controller?.send(type, data));
  research.onClose = () => uiActions.tap('research');
  const coreHolo = new CoreHolo(game, view.flyers, view.station);
  const wipe = () => void saves.wipe().then(() => location.reload());
  const debug = new DebugPanel(game, view.rig, wipe);
  const perf = new PerfHud(debug.addFolder('Perf'), view, game);
  const audio = new GameAudio(game, view.rig.camera, uiLayer);
  audio.addDebugFolder(debug.addFolder('Audio'));
  controller = new PlayerController(game, view, { placement, palette, hover, menu, toolbar, research, resources });
  controller.onToggleDebug = () => debug.toggle();
  debug.selected = () => menu.selected;
  debug.send = controller.send;
  controller.onWipeSave = wipe;

  let fpsAcc = 0;
  let fpsFrames = 0;
  const ctl = controller;
  const loop = new FixedStepLoop({
    hz: 20,
    step: () => {
      const t0 = performance.now();
      game.sim.step();
      const ms = performance.now() - t0;
      debug.stats.simMs = debug.stats.simMs * 0.9 + ms * 0.1;
      perf.simStep(ms);
    },
    render: (alpha, frameDtMs) => {
      const dt = Math.min(0.1, frameDtMs / 1000);
      const state = input.poll(dt);
      ctl.update(state, dt);
      audio.update(state, dt);
      input.endFrame();
      const paused = game.sim.paused;
      // While paused, physics prev/current don't advance: the renderer holds its last alpha.
      view.update(alpha, dt, paused);
      coreHolo.update(paused);

      fpsAcc += frameDtMs;
      fpsFrames++;
      if (fpsAcc >= 500) {
        debug.stats.fps = Math.round((fpsFrames * 1000) / fpsAcc);
        fpsAcc = 0;
        fpsFrames = 0;
      }
      debug.stats.debris = game.salvage.field.count;
      debug.stats.bodies = game.physics.bodyCount;
      debug.stats.drawCalls = view.ctx.frameInfo.calls;
      perf.frame(frameDtMs);
      debug.stats.tick = game.sim.tick;
      debug.update(dt);
    },
  });
  loop.start();
  saves.start(game);
  // Handy in the console while prototyping (read-only poking; real actions go through commands).
  Object.assign(window as unknown as Record<string, unknown>, { game, view, saves, audio });
}
