/**
 * Autosave to IndexedDB every 60 s; load the autosave on startup. A save that does not
 * round-trip cleanly (any load warning or error) is skipped rather than half-loaded.
 */
import { Game } from '../game/game';
import type { GameOptions } from '../game/config';
import { AUTOSAVE_SLOT, SaveStore } from '../save/store';
import { loadSnapshot, snapshotSim } from '../save/serializer';

export const AUTOSAVE_INTERVAL_MS = 60_000;

export class SaveManager {
  private readonly store = new SaveStore('jev-saves');
  private timer: number | null = null;
  private available = true;

  async open(): Promise<void> {
    try {
      await this.store.open();
    } catch (e) {
      console.warn('saves unavailable (IndexedDB failed to open)', e);
      this.available = false;
    }
  }

  /** Build the game: from the autosave if it loads cleanly, otherwise a fresh one. */
  async loadOrNew(opts: GameOptions): Promise<{ game: Game; loaded: boolean }> {
    if (this.available) {
      try {
        const snap = await this.store.load(AUTOSAVE_SLOT);
        if (snap) {
          const game = await Game.create(opts);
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

  start(game: Game): void {
    if (!this.available || this.timer !== null) return;
    this.timer = window.setInterval(() => void this.save(game), AUTOSAVE_INTERVAL_MS);
  }

  async save(game: Game): Promise<void> {
    if (!this.available) return;
    try {
      await this.store.autosave(snapshotSim(game.sim));
    } catch (e) {
      console.warn('autosave failed', e);
    }
  }

  /** Delete the autosave (debug wipe). */
  async wipe(): Promise<void> {
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
    if (this.available) await this.store.delete(AUTOSAVE_SLOT);
  }
}
