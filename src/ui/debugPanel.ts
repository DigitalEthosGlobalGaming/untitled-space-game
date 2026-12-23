/**
 * Debug panel (backquote): salvage tuning, stats and the live logistics job list. Off by default. Debug edits poke sim state
 * directly (not via commands), which would put co-op players' games out of step, so they are
 * disabled in co-op (`setCoop`). The exceptions are per-building cheats ("fill storage" on the selected building), "research for
 * free", "build for free", the station level and the event triggers, which go out as debug commands (host only in co-op).
 */
import GUI, { type Controller } from 'lil-gui';
import type { Game } from '../game/game';
import type { CommandPayloads, CommandType } from '../net/commands';
import type { Pick } from './menus/inspect';
import { bump, getBox } from '../sim/inventory/inventory';
import { MAX_DEBUG_LEVEL } from '../game/progress';
import { SCENES } from '../game/scenes';
import { timelineText } from '../game/timeline';
import type { CameraRig } from '../render/cameraRig';

/** Display refresh period of the open panel (~4 Hz). */
const DISPLAY_REFRESH_MS = 250;
/** Which sections are collapsed (T141): a UI preference, kept across reloads and scenes. */
const FOLDERS_KEY = 'jev.debug.folders';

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
  /** Unlock timeline (T118): when each new thing first happened in this run. */
  private readonly timelineEl: HTMLPreElement;
  private visible = false;
  private restored = false;
  private t = 0;
  /** The single display-refresh timer (runs only while the panel is open). */
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  /** Last value shown per controller (refresh only redraws what changed). */
  private readonly shown = new Map<Controller, unknown>();
  /** The selected building (set by the app); per-building cheats act on it. */
  selected: (() => Pick | null) | null = null;
  /** Command sender (set by the app). */
  send: (<K extends CommandType>(type: K, data: CommandPayloads[K]) => void) | null = null;
  private readonly fillCtl: Controller;
  /** Controls that write sim state directly, and those that send a debug command. */
  private readonly direct: Controller[] = [];
  private readonly commands: Controller[] = [];

  constructor(game: Game, rig: CameraRig, onWipe: () => void, onScene: (id: string) => void) {
    this.game = game;
    this.gui = new GUI({ title: 'debug  (` to hide)' });
    const s = this.gui.addFolder('Stats');
    for (const k of Object.keys(this.stats) as (keyof DebugStats)[]) s.add(this.stats, k).disable();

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

    this.direct.push(...sv.controllers);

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
    this.direct.push(...act.controllers);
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
    this.direct.push(...act.controllers.slice(-2));
    // Free research goes out as a debug command (sim flag, so co-op peers agree). The checkbox
    // reads the sim flag back (a load resets it to off).
    const send = (on: boolean) => this.send?.('debug.freeResearch', { on });
    act
      .add(
        {
          get free(): boolean {
            return game.research.free;
          },
          set free(on: boolean) {
            send(on);
          },
        },
        'free',
      )
      .name('research for free');
    this.commands.push(act.controllers.at(-1)!);
    const cheats = {
      build: (on: boolean) => this.send?.('debug.freeBuild', { on }),
      level: (level: number) => this.send?.('debug.setLevel', { level }),
      get free(): boolean {
        return game.construction.free;
      },
      set free(on: boolean) {
        this.build(on);
      },
      get stationLevel(): number {
        return game.progress.level;
      },
      set stationLevel(level: number) {
        this.level(level);
      },
    };
    this.commands.push(
      act.add(cheats, 'free').name('build for free'),
      act.add(cheats, 'stationLevel', 1, MAX_DEBUG_LEVEL, 1).name('station level'),
    );
    this.direct.push(act.add({ wipe: onWipe }, 'wipe').name('wipe save + restart (F9)'));
    // Story events (T97-T99) go out as debug commands, with their normal warning lead.
    const ev = this.gui.addFolder('Trigger event');
    const trigger = (id: string) => () => this.send?.('debug.triggerEvent', { id, warn: true });
    ev.add({ storm: trigger('debris_storm') }, 'storm').name('debris storm');
    ev.add({ derelict: trigger('derelict_signal') }, 'derelict').name('derelict signal');
    ev.add({ surge: trigger('power_surge') }, 'surge').name('power surge');
    ev.add({ fire: () => this.send?.('debug.startFire', {}) }, 'fire').name('generator fire');
    ev.add({ glint: () => this.send?.('debug.spawnGlint', {}) }, 'glint').name('glinting debris');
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
    this.commands.push(this.fillCtl, ...ev.controllers);
    // Ready-built stations to try one thing in. The running game is saved first; a scene never is.
    const sc = this.gui.addFolder('Scenes');
    for (const d of SCENES) sc.add({ open: () => onScene(d.id) }, 'open').name(d.name);
    this.direct.push(...sc.controllers);
    sc.close();
    const jf = this.gui.addFolder('Logistics jobs');
    this.jobsEl = document.createElement('pre');
    this.jobsEl.className = 'debug-jobs';
    jf.$children.append(this.jobsEl);
    const tf = this.gui.addFolder('Unlock timeline');
    this.timelineEl = document.createElement('pre');
    this.timelineEl.className = 'debug-jobs';
    tf.$children.append(this.timelineEl);
    tf.close();
    this.gui.onOpenClose(() => this.saveFolders());
    this.gui.hide();
  }

  private folders(): [string, GUI][] {
    return [['', this.gui], ...this.gui.foldersRecursive().map((f): [string, GUI] => [f._title, f])];
  }

  /** Only what the player does counts, not folders set up closed. */
  private saveFolders(): void {
    if (!this.visible || !this.restored) return;
    try {
      localStorage.setItem(FOLDERS_KEY, JSON.stringify(Object.fromEntries(this.folders().map(([k, f]) => [k, f._closed]))));
    } catch {
      // No storage: sections just start as built.
    }
  }

  /** On first showing: by then every tool has added its folder. */
  private restoreFolders(): void {
    if (this.restored) return;
    try {
      const saved = JSON.parse(localStorage.getItem(FOLDERS_KEY) ?? '{}') as Record<string, unknown>;
      for (const [k, f] of this.folders()) if (typeof saved[k] === 'boolean') f.open(!saved[k]);
    } catch {
      // Unreadable: keep the defaults.
    }
    this.restored = true;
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
    this.timelineEl.textContent = timelineText(g.progress.timeline.entries());
  }

  /** Co-op: direct edits off for everyone, debug commands only for the host. */
  setCoop(role: 'host' | 'client' | null): void {
    for (const c of this.direct) c.enable(role === null);
    for (const c of this.commands) c.enable(role !== 'client');
  }

  private selectedBuilding(): Pick | null {
    const p = this.selected?.() ?? null;
    return p && (p.kind === 'building' || p.kind === 'core') ? p : null;
  }

  /** A new folder in the panel (other debug tools add themselves, e.g. the perf HUD). */
  addFolder(title: string): GUI {
    return this.gui.addFolder(title);
  }

  dispose(): void {
    if (this.refreshTimer !== null) clearInterval(this.refreshTimer);
    this.gui.destroy();
  }

  toggle(): void {
    this.visible = !this.visible;
    if (this.visible) {
      this.gui.show();
      this.restoreFolders();
      this.refresh();
      this.refreshTimer ??= setInterval(() => this.refresh(), DISPLAY_REFRESH_MS);
    } else {
      this.gui.hide();
      if (this.refreshTimer !== null) clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
  }

  /**
   * Redraw every controller (all folders, incl. Perf and Audio) whose value changed since it was
   * last shown. Replaces lil-gui's `.listen()`, which runs one requestAnimationFrame loop per
   * controller even while the panel is hidden. Skips the control being typed into.
   */
  private refresh(): void {
    const active = document.activeElement;
    for (const c of this.gui.controllersRecursive()) {
      const v = c.getValue();
      if (this.shown.has(c) && this.shown.get(c) === v) continue;
      if (active && c.domElement.contains(active)) continue;
      this.shown.set(c, v);
      c.updateDisplay();
    }
  }
}
