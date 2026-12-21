/**
 * Test helpers for Game-level tests (not used by the app). Call `await initRapier()` once in a
 * `beforeAll` before creating games.
 */
import { makeCommand, type Command, type CommandPayloads, type CommandType } from '../net/commands';
import { TileKind } from '../sim/grid/tileGrid';
import { addCapped, bump, getBox } from '../sim/inventory/inventory';
import type { GameOptions } from './config';
import { Game } from './game';

/** Quiet, deterministic game: no ambient stream, no storyteller, no parent tests, unlimited think budget. */
export function makeTestGame(opts: Partial<GameOptions> = {}): Game {
  const g = new Game({
    seed: 'test',
    ...opts,
    stream: { spawnRate: 0, ...opts.stream },
    storyteller: { firstWreck: [1e9, 1e9], ...opts.storyteller },
    parent: { enabled: false, ...opts.parent },
    think: { budgetMs: Infinity, ...opts.think },
    drones: { startingDrones: 0, ...opts.drones },
  });
  g.newGame();
  return g;
}

/**
 * Unlock buildings for a test by completing the research node(s) that unlock them (a new game
 * has nothing constructible). Applies those nodes' modifiers too, as in play.
 */
export function unlock(g: Game, buildings: readonly string[]): void {
  for (const id of buildings) {
    if (g.sim.isBuildingUnlocked(id)) continue;
    const node = g.sim.registry.research.all().find((d) => d.unlocks.buildings?.includes(id));
    if (!node) throw new Error(`no research node unlocks '${id}'`);
    g.sim.completeResearch(node.id);
  }
}

/** The basic palette most construction / logistics tests need. */
export const BASIC_BUILDINGS = ['platform', 'wall', 'door', 'storage_crate', 'collector'] as const;

/** Complete every research node (all unlocks and modifiers). */
export function unlockAll(g: Game): void {
  for (const d of g.sim.registry.research.all()) g.sim.completeResearch(d.id);
}

export function steps(g: Game, n: number, until?: () => boolean): number {
  for (let i = 0; i < n; i++) {
    g.sim.step();
    if (until?.()) return i + 1;
  }
  return n;
}

export function send<K extends CommandType>(g: Game, type: K, data: CommandPayloads[K]): void {
  g.sim.enqueue(makeCommand(type, data, 'p1', g.sim.tick) as Command);
}

/** Put items in the Core output, ignoring caps (test setup). */
export function giveCore(g: Game, item: string, qty: number): void {
  const out = getBox(g.sim.world, g.coreEid, 'output')!;
  bump(out.items, item, qty);
}

/** Put items in the Core output, respecting caps. */
export function giveCoreCapped(g: Game, item: string, qty: number): number {
  return addCapped(getBox(g.sim.world, g.coreEid, 'output')!, item, qty);
}

/** Lay platform tiles (instantly) on a rect. */
export function floorRect(g: Game, x0: number, y0: number, x1: number, y1: number): void {
  const grid = g.station.grid;
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const i = grid.index(x, y);
      if (grid.kinds[i] === TileKind.Vacuum) grid.setKind(i, TileKind.Floor);
    }
}

/** Spawn a finished building at a tile (platform laid under it if needed). Returns its eid. */
export function placeBuilt(g: Game, defId: string, tx: number, ty: number): number {
  const def = g.buildingDef(defId);
  const { w, h } = def.footprint;
  floorRect(g, tx, ty, tx + w - 1, ty + h - 1);
  const st = g.station;
  const eid = g.sim.spawn('building', defId, st.originX + tx + w / 2, st.originZ + ty + h / 2);
  if (!st.grid.placeBuilding(eid, tx, ty, w, h, def.solid ?? true)) throw new Error(`cannot place ${defId} at ${tx},${ty}`);
  return eid;
}

/** Tile coords of the starter station (6×6 ring at 21..26, Core on 23..24, airlock at (23, 26)). */
export const STATION = { x0: 21, x1: 26, coreX: 23, coreY: 23, airlock: [23, 26] as const };
