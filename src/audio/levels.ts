/**
 * The audio settings store (bus levels, mute): loads, changes and persists them. Shared by the
 * in-game audio, its slider panel and the settings screen, so they work with or without a game.
 */
import { clampBusDb } from './mix';
import { BUS_KEYS, defaultSettings, parseSettings, type AudioSettings, type BusKey } from './settings';

const STORAGE_KEY = 'jev.audio.v2';
/** Older settings (0..1 sliders), migrated to dB on first load. */
const LEGACY_KEY = 'jev.audio.v1';

/** Least time between two samples while a slider moves (ms). */
const SAMPLE_MS = 180;

function load(): AudioSettings {
  try {
    return parseSettings(localStorage.getItem(STORAGE_KEY), localStorage.getItem(LEGACY_KEY));
  } catch {
    return defaultSettings(); // storage unavailable
  }
}

export class AudioLevels {
  /** Edit through the methods, or call `changed()` after writing to it directly. */
  readonly settings: AudioSettings = load();
  private readonly listeners = new Set<() => void>();
  private readonly samplers = new Set<(bus: BusKey) => void>();
  private sampledAt = -Infinity;

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** A slider is being moved: whichever audio is running plays something at the new level. */
  onSample(fn: (bus: BusKey) => void): () => void {
    this.samplers.add(fn);
    return () => this.samplers.delete(fn);
  }

  sample(bus: BusKey): void {
    const now = performance.now();
    if (now - this.sampledAt < SAMPLE_MS) return;
    this.sampledAt = now;
    for (const fn of this.samplers) fn(bus);
  }

  setBusDb(bus: BusKey, db: number): void {
    this.settings[bus] = clampBusDb(db);
    this.changed();
  }

  setMuted(muted: boolean): void {
    this.settings.muted = muted;
    this.changed();
  }

  toggleMute(): void {
    this.setMuted(!this.settings.muted);
  }

  /** Back to the default levels (mute unchanged). */
  resetLevels(): void {
    const d = defaultSettings();
    for (const k of BUS_KEYS) this.settings[k] = d[k];
    this.changed();
  }

  /** Save and tell listeners. */
  changed(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.settings));
    } catch {
      // ignore
    }
    for (const fn of this.listeners) fn();
  }
}
