/**
 * Browser bootstrap: builds (or loads) the Game, the renderer, input and UI, and runs the
 * fixed-step loop (sim at 20 Hz, render every frame interpolating with alpha). Main thread only.
 */
import { FixedStepLoop } from '../core/loop';
import { GameRenderer } from '../render/gameRenderer';
import { DebugPanel } from '../ui/debugPanel';
import { GamepadSource } from '../ui/input/gamepad';
import { InputManager } from '../ui/input/actions';
import { KeyboardMouseSource } from '../ui/input/keyboardMouse';
import { InventoryWidget } from '../ui/inventoryWidget';
import { PlacementMode } from '../ui/placementMode';
import { PlayerController } from '../ui/playerController';
import { SaveManager } from './saveManager';

export async function startApp(container: HTMLElement): Promise<void> {
  const saves = new SaveManager();
  await saves.open();
  const seed = `jev-${Date.now()}`;
  const { game } = await saves.loadOrNew({ seed, now: () => performance.now() });

  const view = new GameRenderer(container, game);
  await view.load();

  const input = new InputManager();
  input.add(new KeyboardMouseSource(view.ctx.canvas));
  input.add(new GamepadSource());

  const placement = new PlacementMode(view.ctx.scene, game, view.rangeRing);
  placement.exit();
  const inventory = new InventoryWidget(game, view.flyers, view.station);
  const wipe = () => void saves.wipe().then(() => location.reload());
  const debug = new DebugPanel(game, view.rig, wipe);
  const controller = new PlayerController(game, view, placement);
  controller.onToggleDebug = () => debug.toggle();
  controller.onWipeSave = wipe;

  let fpsAcc = 0;
  let fpsFrames = 0;
  const loop = new FixedStepLoop({
    hz: 20,
    step: () => {
      const t0 = performance.now();
      game.sim.step();
      debug.stats.simMs = debug.stats.simMs * 0.9 + (performance.now() - t0) * 0.1;
    },
    render: (alpha, frameDtMs) => {
      const dt = Math.min(0.1, frameDtMs / 1000);
      const state = input.poll(dt);
      controller.update(state, dt);
      input.endFrame();
      const paused = game.sim.paused;
      // While paused, physics prev/current don't advance: show the current pose, no interpolation.
      view.update(paused ? 1 : alpha, dt, paused);
      inventory.update(paused);

      fpsAcc += frameDtMs;
      fpsFrames++;
      if (fpsAcc >= 500) {
        debug.stats.fps = Math.round((fpsFrames * 1000) / fpsAcc);
        fpsAcc = 0;
        fpsFrames = 0;
      }
      debug.stats.debris = game.salvage.field.count;
      debug.stats.bodies = game.physics.bodyCount;
      debug.stats.drawCalls = view.ctx.renderer.info.render.calls;
      debug.stats.tick = game.sim.tick;
    },
  });
  loop.start();
  saves.start(game);
  // Handy in the console while prototyping (read-only poking; real actions go through commands).
  Object.assign(window as unknown as Record<string, unknown>, { game, view, saves });
}
