/**
 * Player settings (graphics, controls, gameplay), kept in localStorage. Preferences only: the sim
 * and the saves never depend on them. Audio levels have their own store (audio/levels.ts).
 *
 * `parseGameSettings` is pure: versioned, every field validated on its own, so one bad value never
 * loses the rest.
 */
import { parseOverrides, type KeyOverrides } from '../ui/input/bindings';

export const SETTINGS_VERSION = 1;
const STORAGE_KEY = 'jev.settings';
/** Pixel ratio cap from before there was a settings screen. */
const LEGACY_RATIO_KEY = 'jev.pixelRatioCap';

export interface GameSettings {
  graphics: { pixelRatioCap: number; shadows: boolean; bloom: boolean; reduceFlash: boolean };
  controls: { panSpeed: number; edgeScroll: boolean; keys: KeyOverrides };
  gameplay: { autosaveMinutes: number };
}

export const RATIO_CAPS = [0.75, 1, 1.25, 1.5, 2, 3] as const;
export const PAN_SPEED = { min: 0.4, max: 2.5, step: 0.1 } as const;
export const AUTOSAVE_MINUTES = [1, 2, 5, 10] as const;

export const QUALITY_PRESETS = {
  Low: { pixelRatioCap: 1, shadows: false, bloom: false },
  Medium: { pixelRatioCap: 1, shadows: true, bloom: true },
  High: { pixelRatioCap: 1.5, shadows: true, bloom: true },
  Ultra: { pixelRatioCap: 2, shadows: true, bloom: true },
} as const;
export type QualityPreset = keyof typeof QUALITY_PRESETS;

export function defaultGameSettings(): GameSettings {
  return {
    graphics: { ...QUALITY_PRESETS.High, reduceFlash: false },
    controls: { panSpeed: 1, edgeScroll: true, keys: {} },
    gameplay: { autosaveMinutes: 1 },
  };
}

/** The preset the graphics settings match, or null (custom). */
export function presetOf(g: GameSettings['graphics']): QualityPreset | null {
  for (const [name, p] of Object.entries(QUALITY_PRESETS))
    if (p.pixelRatioCap === g.pixelRatioCap && p.shadows === g.shadows && p.bloom === g.bloom) return name as QualityPreset;
  return null;
}

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Raw) : {});
const num = (v: unknown, lo: number, hi: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);

export function parseGameSettings(raw: string | null, legacyRatio: string | null = null): GameSettings {
  const d = defaultGameSettings();
  if (legacyRatio !== null) d.graphics.pixelRatioCap = num(Number(legacyRatio) || NaN, 0.5, 3, d.graphics.pixelRatioCap);
  let src: Raw = {};
  try {
    src = obj(raw === null ? null : JSON.parse(raw));
  } catch {
    // Unreadable: defaults.
  }
  // A newer version may mean other things by the same names.
  if (typeof src.v === 'number' && src.v > SETTINGS_VERSION) return d;
  const g = obj(src.graphics);
  const c = obj(src.controls);
  const p = obj(src.gameplay);
  const minutes = p.autosaveMinutes as (typeof AUTOSAVE_MINUTES)[number];
  return {
    graphics: {
      pixelRatioCap: num(g.pixelRatioCap, 0.5, 3, d.graphics.pixelRatioCap),
      shadows: bool(g.shadows, d.graphics.shadows),
      bloom: bool(g.bloom, d.graphics.bloom),
      reduceFlash: bool(g.reduceFlash, d.graphics.reduceFlash),
    },
    controls: {
      panSpeed: num(c.panSpeed, PAN_SPEED.min, PAN_SPEED.max, d.controls.panSpeed),
      edgeScroll: bool(c.edgeScroll, d.controls.edgeScroll),
      keys: parseOverrides(c.keys),
    },
    gameplay: { autosaveMinutes: AUTOSAVE_MINUTES.includes(minutes) ? minutes : d.gameplay.autosaveMinutes },
  };
}

export function serializeGameSettings(s: GameSettings): string {
  return JSON.stringify({ v: SETTINGS_VERSION, ...s });
}

/** The live settings: change them through `set`; listeners apply them. */
export class SettingsStore {
  private value: GameSettings;
  private readonly listeners = new Set<(s: GameSettings) => void>();
  private readonly storage: Pick<Storage, 'getItem' | 'setItem'> | null;

  constructor(storage: Pick<Storage, 'getItem' | 'setItem'> | null) {
    this.storage = storage;
    let raw: string | null = null;
    let legacy: string | null = null;
    try {
      raw = storage?.getItem(STORAGE_KEY) ?? null;
      legacy = storage?.getItem(LEGACY_RATIO_KEY) ?? null;
    } catch {
      // Storage unavailable: defaults, not kept.
    }
    this.value = parseGameSettings(raw, legacy);
  }

  get current(): Readonly<GameSettings> {
    return this.value;
  }

  set<K extends keyof GameSettings>(section: K, patch: Partial<GameSettings[K]>): void {
    this.value = { ...this.value, [section]: { ...this.value[section], ...patch } };
    try {
      this.storage?.setItem(STORAGE_KEY, serializeGameSettings(this.value));
    } catch {
      // Not kept, still applied.
    }
    for (const fn of this.listeners) fn(this.value);
  }

  /** Runs `fn` now and after every change. Returns the unsubscribe. */
  watch(fn: (s: GameSettings) => void): () => void {
    this.listeners.add(fn);
    fn(this.value);
    return () => this.listeners.delete(fn);
  }
}
