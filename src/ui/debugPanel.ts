/**
 * Debug panel (backquote): salvage tuning, stats and the live logistics job list. Off by default. Debug edits poke sim state
 * directly (not via commands), so they are local-only and not co-op safe by design. The
 * exception is per-building cheats ("fill storage" on the selected building), which go out as
 * debug commands.
 */
import GUI, { type Controller } from 'lil-gui';
import type { Game } from '../game/game';
import type { CommandPayloads, CommandType } from '../net/commands';
import type { Pick } from './menus/inspect';
import { bump, getBox } from '../sim/inventory/inventory';
import type { CameraRig } from '../render/cameraRig';

export interface DebugStats {
  fps: number;
  simMs: number;
  debris: number;
  bodies: number;
  drawCalls: number;
  tick: number;
  drones: number;
  jobs: number;
  sites: number;
}

export class DebugPanel {
  readonly stats: DebugStats = { fps: 0, simMs: 0, debris: 0, bodies: 0, drawCalls: 0, tick: 0, drones: 0, jobs: 0, sites: 0 };
  private readonly gui: GUI;
  private readonly game: Game;
  private readonly jobsEl: HTMLPreElement;
  private visible = false;
  private t = 0;
  /** The selected building (set by the app); per-building cheats act on it. */
  selected: (() => Pick | null) | null = null;
  /** Command sender (set by the app). */
  send: (<K extends CommandType>(type: K, data: CommandPayloads[K]) => void) | null = null;
  private readonly fillCtl: Controller;

  constructor(game: Game, rig: CameraRig, onWipe: () => void) {
    this.game = game;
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
            // Debug only: ignores the Core caps.
            const out = getBox(game.sim.world, game.coreEid, 'output');
            if (!out) return;
            for (const [item, qty] of [
              ['scrap_plate', 20],
              ['gear', 8],
              ['wire', 8],
              ['circuit', 4],
            ] as const) {
              bump(out.items, item, qty);
              game.sim.discoverItem(item);
            }
          },
        },
        'give',
      )
      .name('give 20 scrap, 8 gear, 8 wire, 4 circuit');
    act
      .add(
        {
          research: () => {
            for (const r of game.sim.registry.research.all()) game.sim.completeResearch(r.id);
          },
        },
        'research',
      )
      .name('unlock all research');
    act.add({ wipe: onWipe }, 'wipe').name('wipe save + restart (F9)');
    this.fillCtl = act
      .add(
        {
          fill: () => {
            const p = this.selectedBuilding();
            if (p) this.send?.('debug.fillStorage', { entity: p.eid });
          },
        },
        'fill',
      )
      .name('fill storage (selected building)');
    this.fillCtl.hide();
    const jf = this.gui.addFolder('Logistics jobs');
    this.jobsEl = document.createElement('pre');
    this.jobsEl.className = 'debug-jobs';
    jf.$children.append(this.jobsEl);
    this.gui.hide();
  }

  /** Refresh live stats and the job list (a few times a second while visible). */
  update(dt: number): void {
    const g = this.game;
    this.stats.drones = g.drones.droneCount;
    this.stats.jobs = g.logistics.size;
    this.stats.sites = g.construction.sites().length;
    if (!this.visible) return;
    this.fillCtl.show(this.selectedBuilding() !== null);
    this.t -= dt;
    if (this.t > 0) return;
    this.t = 0.3;
    const name = (eid: number) => (eid < 0 ? 'carried' : eid === g.coreEid ? 'core' : `#${eid}`);
    const lines = g.logistics
      .list()
      .map((j) => `${j.id} ${j.kind.padEnd(7)} ${j.qty}×${j.item} ${name(j.from)}→${name(j.to)} p${j.priority} d#${j.drone} ${j.stage}`);
    this.jobsEl.textContent = lines.length ? lines.join('\n') : '(no jobs)';
  }

  private selectedBuilding(): Pick | null {
    const p = this.selected?.() ?? null;
    return p && (p.kind === 'building' || p.kind === 'core') ? p : null;
  }

  /** A new folder in the panel (other debug tools add themselves, e.g. the perf HUD). */
  addFolder(title: string): GUI {
    return this.gui.addFolder(title);
  }

  toggle(): void {
    this.visible = !this.visible;
    if (this.visible) this.gui.show();
    else this.gui.hide();
  }
}
