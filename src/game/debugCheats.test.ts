/** Debug panel cheats that go out as commands: build for free (T132) and the station level (T138). */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { TileKind } from '../sim/grid/tileGrid';
import { initRapier } from '../sim/physics/rapier';
import type { Game } from './game';
import { makeTestGame, send, steps, unlockAll } from './testing';

beforeAll(async () => {
  await initRapier();
});

const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

function game(): Game {
  const g = makeTestGame();
  games.push(g);
  unlockAll(g);
  return g;
}

describe('build for free', () => {
  it('finishes what is placed at once, without a drone or items, until it is turned off', () => {
    const g = game();
    const { grid } = g.station;
    send(g, 'debug.freeBuild', { on: true });
    // A chain of platforms, furthest first, then a building on them.
    const tiles: [number, number][] = [];
    for (let y = 31; y >= 27; y--) for (const x of [23, 24]) tiles.push([x, y]);
    send(g, 'build.placeMany', { building: 'platform', tiles });
    send(g, 'build.place', { building: 'smelter', x: 23, y: 30, rotation: 0 });
    steps(g, 1);
    expect(tiles.every(([x, y]) => grid.kinds[grid.index(x, y)] === TileKind.Floor)).toBe(true);
    expect(g.sim.defOf(grid.buildingAt[grid.index(23, 30)]!)?.id).toBe('smelter');
    expect(g.construction.sites().length).toBe(0);

    send(g, 'debug.freeBuild', { on: false });
    send(g, 'build.place', { building: 'storage_crate', x: 23, y: 28, rotation: 0 });
    steps(g, 20);
    expect(g.construction.sites().length).toBe(1);
  });
});

describe('station level', () => {
  it('goes up and down within its range', () => {
    const g = game();
    for (const [level, shown] of [
      [8, 8],
      [3, 3],
      [0, 1],
    ] as const) {
      send(g, 'debug.setLevel', { level });
      steps(g, 1);
      expect(g.progress.level).toBe(shown);
    }
  });
});
