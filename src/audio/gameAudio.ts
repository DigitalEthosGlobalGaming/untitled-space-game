/**
 * Game audio (howler.js). Reads sim events and public read-only state, never sends commands.
 *
 * - Buses: master (Howler global volume/mute), sfx, ui, ambient, music. Sliders are 0..1 and map
 *   to gain squared; defaults come from BUS_DEFAULT_DB. Settings persist in localStorage.
 * - Nothing plays until the first pointer/key press (browser autoplay rules); the station hum
 *   starts then.
 * - World sounds (sfx bus) are panned/attenuated from the camera's view centre, voice-limited, and
 *   stopped while the game is paused; UI sounds keep working.
 * - N toggles mute.
 */
import { Howl, Howler } from 'howler';
import type GUI from 'lil-gui';
import type * as THREE from 'three';
import type { SimEventMap } from '../core/events';
import type { Game } from '../game/game';
import { Site } from '../sim/construction/construction';
import { Position } from '../sim/ecs/components';
import { store } from '../sim/ecs/world';
import type { ActionState, ButtonAction } from '../ui/input/actions';
import { CameraListener } from './cameraListener';
import { dbToGain, dbToSlider, sliderToGain, spatialize, VoiceLimiter } from './mix';
import { BUS_DEFAULT_DB, cueFor, EVENT_CUES, soundDef, SOUNDS, type BusId, type SoundCue, type SoundId } from './sounds';

const STORAGE_KEY = 'jev.audio.v1';
/**
 * Toolbar actions (button or hotkey): each gives the same switch click, and the panel it opens or
 * closes stays quiet, so Construct, Deconstruct, Research and Overlays all sound alike (T86).
 */
const TOOL_ACTIONS: ButtonAction[] = ['buildMenu', 'deconstruct', 'research', 'overlayPower', 'overlayAtmos', 'overlayRooms', 'overlayCollectors', 'overlayMenu'];
/** Panel open/close sounds are skipped this long after a toolbar action (ms). */
const TOOL_PANEL_QUIET_MS = 250;
/** Clickable UI elements that get hover/click sounds (lil-gui debug panel excluded). */
const BUTTON_SELECTOR = 'button, .holo-btn, [role="button"]';

export interface AudioSettings {
  master: number;
  sfx: number;
  ui: number;
  ambient: number;
  music: number;
  muted: boolean;
}

function defaultSettings(): AudioSettings {
  return {
    master: dbToSlider(BUS_DEFAULT_DB.master),
    sfx: dbToSlider(BUS_DEFAULT_DB.sfx),
    ui: dbToSlider(BUS_DEFAULT_DB.ui),
    ambient: dbToSlider(BUS_DEFAULT_DB.ambient),
    music: dbToSlider(BUS_DEFAULT_DB.music),
    muted: false,
  };
}

function loadSettings(): AudioSettings {
  const s = defaultSettings();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) Object.assign(s, JSON.parse(raw) as Partial<AudioSettings>);
  } catch {
    // ignore bad/unavailable storage
  }
  return s;
}

/** The hover/click-sound button under an event target, if any. */
function button(t: EventTarget | null): Element | null {
  const el = t instanceof Element ? t.closest(BUTTON_SELECTOR) : null;
  if (!el || el.closest('.lil-gui') || (el as HTMLButtonElement).disabled) return null;
  return el;
}

const rand = (spread: number): number => (Math.random() * 2 - 1) * spread;

interface Voice {
  howl: Howl;
  id: number;
}

export class GameAudio {
  readonly settings: AudioSettings = loadSettings();
  private readonly game: Game;
  private readonly listener: CameraListener;
  private readonly uiLayer: HTMLElement | null;
  private readonly limiter = new VoiceLimiter();
  private readonly howls = new Map<string, Howl>();
  private readonly lastVariant = new Map<SoundId, number>();
  /** Live world (sfx bus) one-shots, stopped on pause. */
  private readonly worldVoices = new Set<Voice>();
  private readonly offs: (() => void)[] = [];
  private unlocked = false;
  private paused = false;

  private ambient: Voice | null = null;
  private ambientGain = 0;
  private hum: Voice | null = null;
  private humGain = 0;
  private heldTarget: number | undefined;

  private lastTick = -1;
  private siteProgress = new Map<number, number>();
  private pendingOrders: number;
  private brownout = false;
  private brownoutT = 0;
  /** performance.now() of the last toolbar action (panel sounds stay quiet just after it). */
  private toolAt = -Infinity;
  private readonly panelVisible = new Map<Element, boolean>();
  private hoverEl: Element | null = null;

  constructor(game: Game, camera: THREE.PerspectiveCamera, uiLayer: HTMLElement | null = null) {
    this.game = game;
    this.listener = new CameraListener(camera);
    this.uiLayer = uiLayer;
    this.pendingOrders = game.drones.pendingOrders;
    this.brownout = this.anyBrownout();
    this.paused = game.sim.paused;
    for (const id of Object.keys(SOUNDS) as SoundId[]) for (const f of soundDef(id).files) this.howlFor(f, !!soundDef(id).loop);
    this.applyVolumes();
    this.subscribe();
    this.bindDom();
  }

  // ------------------------------------------------------------------ settings

  busGain(bus: BusId): number {
    return sliderToGain(this.settings[bus]);
  }

  setMuted(muted: boolean): void {
    this.settings.muted = muted;
    this.applyVolumes();
    this.save();
  }

  toggleMute(): void {
    this.setMuted(!this.settings.muted);
  }

  /** Re-apply bus levels (after a slider change). Loops pick theirs up next update. */
  applyVolumes(): void {
    Howler.volume(sliderToGain(this.settings.master));
    Howler.mute(this.settings.muted);
  }

  /** Volume sliders + mute in a debug panel folder. */
  addDebugFolder(folder: GUI): void {
    const changed = (): void => {
      this.applyVolumes();
      this.save();
    };
    for (const k of ['master', 'sfx', 'ui', 'ambient', 'music'] as const) folder.add(this.settings, k, 0, 1, 0.01).onChange(changed);
    folder.add(this.settings, 'muted').name('muted (N)').listen().onChange(changed);
    folder.add({ reset: () => (Object.assign(this.settings, defaultSettings()), changed()) }, 'reset').name('reset levels');
  }

  private save(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.settings));
    } catch {
      // ignore
    }
  }

  // ------------------------------------------------------------------ playback

  private howlFor(file: string, loop: boolean): Howl {
    let h = this.howls.get(file);
    if (!h) {
      h = new Howl({ src: [`${import.meta.env.BASE_URL}assets/audio/${file}`], loop, preload: true });
      this.howls.set(file, h);
    }
    return h;
  }

  private pickVariant(id: SoundId): Howl {
    const files = soundDef(id).files;
    let i = 0;
    if (files.length > 1) {
      const last = this.lastVariant.get(id);
      if (last === undefined) i = Math.floor(Math.random() * files.length);
      else {
        // Any variant but the last one.
        i = Math.floor(Math.random() * (files.length - 1));
        if (i >= last) i++;
      }
    }
    this.lastVariant.set(id, i);
    return this.howlFor(files[i]!, false);
  }

  /** Play a cue now. Returns false if it was dropped (locked, paused, limited, out of earshot). */
  play(cue: SoundCue): boolean {
    if (!this.unlocked || this.settings.muted) return false;
    const def = soundDef(cue.sound);
    if (def.bus === 'sfx' && this.paused) return false;
    let gain = 1;
    let pan = 0;
    if (def.positional && cue.x !== undefined && cue.z !== undefined) {
      const l = this.listener.locate(cue.x, cue.z);
      const s = spatialize(l.dist, l.viewRadius, l.ndcX);
      gain = Math.max(s.gain, def.minGain ?? 0);
      if (gain < 0.02) return false;
      pan = s.pan;
    }
    const howl = this.pickVariant(cue.sound);
    const rate = 1 + rand(def.pitchVar ?? 0);
    const durMs = ((howl.duration() || 0.8) * 1000) / rate;
    if (!this.limiter.request(cue.sound, performance.now(), def, durMs)) return false;
    const vol = Math.min(1, this.busGain(def.bus) * dbToGain(def.db + (cue.db ?? 0) + rand(def.dbVar ?? 0)) * gain);
    const id = howl.play();
    howl.volume(vol, id);
    if (rate !== 1) howl.rate(rate, id);
    if (pan !== 0) howl.stereo(pan, id);
    if (def.bus === 'sfx') {
      const v: Voice = { howl, id };
      this.worldVoices.add(v);
      const done = (): void => void this.worldVoices.delete(v);
      howl.once('end', done, id);
      howl.once('stop', done, id);
    }
    return true;
  }

  // ------------------------------------------------------------------ sim events

  private subscribe(): void {
    const ev = this.game.sim.events;
    for (const type of Object.keys(EVENT_CUES) as (keyof SimEventMap)[]) {
      this.offs.push(
        ev.on(type, (p: unknown) => {
          const cue = cueFor(type, p as never);
          if (cue) this.play(cue);
        }),
      );
    }
  }

  // ------------------------------------------------------------------ DOM: unlock, mute key, UI hover/click

  private bindDom(): void {
    const unlock = (): void => {
      if (this.unlocked) return;
      this.unlocked = true;
      void Howler.ctx?.resume?.();
    };
    const onKey = (e: KeyboardEvent): void => {
      unlock();
      if (e.code !== 'KeyN' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      this.toggleMute();
    };
    const onOver = (e: PointerEvent): void => {
      const el = button(e.target);
      if (el && el !== this.hoverEl) this.play({ sound: 'uiHover' });
      this.hoverEl = el;
    };
    const onClick = (e: MouseEvent): void => {
      if (button(e.target)) this.play({ sound: 'uiClick' });
    };
    window.addEventListener('pointerdown', unlock, { capture: true });
    window.addEventListener('keydown', onKey, { capture: true });
    document.addEventListener('pointerover', onOver, { capture: true });
    document.addEventListener('click', onClick, { capture: true });
    this.offs.push(() => {
      window.removeEventListener('pointerdown', unlock, { capture: true });
      window.removeEventListener('keydown', onKey, { capture: true });
      document.removeEventListener('pointerover', onOver, { capture: true });
      document.removeEventListener('click', onClick, { capture: true });
    });
  }

  // ------------------------------------------------------------------ per frame

  /** Call once per rendered frame, after the player controller has handled input. */
  update(input: ActionState | null, dt: number): void {
    const g = this.game;
    this.listener.update();
    const paused = g.sim.paused;
    if (paused && !this.paused) this.stopWorld();
    this.paused = paused;

    this.updateAmbient(dt);
    this.updateHum(dt);
    if (input) this.updateInput(input);
    this.updatePanels();

    const orders = g.drones.pendingOrders;
    if (orders > this.pendingOrders) this.play({ sound: 'droneOrdered' });
    this.pendingOrders = orders;

    this.brownoutT -= dt;
    if (this.brownoutT <= 0) {
      this.brownoutT = 0.5;
      const b = this.anyBrownout();
      if (b && !this.brownout) this.play({ sound: 'brownout' });
      this.brownout = b;
    }

    const tick = g.sim.tick;
    if (tick !== this.lastTick) {
      this.lastTick = tick;
      if (tick % 4 === 0) this.scanSites();
    }
  }

  private stopWorld(): void {
    for (const v of this.worldVoices) v.howl.stop(v.id);
    this.worldVoices.clear();
    this.limiter.clear((id) => soundDef(id as SoundId).bus === 'sfx');
  }

  private updateAmbient(dt: number): void {
    if (!this.unlocked) return;
    const def = soundDef('stationHum');
    const howl = this.howlFor(def.files[0]!, true);
    if (!this.ambient) this.ambient = { howl, id: howl.play() };
    // Fade in over ~2 s on first start; dip a little while paused.
    const target = this.busGain('ambient') * dbToGain(def.db + (this.paused ? -4 : 0));
    this.ambientGain += (target - this.ambientGain) * Math.min(1, dt * 1.5);
    howl.volume(this.ambientGain, this.ambient.id);
  }

  /** Tractor hum: loops while the Core beam holds a piece; pitch and level rise with the pull ramp. */
  private updateHum(dt: number): void {
    const g = this.game;
    const tid = g.coreEmitter()?.targets[0];
    const lock = tid !== undefined ? g.salvage.tractor.locks.get(tid) : undefined;
    const holding = !!lock && !this.paused && this.unlocked;
    if (holding && tid !== this.heldTarget) this.play({ sound: 'beamGrab' });
    this.heldTarget = holding ? tid : undefined;

    const def = soundDef('tractorHum');
    const howl = this.howlFor(def.files[0]!, true);
    let target = 0;
    let rate = 1;
    if (holding && lock) {
      const rampTime = g.salvage.tuning.beamRampTime;
      const ramp = rampTime > 0 ? Math.min(1, lock.held / rampTime) : 1;
      const strain = Number.isFinite(lock.strain) ? Math.max(0, Math.min(1, lock.strain - 1)) : 1;
      target = this.busGain('sfx') * dbToGain(def.db + 3 * ramp + 2 * strain);
      rate = 0.75 + 0.55 * ramp + 0.1 * strain;
    }
    this.humGain += (target - this.humGain) * Math.min(1, dt * (target > this.humGain ? 10 : 6));
    if (this.humGain > 0.002) {
      if (!this.hum) this.hum = { howl, id: howl.play() };
      howl.volume(this.humGain, this.hum.id);
      if (holding) howl.rate(rate, this.hum.id);
    } else if (this.hum) {
      howl.stop(this.hum.id);
      this.hum = null;
    }
  }

  private updateInput(input: ActionState): void {
    if (TOOL_ACTIONS.some((a) => input.pressed(a))) {
      this.play({ sound: 'overlayToggle' });
      this.toolAt = performance.now();
    }
    // Placement is refused client-side (no command is sent) when the ghost shows a reason.
    if (input.released('place')) {
      const reason = document.querySelector<HTMLElement>('.ghost-reason');
      if (reason && reason.offsetParent !== null && reason.textContent !== 'unmark') this.play({ sound: 'denied' });
    }
  }

  /**
   * Panel open/close: direct children of the UI layer switching display (hover tag excluded).
   * Quiet when a toolbar action just did it (that already played its click).
   */
  private updatePanels(): void {
    if (!this.uiLayer) return;
    const quiet = performance.now() - this.toolAt < TOOL_PANEL_QUIET_MS;
    for (const el of this.uiLayer.children) {
      if (!el.classList.contains('holo-panel') && !el.classList.contains('research-screen')) continue;
      if (el.classList.contains('hover-tag')) continue;
      const vis = (el as HTMLElement).style.display !== 'none';
      const was = this.panelVisible.get(el);
      if (was !== undefined && was !== vis && !quiet) this.play({ sound: vis ? 'panelOpen' : 'panelClose' });
      this.panelVisible.set(el, vis);
    }
  }

  /** Drone building ticks: sites whose progress went up since the last scan (5 Hz). */
  private scanSites(): void {
    const g = this.game;
    const w = g.sim.world;
    const s = store(w, Site);
    const pos = store(w, Position);
    const next = new Map<number, number>();
    const working: number[] = [];
    for (const eid of g.construction.sites()) {
      const p = s.progress[eid]!;
      const prev = this.siteProgress.get(eid);
      if (prev !== undefined && p > prev) working.push(eid);
      next.set(eid, p);
    }
    this.siteProgress = next;
    if (this.paused || working.length === 0) return;
    // Two random working sites per scan; the limiter caps the rest.
    for (let n = 0; n < 2 && working.length > 0; n++) {
      const i = Math.floor(Math.random() * working.length);
      const eid = working.splice(i, 1)[0]!;
      if (Math.random() < 0.6) this.play({ sound: 'buildTick', x: pos.x[eid]!, z: pos.y[eid]! });
    }
  }

  private anyBrownout(): boolean {
    for (const n of this.game.power.system.getNetworks()) if (n.brownout) return true;
    return false;
  }

  dispose(): void {
    for (const off of this.offs) off();
    for (const h of this.howls.values()) h.unload();
    this.howls.clear();
  }
}
