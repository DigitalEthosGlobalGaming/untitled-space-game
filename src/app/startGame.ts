/**
 * Everything between "the player picked something" and a running session, without the DOM: the
 * game for a new start, a save slot or a stress station, and who it belongs to (its autosave
 * slot). A save that can't be loaded throws and is left exactly as it was.
 */
import type { GameOptions } from '../game/config';
import { Game } from '../game/game';
import { gameFromSnapshot, type LoadReport } from '../game/loadGame';
import { buildScene, sceneDef, sceneGameOptions } from '../game/scenes';
import { buildStressStation, clampStressSize, STRESS_DEFAULT_SIZE, stressGameOptions } from '../game/stress';
import { makeCommand, type Command } from '../net/commands';
import { HOST_PLAYER_ID } from '../net/protocol';
import type { SaveSnapshot } from '../save/serializer';
import { cleanName, LEGACY_SLOT, newId, nextStationName, STRESS_SLOT, type GameIdentity, type SaveMeta, type SaveStore } from '../save/store';

export interface StartedGame {
  game: Game;
  who: GameIdentity;
  /** A debug test scene: never saved. */
  scene?: string;
  /** How the load went; undefined for a fresh game. */
  report?: LoadReport;
}

const STRESS_WHO: GameIdentity = { gameId: STRESS_SLOT, name: 'Stress station' };

function options(seed: string): GameOptions {
  return { seed, now: () => performance.now() };
}

export async function startNew(saves: SaveStore): Promise<StartedGame> {
  const who = { gameId: newId(), name: nextStationName(await saves.list()) };
  const game = await Game.create(options(`jev-${who.gameId}`));
  game.newGame();
  return { game, who };
}

export async function startFromSlot(saves: SaveStore, slot: string): Promise<StartedGame> {
  const meta = (await saves.list()).find((m) => m.slot === slot);
  const snapshot = await saves.load(slot);
  if (!meta || !snapshot) throw new Error('save not found');
  const { game, report } = await gameFromSnapshot(snapshot, options('load'));
  dropOthers(game);
  if (report.warnings.length > 0) console.warn(`save '${meta.name}' adapted:`, report.warnings);
  // From here on the game autosaves over its own slot: keep what that would destroy.
  // The pre-T128 autosave is always kept when adapted: it is the one save made without this safety net.
  if (report.lost.length > 0 || (slot === LEGACY_SLOT && report.updated)) await saves.backup(slot);
  await saves.protectAutosave(slot);
  return { game, who: { gameId: meta.gameId, name: meta.name }, report };
}

/** A co-op game's save can hold the beams of players who aren't here: let go of them. */
export function dropOthers(game: Game): void {
  for (const playerId of game.beamHolders())
    if (playerId !== HOST_PLAYER_ID) game.sim.enqueue(makeCommand('player.left', { name: '' }, playerId, game.sim.tick) as Command);
}

/** The identity of a station a guest is playing on: a new game, so nothing of theirs is ever written over. */
export function guestIdentity(hostName: string): GameIdentity {
  return { gameId: newId(), name: cleanName(`${hostName}'s station`, 'Station') };
}

/** Keep the station a guest is playing on as a save of its own. */
export function saveGuestCopy(saves: SaveStore, who: GameIdentity, name: string, snapshot: SaveSnapshot): Promise<SaveMeta> {
  return saves.saveNew(who, name, snapshot);
}

export async function startStress(size: number): Promise<StartedGame> {
  const t0 = performance.now();
  const game = await Game.create(stressGameOptions(size, options(`stress-${size}`)));
  game.newGame();
  const rep = buildStressStation(game, { size });
  console.info(`[stress] generated in ${(performance.now() - t0).toFixed(0)} ms`, rep);
  return { game, who: STRESS_WHO };
}

/** A test scene from the debug panel (T133). */
export async function startScene(id: string): Promise<StartedGame> {
  const def = sceneDef(id);
  if (!def) throw new Error(`no scene '${id}'`);
  const game = await Game.create(sceneGameOptions(def, options(`scene-${id}`)));
  game.newGame();
  buildScene(game, def);
  return { game, who: { gameId: newId(), name: def.name }, scene: id };
}

/**
 * Stress mode from the URL: `?stress=1` (default size) or `?stress=<size>` generates a station,
 * `?stress=saved` resumes its own slot. Null: a normal start.
 */
export function stressFromUrl(search: string): number | 'saved' | null {
  const v = new URLSearchParams(search).get('stress');
  if (v === null || v === '0' || v === 'false') return null;
  if (v === 'saved') return 'saved';
  const n = Number(v);
  return n > 1 ? clampStressSize(n) : STRESS_DEFAULT_SIZE;
}
