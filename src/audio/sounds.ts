/**
 * Sound data: what each sound is (files, bus, level, variation, limits) and which sim event plays
 * which sound. Pure data + pure mapping functions, so it is testable headless.
 *
 * Files live in public/assets/audio/<pack>/ (Kenney CC0 packs, see the License.txt in each folder).
 * Levels are in dB relative to the bus; the bus sliders do the mixing.
 */
import type { SimEventMap } from '../core/events';
import { isBigCatch } from '../render/bigCatch';

export type BusId = 'sfx' | 'ui' | 'ambient' | 'music';

export interface SoundDef {
  /** Paths under public/assets/audio/. Several = variations (picked at random, no immediate repeat). */
  files: string[];
  bus: BusId;
  /** Level in dB relative to the bus (0 = unity). */
  db: number;
  /** Fixed playback rate (pitch + speed), e.g. 0.5 = an octave down. Default 1. */
  rate?: number;
  /** Random pitch spread as a fraction (0.06 = +/-6%, about a semitone). */
  pitchVar?: number;
  /** Random level spread in dB (+/-). */
  dbVar?: number;
  /** Minimum ms between two starts of this sound. */
  cooldownMs?: number;
  /** Most simultaneous voices of this sound; further starts are dropped. */
  maxVoices?: number;
  loop?: boolean;
  /** Pan + attenuate by distance from the camera's view centre (needs x/z on the cue). */
  positional?: boolean;
  /** Positional sounds never fade below this gain (0..1), so they're heard from anywhere. */
  minGain?: number;
}

export const SOUNDS = {
  // ---- ambient
  stationHum: { files: ['scifi/spaceEngineLow_000.ogg'], bus: 'ambient', db: -10, loop: true },

  // ---- tractor beam (player's Core beam)
  tractorHum: { files: ['scifi/engineCircular_000.ogg'], bus: 'sfx', db: -10, loop: true },
  beamGrab: { files: ['scifi/forceField_000.ogg'], bus: 'sfx', db: -9, pitchVar: 0.05, cooldownMs: 120, maxVoices: 2 },
  beamBreak: { files: ['scifi/laserSmall_000.ogg'], bus: 'sfx', db: -8, pitchVar: 0.08, cooldownMs: 80, maxVoices: 3, positional: true },

  /** A tap's yank (T115): the grab sound, short and high. */
  beamTug: { files: ['scifi/forceField_000.ogg'], bus: 'sfx', db: -11, rate: 1.9, pitchVar: 0.06, dbVar: 1, cooldownMs: 80, maxVoices: 2 },

  // ---- salvage
  catchClean: {
    files: ['digital/threeTone2.mp3', 'interface/confirmation_001.ogg'],
    bus: 'sfx',
    db: -6,
    pitchVar: 0.04,
    dbVar: 1,
    cooldownMs: 60,
    maxVoices: 3,
    positional: true,
  },
  catchRough: {
    files: ['scifi/impactMetal_000.ogg', 'scifi/impactMetal_002.ogg'],
    bus: 'sfx',
    db: -6,
    pitchVar: 0.08,
    dbVar: 2,
    cooldownMs: 60,
    maxVoices: 3,
    positional: true,
  },
  // A collector caught something: always audible (never fades out with distance).
  collectorCatch: {
    files: ['interface/confirmation_002.ogg', 'digital/twoTone1.mp3'],
    bus: 'sfx',
    db: -7,
    pitchVar: 0.05,
    dbVar: 1,
    cooldownMs: 60,
    maxVoices: 3,
    positional: true,
    minGain: 0.45,
  },
  /** Glinting debris caught (T117): a bright flourish, then three rising chimes (see GameAudio). */
  jackpot: { files: ['digital/powerUp7.mp3'], bus: 'sfx', db: -4, rate: 1.35, cooldownMs: 500, maxVoices: 1, positional: true, minGain: 0.6 },
  jackpotChime: { files: ['digital/pepSound1.mp3'], bus: 'sfx', db: -8, rate: 1.4, cooldownMs: 60, maxVoices: 3 },
  overflow: { files: ['interface/glitch_001.ogg', 'interface/glitch_003.ogg'], bus: 'sfx', db: -8, pitchVar: 0.06, cooldownMs: 250, maxVoices: 2, positional: true },
  hullHit: {
    files: ['scifi/impactMetal_002.ogg', 'scifi/impactMetal_004.ogg'],
    bus: 'sfx',
    db: -4,
    pitchVar: 0.1,
    dbVar: 2,
    cooldownMs: 50,
    maxVoices: 4,
    positional: true,
  },
  hullBreach: { files: ['scifi/lowFrequency_explosion_001.ogg'], bus: 'sfx', db: -3, pitchVar: 0.06, cooldownMs: 150, maxVoices: 2, positional: true },
  explosion: {
    files: ['scifi/explosionCrunch_000.ogg', 'scifi/explosionCrunch_002.ogg'],
    bus: 'sfx',
    db: -3,
    pitchVar: 0.08,
    dbVar: 1.5,
    cooldownMs: 80,
    maxVoices: 3,
    positional: true,
  },

  // ---- construction
  blueprintPlaced: { files: ['interface/drop_002.ogg', 'interface/drop_003.ogg'], bus: 'sfx', db: -8, pitchVar: 0.06, cooldownMs: 70, maxVoices: 2 },
  blueprintCancelled: { files: ['interface/minimize_005.ogg'], bus: 'sfx', db: -12, pitchVar: 0.05, cooldownMs: 120, maxVoices: 1 },
  buildTick: {
    files: ['interface/tick_001.ogg', 'interface/tick_002.ogg'],
    bus: 'sfx',
    db: -16,
    pitchVar: 0.15,
    dbVar: 3,
    cooldownMs: 90,
    maxVoices: 3,
    positional: true,
  },
  buildComplete: { files: ['interface/maximize_006.ogg'], bus: 'sfx', db: -7, pitchVar: 0.05, cooldownMs: 120, maxVoices: 3, positional: true },
  deconstruct: { files: ['scifi/doorClose_001.ogg'], bus: 'sfx', db: -9, pitchVar: 0.1, dbVar: 1.5, cooldownMs: 100, maxVoices: 3, positional: true },

  // ---- drones
  droneOrdered: { files: ['digital/pepSound1.mp3'], bus: 'ui', db: -8, pitchVar: 0.03, cooldownMs: 80, maxVoices: 2 },
  droneBuilt: { files: ['digital/phaserUp3.mp3'], bus: 'sfx', db: -9, pitchVar: 0.05, cooldownMs: 150, maxVoices: 2, positional: true },
  /** A drone scrapped by the player: a small, quiet crunch. */
  droneDestroyed: { files: ['scifi/explosionCrunch_000.ogg'], bus: 'sfx', db: -12, pitchVar: 0.08, cooldownMs: 150, maxVoices: 2, positional: true },
  /** A stack thrown away from a building's box. */
  itemsDiscarded: { files: ['interface/glitch_001.ogg'], bus: 'ui', db: -12, pitchVar: 0.05, cooldownMs: 120, maxVoices: 1 },

  // ---- station-wide notices
  researchComplete: { files: ['digital/powerUp7.mp3'], bus: 'ui', db: -5, cooldownMs: 400, maxVoices: 1 },
  itemDiscovered: { files: ['interface/confirmation_002.ogg'], bus: 'ui', db: -8, cooldownMs: 300, maxVoices: 1 },
  brownout: { files: ['digital/lowThreeTone.mp3'], bus: 'ui', db: -6, cooldownMs: 4000, maxVoices: 1 },

  // ---- story events (T95-T99)
  /** The parent's test: a new one, a progress tick, a pass. */
  testStarted: { files: ['interface/select_003.ogg'], bus: 'ui', db: -12, rate: 1.25, cooldownMs: 300, maxVoices: 1 },
  testTick: { files: ['interface/tick_001.ogg'], bus: 'ui', db: -10, rate: 1.4, cooldownMs: 120, maxVoices: 1 },
  testPassed: { files: ['interface/confirmation_001.ogg'], bus: 'ui', db: -6, rate: 0.85, cooldownMs: 500, maxVoices: 1 },
  /** Debris storm: warning klaxon (low), a looping rumble while it runs, an all-clear. */
  stormWarning: { files: ['digital/lowThreeTone.mp3'], bus: 'ui', db: -4, rate: 0.7, cooldownMs: 2000, maxVoices: 1 },
  stormRumble: { files: ['scifi/spaceEngineLow_000.ogg'], bus: 'sfx', db: -4, rate: 0.55, loop: true },
  stormClear: { files: ['digital/threeTone2.mp3'], bus: 'ui', db: -7, rate: 0.85, cooldownMs: 2000, maxVoices: 1 },
  /** Derelict signal: a sonar-like ping when announced; a falling tone when it gets away. */
  derelictPing: { files: ['digital/pepSound1.mp3'], bus: 'ui', db: -5, rate: 0.55, cooldownMs: 500, maxVoices: 2 },
  derelictLost: { files: ['interface/minimize_005.ogg'], bus: 'ui', db: -8, rate: 0.75, cooldownMs: 1000, maxVoices: 1 },
  /** Power surge: crackle on the warned generator, a hard zap when it trips, a spin-up when back. */
  surgeCrackle: { files: ['interface/glitch_001.ogg', 'interface/glitch_003.ogg'], bus: 'sfx', db: -9, pitchVar: 0.1, cooldownMs: 180, maxVoices: 2, positional: true, minGain: 0.3 },
  surgeTrip: { files: ['digital/zap1.mp3'], bus: 'sfx', db: -4, pitchVar: 0.05, cooldownMs: 400, maxVoices: 1, positional: true, minGain: 0.5 },
  surgeRestored: { files: ['digital/phaserUp3.mp3'], bus: 'sfx', db: -10, rate: 0.8, cooldownMs: 400, maxVoices: 1, positional: true, minGain: 0.35 },

  // ---- station air, ejecta, machines (T101-T107; noise sounds are synthesised in noiseSynth.ts)
  /** A room starts venting: a deep thump under the roar loop. */
  airBreach: { files: ['scifi/lowFrequency_explosion_001.ogg'], bus: 'sfx', db: -3, rate: 0.7, cooldownMs: 600, maxVoices: 1, positional: true, minGain: 0.55 },
  /** The hole is closed again. */
  airSealed: { files: ['scifi/doorClose_001.ogg'], bus: 'sfx', db: -7, rate: 0.75, cooldownMs: 400, maxVoices: 1, positional: true, minGain: 0.4 },
  /** A lost drone was caught and rebuilt at the Core. */
  droneRecovered: { files: ['digital/phaserUp3.mp3'], bus: 'sfx', db: -7, rate: 1.15, cooldownMs: 300, maxVoices: 1, positional: true, minGain: 0.5 },
  cargoRecovered: { files: ['interface/confirmation_002.ogg'], bus: 'sfx', db: -9, rate: 0.9, cooldownMs: 300, maxVoices: 1, positional: true, minGain: 0.4 },
  /** An ejected piece drifted off or broke up. */
  ejectaLost: { files: ['interface/minimize_005.ogg'], bus: 'sfx', db: -10, rate: 0.6, cooldownMs: 600, maxVoices: 1, positional: true, minGain: 0.3 },
  /** Airlock door thunk at the end of a cycle hiss. */
  airlockClunk: { files: ['scifi/doorClose_001.ogg'], bus: 'sfx', db: -15, rate: 1.35, pitchVar: 0.05, cooldownMs: 200, maxVoices: 2, positional: true },
  smelted: { files: ['interface/drop_002.ogg', 'interface/drop_003.ogg'], bus: 'sfx', db: -15, rate: 0.75, pitchVar: 0.06, cooldownMs: 160, maxVoices: 2, positional: true },
  crafted: { files: ['interface/maximize_006.ogg'], bus: 'sfx', db: -14, rate: 1.3, pitchVar: 0.04, cooldownMs: 200, maxVoices: 2, positional: true },
  generatorFire: { files: ['scifi/explosionCrunch_002.ogg'], bus: 'sfx', db: -8, rate: 1.25, cooldownMs: 500, maxVoices: 1, positional: true, minGain: 0.45 },

  // ---- UI
  uiHover: { files: ['interface/tick_002.ogg'], bus: 'ui', db: -20, pitchVar: 0.04, cooldownMs: 40, maxVoices: 2 },
  uiClick: { files: ['interface/click_002.ogg', 'interface/click_003.ogg'], bus: 'ui', db: -8, pitchVar: 0.03, cooldownMs: 30, maxVoices: 2 },
  panelOpen: { files: ['interface/open_001.ogg'], bus: 'ui', db: -10, cooldownMs: 60, maxVoices: 2 },
  panelClose: { files: ['interface/close_001.ogg'], bus: 'ui', db: -10, cooldownMs: 60, maxVoices: 2 },
  overlayToggle: { files: ['interface/switch_002.ogg', 'interface/switch_003.ogg'], bus: 'ui', db: -9, cooldownMs: 60, maxVoices: 1 },
  denied: { files: ['interface/error_004.ogg'], bus: 'ui', db: -9, cooldownMs: 200, maxVoices: 1 },
  pauseOn: { files: ['interface/select_003.ogg'], bus: 'ui', db: -9, maxVoices: 1 },
  pauseOff: { files: ['digital/twoTone1.mp3'], bus: 'ui', db: -12, maxVoices: 1 },
} satisfies Record<string, SoundDef>;

export type SoundId = keyof typeof SOUNDS;

/** Look up a sound def with the optional fields widened. */
export function soundDef(id: SoundId): SoundDef {
  return SOUNDS[id];
}

/** One request to play a sound, produced from an event. */
export interface SoundCue {
  sound: SoundId;
  /** World position (sim x/z) for positional sounds. */
  x?: number;
  z?: number;
  /** Extra level in dB on top of the def (e.g. bigger hits are louder). */
  db?: number;
  /** Extra playback rate on top of the def's. */
  rate?: number;
}

type CueFn<K extends keyof SimEventMap> = (p: SimEventMap[K]) => SoundCue | null;
export type EventCueMap = { [K in keyof SimEventMap]?: CueFn<K> };

const at = (sound: SoundId, x: number, z: number, db = 0): SoundCue | null =>
  Number.isFinite(x) && Number.isFinite(z) ? { sound, x, z, db } : { sound, db };

/** Sim event -> sound. Events missing here are silent (or handled by polling in GameAudio). */
export const EVENT_CUES: EventCueMap = {
  'salvage.captured': (e) =>
    at(e.byCollector ? 'collectorCatch' : e.quality === 'clean' ? 'catchClean' : 'catchRough', e.x, e.z, isBigCatch(e.def) ? 4 : 0),
  // Heavier pieces answer lower.
  'beam.tugged': (e) => ({ sound: 'beamTug', rate: 0.75 + 0.25 * Math.min(1, e.speed / 9) }),
  'salvage.jackpot': (e) => at('jackpot', e.x, e.z),
  'inventory.overflow': (e) => at('overflow', e.x, e.z),
  // Building hits only: wall hits already play hullHit in the same tick.
  'salvage.wrecked': (e) => (e.cause === 'building' ? at('hullHit', e.x, e.z, -2) : null),
  'salvage.exploded': (e) => at('explosion', e.x, e.z, Math.min(4, (e.radius - 2) * 1.5)),
  'salvage.hullHit': (e) => (e.destroyed ? at('hullBreach', e.x, e.z) : at('hullHit', e.x, e.z, Math.max(-8, Math.min(2, (e.amount - 15) * 0.25)))),
  'salvage.beamBroken': (e) => (e.reason === 'destroyed' ? null : at('beamBreak', e.x, e.z, e.reason === 'overload' ? 3 : -2)),
  'construction.placed': () => ({ sound: 'blueprintPlaced' }),
  'construction.cancelled': () => ({ sound: 'blueprintCancelled' }),
  'construction.completed': (e) => at('buildComplete', e.x, e.z),
  'construction.deconstructed': (e) => at('deconstruct', e.x, e.z),
  'construction.destroyed': (e) => at('droneDestroyed', e.x, e.z),
  'drone.fabricated': (e) => at('droneBuilt', e.x, e.z),
  'drone.destroyed': (e) => at('droneDestroyed', e.x, e.z),
  'inventory.discarded': () => ({ sound: 'itemsDiscarded' }),
  'research.completed': () => ({ sound: 'researchComplete' }),
  'item.discovered': () => ({ sound: 'itemDiscovered' }),
  'command.rejected': () => ({ sound: 'denied' }),
  'game.paused': () => ({ sound: 'pauseOn' }),
  'game.resumed': () => ({ sound: 'pauseOff' }),
  'parent.testStarted': () => ({ sound: 'testStarted' }),
  'parent.testPassed': () => ({ sound: 'testPassed' }),
  'quota.started': () => ({ sound: 'testStarted' }),
  'station.levelUp': () => ({ sound: 'testPassed', rate: 1.2 }),
  'storm.warning': () => ({ sound: 'stormWarning' }),
  'storm.ended': () => ({ sound: 'stormClear' }),
  'derelict.announced': () => ({ sound: 'derelictPing' }),
  'derelict.left': () => ({ sound: 'derelictLost' }),
  'power.surgeWarning': (e) => at('surgeCrackle', e.x, e.z),
  'power.surge': (e) => at('surgeTrip', e.x, e.z),
  'derelict.caught': () => ({ sound: 'derelictPing', rate: 1.7, db: -2 }),
  'atmo.breach': (e) => at('airBreach', e.x, e.z),
  'atmo.sealed': (e) => at('airSealed', e.x, e.z),
  'drone.recovered': (e) => at('droneRecovered', e.x, e.z),
  'ejecta.lost': () => ({ sound: 'ejectaLost' }),
  'smelter.smelted': (e) => at('smelted', e.x, e.z),
  'crafter.crafted': (e) => at('crafted', e.x, e.z),
  'recycler.recycled': (e) => (e.outputs.length > 0 ? at('smelted', e.x, e.z, -3) : null),
  'generator.fire': (e) => at('generatorFire', e.x, e.z),
};

/** Map one event to its cue (null = silent). */
export function cueFor<K extends keyof SimEventMap>(type: K, payload: SimEventMap[K], map: EventCueMap = EVENT_CUES): SoundCue | null {
  const fn = map[type] as CueFn<K> | undefined;
  return fn ? fn(payload) : null;
}

/** Default bus levels in dB (music is unused for now). */
export const BUS_DEFAULT_DB: Record<BusId | 'master', number> = {
  master: -3,
  sfx: -2,
  ui: -4,
  ambient: -14,
  music: -10,
};
