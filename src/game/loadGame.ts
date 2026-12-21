/**
 * Build a Game from a snapshot of any age (T128). Older saves load tolerantly: sections they
 * don't have start at their defaults, content that no longer exists is dropped, and the result is
 * tried out on a throwaway copy before the player gets it. If that fails the call throws and the
 * caller keeps the save untouched.
 */
import { sanitizeSnapshot } from '../save/sanitize';
import { loadSnapshot, SAVE_FORMAT, type SaveSnapshot } from '../save/serializer';
import { GAME_CONFIG, type GameOptions } from './config';
import { Game } from './game';

export interface LoadReport {
  /** The save came from other content or an older build and was adapted. */
  updated: boolean;
  /** Something the player had is gone: content ids and reset sections. */
  lost: string[];
  /** Technical details, for the console. */
  warnings: string[];
}

/** Ticks the adapted save must survive on a copy. */
const TRIAL_TICKS = 40;

/** Grid size a snapshot was saved with (stress saves use bigger grids). */
export function savedGridSize(snap: SaveSnapshot): number | undefined {
  return (snap.sections.station as { grid?: { width?: number } } | undefined)?.grid?.width;
}

/** Stream and tuning numbers for a save: new fields get today's values; changed content takes them all. */
function currentNumbers(game: Game, snap: SaveSnapshot): void {
  type Numbers = { sim?: { stream?: object; tuning?: object } };
  const now = (game.sim.getSections().get('salvage')!.save() as Numbers).sim!;
  const sim = (snap.sections.salvage as Numbers | undefined)?.sim;
  if (!sim) return;
  const retuned = snap.contentVersion !== game.sim.registry.version && savedGridSize(snap) === GAME_CONFIG.gridSize;
  sim.stream = { ...sim.stream, ...now.stream, ...(retuned ? {} : sim.stream) };
  sim.tuning = { ...sim.tuning, ...now.tuning, ...(retuned ? {} : sim.tuning) };
}

async function load(source: SaveSnapshot, opts: GameOptions): Promise<{ game: Game; report: LoadReport }> {
  if (source.format !== SAVE_FORMAT) throw new Error(`save format ${source.format} is not supported`);
  const gridSize = savedGridSize(source);
  const game = await Game.create(gridSize ? { ...opts, config: { ...opts.config, gridSize } } : opts);
  try {
    game.newGame();
    const { snapshot, dropped, removed } = sanitizeSnapshot(source, game.sim.registry, game.sim.components);
    currentNumbers(game, snapshot);
    const warnings = loadSnapshot(game.sim, snapshot, { tolerant: true });
    // Dropped debris still has a body in the physics snapshot.
    for (const eid of removed) game.physics.remove(eid);
    const reset = warnings.map((w) => /^section '(\w+)' reset/.exec(w)?.[1]).filter((id) => id !== undefined);
    if (dropped.length > 0) warnings.push(`unknown content dropped: ${dropped.join(', ')}`);
    return { game, report: { updated: warnings.length > 0, lost: [...dropped, ...reset], warnings } };
  } catch (e) {
    game.dispose();
    throw e;
  }
}

/** Throws when the snapshot can't be loaded. `opts` are the ones for a new game. */
export async function gameFromSnapshot(snap: SaveSnapshot, opts: GameOptions): Promise<{ game: Game; report: LoadReport }> {
  const loaded = await load(snap, opts);
  if (loaded.report.updated) {
    try {
      const { game: trial } = await load(snap, opts);
      try {
        if (trial.sim.paused) trial.sim.enqueue({ type: 'game.resume', playerId: 'trial', tick: 0, data: {} });
        for (let i = 0; i < TRIAL_TICKS; i++) trial.sim.step();
      } finally {
        trial.dispose();
      }
    } catch (e) {
      loaded.game.dispose();
      throw e;
    }
  }
  return loaded;
}
