/**
 * Audio settings (T107): bus levels in dB and mute, a UI preference kept in localStorage (not in
 * the save). Pure parsing, so it tests headless.
 */
import { clampBusDb, legacySliderToDb } from './mix';
import { BUS_DEFAULT_DB } from './sounds';

/** Bus levels in dB (BUS_DB_MIN = off) + mute. A UI preference: localStorage, not the save. */
export interface AudioSettings {
  master: number;
  sfx: number;
  ui: number;
  ambient: number;
  music: number;
  muted: boolean;
}

export const BUS_KEYS = ['master', 'music', 'sfx', 'ambient', 'ui'] as const;
/** The buses with a slider. Music has none until the game has music. */
export const SLIDER_KEYS = ['master', 'sfx', 'ambient', 'ui'] as const satisfies readonly BusKey[];
export type BusKey = (typeof BUS_KEYS)[number];

export function defaultSettings(): AudioSettings {
  return { ...BUS_DEFAULT_DB, muted: false };
}

/** Saved settings over the defaults; bad values are dropped, old 0..1 sliders are converted. */
export function parseSettings(raw: string | null, legacy: string | null): AudioSettings {
  const s = defaultSettings();
  try {
    const src = raw ? (JSON.parse(raw) as Partial<AudioSettings>) : legacy ? (JSON.parse(legacy) as Partial<AudioSettings>) : null;
    if (!src) return s;
    for (const k of BUS_KEYS) {
      const v = src[k];
      if (typeof v === 'number' && Number.isFinite(v)) s[k] = raw ? clampBusDb(v) : legacySliderToDb(v);
    }
    if (typeof src.muted === 'boolean') s.muted = src.muted;
  } catch {
    // ignore bad data
  }
  return s;
}

