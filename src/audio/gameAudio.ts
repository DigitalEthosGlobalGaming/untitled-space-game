/**
 * Game audio (howler.js). Reads sim events and public read-only state, never sends commands.
 *
 * - Buses: master (Howler global volume/mute), sfx, ui, ambient, music. Sliders are 0..1 and map
 *   to gain squared; defaults come from BUS_DEFAULT_DB. Settings persist in localStorage.
 * - Nothing plays until the first pointer/key press (browser autoplay rules); the station hum
 *   starts then.
 * - World sounds (sfx bus) are panned/attenuated from the camera's view centre, voice-limited, and
 *   stopped while the game is paused; UI sounds keep working.
 * - The 'mute' action (N) toggles mute.
 * - Story (T95-T99): test ticks, the parent's synthesised voice (voiceSynth.ts), a storm rumble
 *   loop while a debris storm runs, a second, fainter derelict ping. Power surge (T112): crackles
 *   speeding up on the warned generator, a zap + electric crack + falling power-down whine at the
 *   trip, a stray crackle now and then while it's out, a rising hum + spin-up when it's back.
 * - Station (T101-T107): bus levels are dB sliders (settings panel, AudioPanel). The effects and
 *   ambience buses run through one low-pass ("muffle") that closes while a breach vents; the
 *   breach itself roars (a synthesised noise loop, outside the muffle) as long as air is leaving.
 *   The station hum follows the Core's power: it sags in a brownout and spins down when the
 *   Core's network has no power, spinning back up on recovery. Ejections whoosh, airlocks hiss,
 *   fires crackle (noiseSynth.ts).
 */
import { Howl, Howler } from 'howler';
import type GUI from 'lil-gui';
import type * as THREE from 'three';
import type { SimEventMap } from '../core/events';
import type { Game } from '../game/game';
import { Site } from '../sim/construction/construction';
import { Position } from '../sim/ecs/components';
import { store } from '../sim/ecs/world';
import { SIM_HZ } from '../sim/world';
import type { ActionState, ButtonAction } from '../ui/input/actions';
import { VOICE_TIMING } from '../ui/story/voiceLine';
import { playVoice, voicePattern } from './voiceSynth';
import { CameraListener } from './cameraListener';
import { BUS_DB_MAX, BUS_DB_MIN, busDbToGain, dbToGain, humForPower, muffleCutoff, spatialize, VoiceLimiter } from './mix';
import { AudioLevels } from './levels';
import { BUS_KEYS, type AudioSettings, type BusKey } from './settings';
import { NOISE_SHOTS, NoiseLoop, playNoise, playTone, TONE_SHOTS, type NoiseShotId, type ToneShotId } from './noiseSynth';
import { cueFor, EVENT_CUES, soundDef, SOUNDS, type BusId, type SoundCue, type SoundId } from './sounds';

/**
 * Toolbar actions (button or hotkey): each gives the same switch click, and the panel it opens or
 * closes stays quiet, so Construct, Deconstruct, Research and Overlays all sound alike (T86).
 */
const TOOL_ACTIONS: ButtonAction[] = ['buildMenu', 'deconstruct', 'research', 'production', 'log', 'overlayPower', 'overlayAtmos', 'overlayRooms', 'overlayCollectors', 'overlayMenu'];
/** Panel open/close sounds are skipped this long after a toolbar action (ms). */
const TOOL_PANEL_QUIET_MS = 250;
/** Clickable UI elements that get hover/click sounds (lil-gui debug panel excluded). */
const BUTTON_SELECTOR = 'button, .holo-btn, [role="button"]';

/** The hover/click-sound button under an event target, if any. */
function button(t: EventTarget | null): Element | null {
  const el = t instanceof Element ? t.closest(BUTTON_SELECTOR) : null;
  if (!el || el.closest('.lil-gui') || (el as HTMLButtonElement).disabled) return null;
  return el;
}

/** Level of the parent's voice (dB, ui bus). */
const VOICE_DB = -10;

const rand = (spread: number): number => (Math.random() * 2 - 1) * spread;

interface Voice {
  howl: Howl;
  id: number;
}

export class GameAudio {
  /** Bus levels and mute (shared with the settings screen). */
  readonly levels: AudioLevels;
  readonly settings: AudioSettings;
  private readonly game: Game;
  private readonly listener: CameraListener;
  private readonly uiLayer: HTMLElement | null;
  private readonly playerId: string;
  private readonly limiter = new VoiceLimiter();
  private readonly howls = new Map<string, Howl>();
  private readonly lastVariant = new Map<SoundId, number>();
  /** Live world (sfx bus) one-shots, stopped on pause. */
  private readonly worldVoices = new Set<Voice>();
  private readonly offs: (() => void)[] = [];
  private unlocked = false;
  private paused = false;

  private ambient: Voice | null = null;
  /** Time left (s) to let the hum be heard, powered or not, because its slider moved. */
  private humSampleT = 0;
  private ambientGain = 0;
  private hum: Voice | null = null;
  private humGain = 0;
  private heldTarget: number | undefined;
  private rumble: Voice | null = null;
  private rumbleGain = 0;
  /** Station hum rate (eased: spins down without power, back up on recovery). */
  private humRate = 1;
  private shownHumRate = 1;
  /** Effects + ambience bus input -> low-pass (breach muffle) -> Howler master (Web Audio only). */
  private fxIn: GainNode | null = null;
  /** The ambience slider's own stage, ahead of the muffle: set the moment the slider moves. */
  private ambientIn: GainNode | null = null;
  private muffle: BiquadFilterNode | null = null;
  private muffleK = 0;
  private readonly routed = new WeakMap<AudioNode, BusId>();
  private readonly roar = new NoiseLoop('noise', 'lowpass', 0.9);
  private readonly crackle = new NoiseLoop('crackle', 'bandpass', 0.6);
  /** Polled a few times a second: venting breaches and fires (positions, strength). */
  private stationT = 0;
  private breachList: { x: number; z: number; pressure: number }[] = [];
  private fires: { x: number; z: number }[] = [];
  /** Last progress per test (tick sound only when it goes up). */
  private testProgress = new Map<string, number>();
  /** Surge uid -> generator position (the ended event has none). */
  private readonly surgeAt = new Map<number, { x: number; z: number }>();
  /** Seconds to the next surge crackle (warned / tripped generator). */
  private surgeCrackleT = 0;
  /** Cues waiting for performance.now() >= at (echo pings). */
  private readonly delayed: { at: number; cue: SoundCue }[] = [];

  private lastTick = -1;
  private siteProgress = new Map<number, number>();
  private pendingOrders: number;
  private brownout = false;
  private brownoutT = 0;
  /** performance.now() of the last toolbar action (panel sounds stay quiet just after it). */
  private toolAt = -Infinity;
  private readonly panelVisible = new Map<Element, boolean>();
  private hoverEl: Element | null = null;

  constructor(game: Game, camera: THREE.PerspectiveCamera, uiLayer: HTMLElement | null = null, levels = new AudioLevels(), playerId = 'local') {
    this.game = game;
    this.playerId = playerId;
    this.levels = levels;
    this.settings = levels.settings;
    this.offs.push(levels.onChange(() => this.applyVolumes()), levels.onSample((bus) => this.sample(bus)));
    this.listener = new CameraListener(camera);
    this.uiLayer = uiLayer;
    this.pendingOrders = game.drones.pendingOrders;
    this.brownout = this.anyBrownout();
    this.paused = game.sim.paused;
    for (const id of Object.keys(SOUNDS) as SoundId[]) for (const f of soundDef(id).files) this.howlFor(f, !!soundDef(id).loop);
    this.applyVolumes();
    this.subscribe();
    this.subscribeStory();
    this.bindDom();
  }

  // ------------------------------------------------------------------ settings

  busGain(bus: BusId): number {
    return busDbToGain(this.settings[bus]);
  }

  /** Re-apply bus levels (after a slider change). The effects loops pick theirs up next update. */
  applyVolumes(): void {
    Howler.volume(busDbToGain(this.settings.master));
    Howler.mute(this.settings.muted);
    if (this.ambientIn) this.ambientIn.gain.value = this.busGain('ambient');
  }

  /** Something to hear while a slider moves, also when the pause menu has silenced the world. */
  private sample(bus: BusKey): void {
    if (bus === 'ambient') this.humSampleT = 1.5;
    else this.play({ sound: bus === 'sfx' ? 'buildComplete' : 'uiClick' }, true);
  }

  /** Volume sliders + mute in a debug panel folder. */
  addDebugFolder(folder: GUI): void {
    const changed = (): void => this.levels.changed();
    for (const k of BUS_KEYS) folder.add(this.settings, k, BUS_DB_MIN, BUS_DB_MAX, 1).name(`${k} dB`).onChange(changed).listen();
    folder.add(this.settings, 'muted').name('muted').onChange(changed).listen();
    folder.add({ reset: () => this.levels.resetLevels() }, 'reset').name('reset levels');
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
  play(cue: SoundCue, whilePaused = false): boolean {
    if (!this.unlocked || this.settings.muted) return false;
    const def = soundDef(cue.sound);
    if (def.bus === 'sfx' && this.paused && !whilePaused) return false;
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
    const rate = (def.rate ?? 1) * (cue.rate ?? 1) * (1 + rand(def.pitchVar ?? 0));
    const durMs = ((howl.duration() || 0.8) * 1000) / rate;
    if (!this.limiter.request(cue.sound, performance.now(), def, durMs)) return false;
    const vol = Math.min(1, this.busGain(def.bus) * dbToGain(def.db + (cue.db ?? 0) + rand(def.dbVar ?? 0)) * gain);
    const id = howl.play();
    this.route(howl, id, def.bus);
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

  /** The effects bus graph (fxIn -> muffle -> master), built once Web Audio is running. */
  private ensureBus(): GainNode | null {
    if (this.fxIn) return this.fxIn;
    const ctx = Howler.ctx;
    if (!ctx || !Howler.masterGain || !Howler.usingWebAudio) return null;
    this.fxIn = ctx.createGain();
    this.muffle = ctx.createBiquadFilter();
    this.muffle.type = 'lowpass';
    this.muffle.frequency.value = muffleCutoff(0);
    this.muffle.Q.value = 0.9;
    this.fxIn.connect(this.muffle).connect(Howler.masterGain);
    this.ambientIn = ctx.createGain();
    this.ambientIn.gain.value = this.busGain('ambient');
    this.ambientIn.connect(this.fxIn);
    return this.fxIn;
  }

  /**
   * Send an effects / ambience voice through the muffle; UI and music go straight to the master.
   * Howler keeps one gain node per pooled voice (`_node`, internal API): reconnect it when the bus
   * it feeds changes (a sound file can be shared between buses).
   */
  private route(howl: Howl, id: number, bus: BusId): void {
    const fx = this.ensureBus();
    if (!fx) return;
    const node = (howl as unknown as { _soundById(id: number): { _node?: unknown } | null })._soundById(id)?._node;
    if (!(node instanceof AudioNode)) return;
    const want: BusId = bus === 'sfx' || bus === 'ambient' ? bus : 'ui';
    if ((this.routed.get(node) ?? 'ui') === want) return;
    node.disconnect();
    node.connect(want === 'ambient' ? this.ambientIn! : want === 'sfx' ? fx : Howler.masterGain);
    this.routed.set(node, want);
  }

  /**
   * A synthesised noise shot on the effects bus (positional at x/z if given). `dry` skips the
   * breach muffle (sounds of the breach itself).
   */
  private playShot(id: NoiseShotId, x?: number, z?: number, db = 0, dry = false): void {
    if (!this.unlocked || this.settings.muted || this.paused) return;
    const ctx = Howler.ctx;
    const dest = dry ? Howler.masterGain : this.ensureBus();
    if (!ctx || !dest) return;
    let gain = 1;
    let pan = 0;
    if (x !== undefined && z !== undefined && Number.isFinite(x) && Number.isFinite(z)) {
      const l = this.listener.locate(x, z);
      const s = spatialize(l.dist, l.viewRadius, l.ndcX);
      gain = Math.max(s.gain, 0.25);
      pan = s.pan;
    }
    if (!this.limiter.request(`shot:${id}`, performance.now(), { cooldownMs: 120, maxVoices: 3 }, NOISE_SHOTS[id].dur * 1000)) return;
    playNoise(ctx, dest, { ...NOISE_SHOTS[id], pan }, this.busGain('sfx') * dbToGain(db) * gain);
  }

  /** A synthesised tone sweep on the effects bus (positional at x/z if given; never quieter than `minGain`). */
  private playTone(id: ToneShotId, x?: number, z?: number, db = 0, minGain = 0.4): void {
    if (!this.unlocked || this.settings.muted || this.paused) return;
    const ctx = Howler.ctx;
    const dest = this.ensureBus();
    if (!ctx || !dest) return;
    let gain = 1;
    let pan = 0;
    if (x !== undefined && z !== undefined && Number.isFinite(x) && Number.isFinite(z)) {
      const l = this.listener.locate(x, z);
      const s = spatialize(l.dist, l.viewRadius, l.ndcX);
      gain = Math.max(s.gain, minGain);
      pan = s.pan;
    }
    if (!this.limiter.request(`tone:${id}`, performance.now(), { cooldownMs: 400, maxVoices: 1 }, TONE_SHOTS[id].dur * 1000)) return;
    playTone(ctx, dest, { ...TONE_SHOTS[id], pan }, this.busGain('sfx') * dbToGain(db) * gain);
  }

  /**
   * Surge crackles (T112): faster as the warned generator nears its trip, now and then while it
   * is out. Polled on a timer (the storyteller list is only read when it fires).
   */
  private updateSurgeCrackle(dt: number): void {
    this.surgeCrackleT -= dt;
    if (this.surgeCrackleT > 0 || this.paused) return;
    this.surgeCrackleT = 0.5;
    const g = this.game;
    for (const inst of g.storyteller.running('power_surge')) {
      const x = Number(inst.data.x);
      const z = Number(inst.data.z);
      if (inst.phase === 'warning') {
        const left = Math.max(0, (inst.startTick - g.sim.tick) / SIM_HZ);
        this.play({ sound: 'surgeCrackle', x, z, db: -3 * Math.min(1, left / 3) });
        this.surgeCrackleT = 0.18 + Math.min(0.6, left * 0.15) + Math.random() * 0.15;
      } else if (Math.random() < 0.3) this.play({ sound: 'surgeCrackle', x, z, db: -6, rate: 0.85 });
      return;
    }
  }

  // ------------------------------------------------------------------ sim events

  private subscribe(): void {
    const ev = this.game.sim.events;
    for (const type of Object.keys(EVENT_CUES) as (keyof SimEventMap)[]) {
      this.offs.push(
        ev.on(type, (p: unknown) => {
          // Another player's refused command is not ours to hear.
          if (type === 'command.rejected' && (p as SimEventMap['command.rejected']).playerId !== this.playerId) return;
          const cue = cueFor(type, p as never);
          if (cue) this.play(cue);
        }),
      );
    }
    const g = this.game;
    this.offs.push(
      ev.on('drone.ejected', (e) => this.playShot('whoosh', e.x, e.z, 0, true)),
      ev.on('pile.ejected', (e) => this.playShot('whoosh', e.x, e.z, -4, true)),
      ev.on('ejecta.lost', () => this.playShot('fizzle')),
      ev.on('cargo.recovered', () => this.play({ sound: 'cargoRecovered', x: g.coreX, z: g.coreZ })),
      ev.on('airlock.cycle', (e) => {
        this.playShot('hiss', e.x, e.z, -2);
        const at = performance.now() + Math.max(0.3, e.seconds - 0.15) * 1000;
        this.delayed.push({ at, cue: { sound: 'airlockClunk', x: e.x, z: e.z } });
      }),
      ev.on('fire.out', (e) => this.playShot('douse', e.x, e.z)),
      ev.on('atmo.breach', () => (this.stationT = 0)),
      ev.on('atmo.sealed', () => (this.stationT = 0)),
      ev.on('fire.started', () => (this.stationT = 0)),
    );
  }

  /** Story feedback that needs state across events (see EVENT_CUES for the plain ones). */
  private subscribeStory(): void {
    const ev = this.game.sim.events;
    const a = this.game.parent.active();
    if (a) this.testProgress.set(a.id, a.progress);
    this.offs.push(
      ev.on('parent.testStarted', (e) => void this.testProgress.set(e.test, e.progress)),
      ev.on('parent.testProgress', (e) => {
        const prev = this.testProgress.get(e.test) ?? 0;
        this.testProgress.set(e.test, e.progress);
        // The pass has its own sound.
        if (e.progress > prev && e.progress < e.target) this.play({ sound: 'testTick', rate: 1 + 0.4 * (e.progress / Math.max(1, e.target)) });
      }),
      ev.on('parent.says', (e) => this.speak(e.text, e.mood ?? 'dry')),
      ev.on('salvage.jackpot', () => {
        [1, 1.26, 1.5].forEach((rate, i) => this.delayed.push({ at: performance.now() + 260 + i * 110, cue: { sound: 'jackpotChime', rate } }));
      }),
      ev.on('derelict.announced', () => this.delayed.push({ at: performance.now() + 650, cue: { sound: 'derelictPing', db: -7, rate: 0.98 } })),
      ev.on('power.surgeWarning', (e) => void this.surgeAt.set(e.uid, { x: e.x, z: e.z })),
      ev.on('power.surge', (e) => {
        this.surgeAt.set(e.uid, { x: e.x, z: e.z });
        // The zap sample is EVENT_CUES; under it an electric crack and the power-down whine.
        this.playShot('zap', e.x, e.z, -2);
        this.playTone('powerDown', e.x, e.z, -3);
      }),
      ev.on('power.surgeEnded', (e) => {
        const p = this.surgeAt.get(e.uid);
        this.surgeAt.delete(e.uid);
        if (!e.restored) return;
        this.play(p ? { sound: 'surgeRestored', x: p.x, z: p.z } : { sound: 'surgeRestored' });
        this.playTone('powerUp', p?.x, p?.z, -4);
      }),
    );
  }

  /** The parent's line: a synthesised murmur on the ui bus, timed to the typed text. */
  private speak(text: string, mood: NonNullable<SimEventMap['parent.says']['mood']>): void {
    if (!this.unlocked || this.settings.muted) return;
    const ctx = Howler.ctx;
    if (!ctx || !Howler.masterGain) return;
    const gain = this.busGain('ui') * dbToGain(VOICE_DB);
    playVoice(ctx, Howler.masterGain, voicePattern(text, mood, VOICE_TIMING.charsPerSec), mood, gain);
  }

  // ------------------------------------------------------------------ DOM: unlock, mute key, UI hover/click

  private bindDom(): void {
    const unlock = (): void => {
      if (this.unlocked) return;
      this.unlocked = true;
      void Howler.ctx?.resume?.();
    };
    const onOver = (e: PointerEvent): void => {
      const el = button(e.target);
      if (el && el !== this.hoverEl) this.play({ sound: 'uiHover' });
      this.hoverEl = el;
    };
    const onClick = (e: MouseEvent): void => {
      if (button(e.target)) this.play({ sound: 'uiClick' });
    };
    // Started from a menu click: the page may already play.
    if (navigator.userActivation?.hasBeenActive) unlock();
    window.addEventListener('pointerdown', unlock, { capture: true });
    window.addEventListener('keydown', unlock, { capture: true });
    document.addEventListener('pointerover', onOver, { capture: true });
    document.addEventListener('click', onClick, { capture: true });
    this.offs.push(() => {
      window.removeEventListener('pointerdown', unlock, { capture: true });
      window.removeEventListener('keydown', unlock, { capture: true });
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

    this.updateStation(dt);
    this.updateAmbient(dt);
    this.updateHum(dt);
    this.updateRumble(dt);
    this.updateSurgeCrackle(dt);
    if (this.delayed.length > 0) {
      const now = performance.now();
      for (let i = this.delayed.length - 1; i >= 0; i--) {
        if (this.delayed[i]!.at > now) continue;
        this.play(this.delayed[i]!.cue);
        this.delayed.splice(i, 1);
      }
    }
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

  /** The Core's network: makes or stores power, and whether it is shedding load. */
  private corePower(): { powered: boolean; brownout: boolean } {
    const g = this.game;
    const net = g.power.networkOf(g.coreEid);
    const powered = !!net && g.power.status(g.coreEid) === 'powered' && (net.generation > 0 || net.batteryCharge > 0);
    return { powered, brownout: !!net?.brownout };
  }

  /**
   * Station hum: fades in over ~2 s on first start, dips while paused, follows the Core's power
   * (sags in a brownout, spins down and out without power, spins back up when it returns).
   */
  private updateAmbient(dt: number): void {
    if (!this.unlocked) return;
    const def = soundDef('stationHum');
    const howl = this.howlFor(def.files[0]!, true);
    if (!this.ambient) {
      this.ambient = { howl, id: howl.play() };
      this.route(howl, this.ambient.id, 'ambient');
    }
    const p = this.corePower();
    this.humSampleT = Math.max(0, this.humSampleT - dt);
    const sampling = this.humSampleT > 0;
    const hum = sampling ? humForPower(true, false) : humForPower(p.powered, p.brownout);
    // The glides are the station's, not the slider's: bus levels apply at once.
    const target = hum.db === -Infinity ? 0 : dbToGain(def.db + hum.db + (this.paused ? -4 : 0));
    // Down slowly (a spin-down), back up a little faster.
    this.ambientGain += (target - this.ambientGain) * (sampling ? 1 : Math.min(1, dt * (target < this.ambientGain ? 0.9 : 1.5)));
    // The slider's level is on the bus (`ambientIn`); without Web Audio there is none, so it goes here.
    howl.volume(Math.min(1, this.ambientGain * (this.ambientIn ? 1 : this.busGain('ambient'))), this.ambient.id);
    this.humRate += (hum.rate - this.humRate) * Math.min(1, dt * (hum.rate < this.humRate ? 0.8 : 1.4));
    if (Math.abs(this.humRate - this.shownHumRate) > 0.01) {
      this.shownHumRate = this.humRate;
      howl.rate(this.humRate, this.ambient.id);
    }
  }

  /**
   * Breach roar + muffle and the fire crackle. Breaches and fires are polled a few
   * times a second (so a loaded game sounds right); levels glide every frame.
   */
  private updateStation(dt: number): void {
    const g = this.game;
    this.stationT -= dt;
    if (this.stationT <= 0) {
      this.stationT = 0.25;
      this.breachList = g.breach.breaches().map((b) => ({ x: b.x, z: b.z, pressure: b.pressure }));
      this.fires = [];
      for (const eid of g.fire.burning()) {
        const fp = g.station.grid.getBuilding(eid);
        if (fp) this.fires.push({ x: g.station.tileCenterX(fp.x) + (fp.w - 1) / 2, z: g.station.tileCenterZ(fp.y) + (fp.h - 1) / 2 });
      }
    }
    const ctx = Howler.ctx;
    const fx = this.ensureBus();
    const live = this.unlocked && !this.paused && !this.settings.muted;
    // Muffle: closes while any room vents, opens again once they are sealed.
    const breached = this.breachList.length > 0 && live;
    this.muffleK += ((breached ? 0.8 : 0) - this.muffleK) * Math.min(1, dt * (breached ? 1.6 : 0.9));
    if (ctx && this.muffle) this.muffle.frequency.setTargetAtTime(muffleCutoff(this.muffleK), ctx.currentTime, 0.05);
    if (!ctx || !fx) return;
    // Roar: as loud as the strongest vent nearby (pressure still in the room), low and rushing.
    let roar = 0;
    for (const b of this.breachList) {
      const l = this.listener.locate(b.x, b.z);
      const sp = Math.max(0.3, spatialize(l.dist, l.viewRadius, l.ndcX).gain);
      roar = Math.max(roar, sp * Math.min(1, b.pressure * 1.4));
    }
    const roarGain = live ? this.busGain('sfx') * dbToGain(-4) * roar : 0;
    if (roarGain > 0.001 || this.roar.playing) {
      if (roarGain > 0.001) this.roar.set(ctx, Howler.masterGain, roarGain, 260 + 900 * roar, 0.4);
      else this.roar.stop(ctx, 1.2);
    }
    // Fire crackle on the effects bus.
    let fire = 0;
    for (const f of this.fires) {
      const l = this.listener.locate(f.x, f.z);
      fire = Math.max(fire, spatialize(l.dist, l.viewRadius, l.ndcX).gain);
    }
    const fireGain = live ? this.busGain('sfx') * dbToGain(-2) * fire : 0;
    if (fireGain > 0.001) this.crackle.set(ctx, fx, fireGain, 2400, 0.3);
    else if (this.crackle.playing) this.crackle.stop(ctx, 0.8);
  }

  /** Tractor hum: loops while the Core beam holds a piece; pitch and level rise with the pull ramp. */
  private updateHum(dt: number): void {
    const g = this.game;
    const tid = g.beamOf(this.playerId)?.targets[0];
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
      target = dbToGain(def.db + 3 * ramp + 2 * strain);
      rate = 0.75 + 0.55 * ramp + 0.1 * strain;
    }
    this.humGain += (target - this.humGain) * Math.min(1, dt * (target > this.humGain ? 10 : 6));
    if (this.humGain > 0.002) {
      if (!this.hum) {
        this.hum = { howl, id: howl.play() };
        this.route(howl, this.hum.id, 'sfx');
      }
      howl.volume(Math.min(1, this.humGain * this.busGain('sfx')), this.hum.id);
      if (holding) howl.rate(rate, this.hum.id);
    } else if (this.hum) {
      howl.stop(this.hum.id);
      this.hum = null;
    }
  }

  /** Low rumble while a debris storm is active, louder with its intensity; silent when paused. */
  private updateRumble(dt: number): void {
    const storm = this.game.storyteller.running('debris_storm').find((i) => i.phase === 'active');
    const def = soundDef('stormRumble');
    const howl = this.howlFor(def.files[0]!, true);
    const target = storm && !this.paused && this.unlocked ? dbToGain(def.db + 3 * Math.min(1, storm.intensity - 1)) : 0;
    // Swells in over ~2 s, dies away over ~3 s.
    this.rumbleGain += (target - this.rumbleGain) * Math.min(1, dt * (target > this.rumbleGain ? 0.6 : 0.4));
    if (this.rumbleGain > 0.002) {
      if (!this.rumble) {
        this.rumble = { howl, id: howl.play() };
        this.route(howl, this.rumble.id, 'sfx');
        howl.rate(def.rate ?? 1, this.rumble.id);
      }
      howl.volume(Math.min(1, this.rumbleGain * this.busGain('sfx')), this.rumble.id);
    } else if (this.rumble) {
      howl.stop(this.rumble.id);
      this.rumble = null;
    }
  }

  private updateInput(input: ActionState): void {
    if (input.pressed('mute')) this.levels.toggleMute();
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
    this.roar.stop(Howler.ctx ?? null, 0);
    this.crackle.stop(Howler.ctx ?? null, 0);
    for (const h of this.howls.values()) h.unload();
    this.howls.clear();
  }
}
