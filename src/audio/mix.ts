/**
 * Pure mixing helpers: dB <-> gain, slider mapping, simple 2D spatialisation, and the voice
 * limiter (max concurrent voices + cooldown per sound). No Howler/DOM here, so it tests headless.
 */

export function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

export function gainToDb(gain: number): number {
  return gain <= 0 ? -Infinity : 20 * Math.log10(gain);
}

/** Settings slider (0..1) -> linear gain: squared, so the audible change spreads over the travel. */
export function sliderToGain(s: number): number {
  const c = Math.max(0, Math.min(1, s));
  return c * c;
}

/** Inverse of sliderToGain, for turning a default dB level into a slider position. */
export function dbToSlider(db: number): number {
  return Math.sqrt(Math.min(1, dbToGain(db)));
}

export interface Spatial {
  gain: number;
  pan: number;
}

/**
 * Attenuation and pan for a world sound. `dist` = distance from the camera's view centre on the
 * play plane, `viewRadius` = roughly half the visible ground extent, `ndcX` = the sound's screen x
 * in normalized device coords (-1 left .. 1 right, beyond for off-screen).
 * Full level inside ~60% of the view, fading to silence at 2.5 view radii.
 */
export function spatialize(dist: number, viewRadius: number, ndcX: number): Spatial {
  const r = Math.max(1, viewRadius);
  const inner = 0.6 * r;
  const outer = 2.5 * r;
  const t = dist <= inner ? 0 : Math.min(1, (dist - inner) / (outer - inner));
  const gain = (1 - t) * (1 - t);
  const pan = Math.max(-1, Math.min(1, ndcX * 0.75));
  return { gain, pan };
}

export interface VoiceRule {
  maxVoices?: number;
  cooldownMs?: number;
}

/**
 * Per-sound voice limiting. A voice is counted from its start until `now + durationMs`; when a
 * sound already has `maxVoices` live voices, or started less than `cooldownMs` ago, new starts are
 * refused. So 30 drones finishing at once produce a few voices, not 30.
 */
export class VoiceLimiter {
  private readonly voices = new Map<string, number[]>();
  private readonly lastStart = new Map<string, number>();

  /** Ask to start a voice of `id` at time `now` (ms). Returns true (and records it) if allowed. */
  request(id: string, now: number, rule: VoiceRule, durationMs: number): boolean {
    const last = this.lastStart.get(id);
    if (rule.cooldownMs && last !== undefined && now - last < rule.cooldownMs) return false;
    let live = this.voices.get(id);
    if (live) {
      live = live.filter((end) => end > now);
      this.voices.set(id, live);
    } else {
      live = [];
      this.voices.set(id, live);
    }
    if (rule.maxVoices !== undefined && live.length >= rule.maxVoices) return false;
    live.push(now + Math.max(1, durationMs));
    this.lastStart.set(id, now);
    return true;
  }

  /** Live voices of `id` at time `now`. */
  active(id: string, now: number): number {
    return (this.voices.get(id) ?? []).filter((end) => end > now).length;
  }

  /** Forget every voice (e.g. after stopping all world sounds on pause). */
  clear(filter?: (id: string) => boolean): void {
    for (const id of this.voices.keys()) if (!filter || filter(id)) this.voices.delete(id);
  }
}

/** Bus volume sliders (settings panel) run in dB over this range; the bottom stop is silence. The top is
 * full volume: Howler ignores gains above 1, so a slider past 0 dB would do nothing. */
export const BUS_DB_MIN = -40;
export const BUS_DB_MAX = 0;

/** Clamp a slider dB value to the slider range (non-finite = silence). */
export function clampBusDb(db: number): number {
  if (!Number.isFinite(db)) return BUS_DB_MIN;
  return Math.max(BUS_DB_MIN, Math.min(BUS_DB_MAX, db));
}

/** Bus slider dB -> linear gain; the bottom of the range is off (0), not merely quiet. */
export function busDbToGain(db: number): number {
  const d = clampBusDb(db);
  return d <= BUS_DB_MIN ? 0 : dbToGain(d);
}

/** Slider label: "-12 dB", "0 dB", "off". */
export function formatDb(db: number): string {
  const d = Math.round(clampBusDb(db));
  if (d <= BUS_DB_MIN) return 'off';
  return `${d < 0 ? '−' : ''}${Math.abs(d)} dB`;
}

/** Old 0..1 slider settings (squared gain) -> dB, for migrating saved levels. */
export function legacySliderToDb(s: number): number {
  return clampBusDb(gainToDb(sliderToGain(s)));
}

/**
 * The station hum follows the Core's power (T107). `powered`: the Core's network makes or stores
 * power; `brownout`: it is shedding load. Returns the hum's extra level (dB; -Infinity = out) and
 * playback rate (a sagging hum runs slow).
 */
export function humForPower(powered: boolean, brownout: boolean): { db: number; rate: number } {
  if (!powered) return { db: -Infinity, rate: 0.55 };
  if (brownout) return { db: -9, rate: 0.86 };
  return { db: 0, rate: 1 };
}

/** Low-pass cutoff (Hz) on the effects / ambience buses: wide open, muffled while a breach vents. */
export function muffleCutoff(breach: number): number {
  const k = Math.max(0, Math.min(1, breach));
  // Exponential sweep 20 kHz -> 650 Hz.
  return 20000 * Math.pow(650 / 20000, k);
}
