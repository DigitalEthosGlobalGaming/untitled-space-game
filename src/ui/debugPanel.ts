/**
 * Debug panel (backquote): salvage tuning + stats. Off by default. Debug edits poke sim state
 * directly (not via commands), so they are local-only and not co-op safe by design.
 */
import GUI from 'lil-gui';
import type { Game } from '../game/game';
import { inventoryAdd } from '../sim/inventory/inventory';
import type { CameraRig } from '../render/cameraRig';

export interface DebugStats {
  fps: number;
  simMs: number;
  debris: number;
  bodies: number;
  drawCalls: number;
  tick: number;
}

export class DebugPanel {
  readonly stats: DebugStats = { fps: 0, simMs: 0, debris: 0, bodies: 0, drawCalls: 0, tick: 0 };
  private readonly gui: GUI;
  private visible = false;

  constructor(game: Game, rig: CameraRig, onWipe: () => void) {
    this.gui = new GUI({ title: 'debug  (` to hide)' });
    const s = this.gui.addFolder('Stats');
    for (const k of Object.keys(this.stats) as (keyof DebugStats)[]) s.add(this.stats, k).listen().disable();

    const t = game.salvage.tuning;
    const tractor = game.salvage.tractor;
    const sv = this.gui.addFolder('Salvage');
    sv.add(tractor, 'forceMultiplier', 0.1, 4, 0.05).name('beam force ×');
    sv.add(tractor, 'speedMultiplier', 0.1, 4, 0.05).name('pull speed ×');
    sv.add(game.config, 'gentlePullFactor', 0.1, 1, 0.05).name('gentle pull ×');
    sv.add(t, 'beamApproachGain', 0.2, 6, 0.1).name('approach gain');
    sv.add(t, 'beamHoldAccel', 0.2, 5, 0.1).name('hold accel');
    sv.add(t, 'hopperCaptureSpeed', 0.2, 4, 0.1).name('capture speed');
    sv.add(t, 'cleanCatchSpeed', 0.5, 6, 0.1).name('clean catch speed');
    sv.add(t, 'cleanCatchBonus', 1, 3, 0.1).name('clean bonus ×');
    sv.add(game.salvage.field.config, 'spawnRate', 0, 5, 0.05).name('spawn rate /s');
    sv.add(game.salvage.field.config, 'maxDebris', 0, 300, 1).name('max debris');
    sv.add(game.config, 'hullDamagePerImpulse', 0, 10, 0.1).name('hull dmg / impulse');

    const cam = this.gui.addFolder('Feel');
    cam.add(rig, 'shakeStrength', 0, 2, 0.05).name('shake strength');

    const act = this.gui.addFolder('Actions');
    act
      .add(
        {
          wreck: () => game.salvage.spawnWreck('derelict_wreck', 0.35),
        },
        'wreck',
      )
      .name('spawn wreck now');
    act
      .add(
        {
          give: () => {
            inventoryAdd(game.sim.world, game.coreEid, 'scrap_plate', 20);
            inventoryAdd(game.sim.world, game.coreEid, 'gear', 8);
            game.sim.discoverItem('scrap_plate');
            game.sim.discoverItem('gear');
          },
        },
        'give',
      )
      .name('give 20 scrap + 8 gear');
    act.add({ wipe: onWipe }, 'wipe').name('wipe save + restart (F9)');
    this.gui.hide();
  }

  toggle(): void {
    this.visible = !this.visible;
    if (this.visible) this.gui.show();
    else this.gui.hide();
  }
}
