/**
 * Autosave to IndexedDB every 60 s; load the autosave on startup. A save that does not
 * round-trip cleanly (any load warning or error) is skipped rather than half-loaded.
 *
 * Stress mode (`?stress=1` or `?stress=<size>`): a generated stress station instead of the
 * autosave; it autosaves to its own slot so the real game is never overwritten.
 * `?stress=saved` resumes that slot.
 */
import { Game } from '../game/game';
import type { GameOptions } from '../game/config';
import { AUTOSAVE_SLOT, SaveStore } from '../save/store';
import { loadSnapshot, snapshotSim, type SaveSnapshot } from '../save/serializer';
import { buildStressStation, clampStressSize, STRESS_DEFAULT_SIZE, stressGameOptions } from '../game/stress';

export const STRESS_SLOT = 'stress';

/** Stress station size from the URL (`?stress=1` = default size, `?stress=96` = 96), or null. */
export function stressSizeFromUrl(search: string): number | null {
  const v = new URLSearchParams(search).get('stress');
  if (v === null || v === '0' || v === 'false' || v === 'saved') return null;
  const n = Number(v);
  return n > 1 ? clampStressSize(n) : STRESS_DEFAULT_SIZE;
}

/** `?stress=saved`: resume the stress station's own autosave slot. */
export function stressSavedFromUrl(search: string): boolean {
  return new URLSearchParams(search).get('stress') === 'saved';
}

/** Grid size a snapshot was saved with (stress saves use bigger grids). */
function savedGridSize(snap: SaveSnapshot): number | undefined {
  const st = snap.sections.station as { grid?: { width?: number } } | undefined;
  return st?.grid?.width;
}

export const AUTOSAVE_INTERVAL_MS = 60_000;

export class SaveManager {
  private readonly store = new SaveStore('jev-saves');
  private timer: number | null = null;
  private available = true;
  private slot = AUTOSAVE_SLOT;

  async open(): Promise<void> {
    try {
      await this.store.open();
    } catch (e) {
      console.warn('saves unavailable (IndexedDB failed to open)', e);
      this.available = false;
    }
  }

  /** Build the game: from the autosave if it loads cleanly, otherwise a fresh one. */
  async loadOrNew(opts: GameOptions, slot = AUTOSAVE_SLOT): Promise<{ game: Game; loaded: boolean }> {
    this.slot = slot;
    if (this.available) {
      try {
        const snap = await this.store.load(slot);
        if (snap) {
          const gridSize = savedGridSize(snap);
          const game = await Game.create(gridSize ? { ...opts, config: { ...opts.config, gridSize } } : opts);
          game.newGame();
          try {
            const warnings = loadSnapshot(game.sim, snap, { allowVersionMismatch: false });
            if (warnings.length === 0) return { game, loaded: true };
            console.warn('autosave skipped (did not load cleanly):', warnings);
          } catch (e) {
            console.warn('autosave skipped (load failed):', e);
          }
          game.dispose();
        }
      } catch (e) {
        console.warn('autosave unreadable', e);
      }
    }
    const game = await Game.create(opts);
    game.newGame();
    return { game, loaded: false };
  }

  /** A fresh stress station (generated, deterministic per size); autosaves to its own slot. */
  async newStress(size: number, opts: GameOptions): Promise<{ game: Game; loaded: boolean }> {
    this.slot = STRESS_SLOT;
    const t0 = performance.now();
    const game = await Game.create(stressGameOptions(size, { ...opts, seed: `stress-${size}` }));
    game.newGame();
    const rep = buildStressStation(game, { size });
    console.info(`[stress] generated in ${(performance.now() - t0).toFixed(0)} ms`, rep);
    return { game, loaded: false };
  }

  start(game: Game): void {
    if (!this.available || this.timer !== null) return;
    this.timer = window.setInterval(() => void this.save(game), AUTOSAVE_INTERVAL_MS);
  }

  async save(game: Game): Promise<void> {
    if (!this.available) return;
    try {
      const snap = snapshotSim(game.sim);
      if (this.slot === AUTOSAVE_SLOT) await this.store.autosave(snap);
      else await this.store.save(this.slot, snap, 'Stress station');
    } catch (e) {
      console.warn('autosave failed', e);
    }
  }

  /** Delete the autosave (debug wipe). */
  async wipe(): Promise<void> {
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
    if (this.available) await this.store.delete(this.slot);
  }
}
