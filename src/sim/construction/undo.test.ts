import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Game } from '../../game/game';
import { BASIC_BUILDINGS, makeTestGame, placeBuilt, send, steps, unlock } from '../../game/testing';
import { initRapier } from '../physics/rapier';
import { Site } from './construction';
import { hasComponent } from '../ecs/world';

beforeAll(async () => {
  await initRapier();
});

const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

describe('build.undo', () => {
  it('unmarks exactly the given marks and skips stale ones', () => {
    const g = makeTestGame();
    unlock(g, BASIC_BUILDINGS);
    games.push(g);
    const c = g.construction;
    const a = placeBuilt(g, 'storage_crate', 22, 22);
    const b = placeBuilt(g, 'storage_crate', 25, 22);
    send(g, 'build.deconstruct', { x0: 22, y0: 22, x1: 22, y1: 22 });
    steps(g, 1);
    // What a second drag newly marks (the UI records this preview before sending).
    const hits = c.previewArea(21, 21, 25, 22, false);
    expect(hits.some((h) => h.kind === 'building' && h.eid === a)).toBe(false);
    send(g, 'build.deconstruct', { x0: 21, y0: 21, x1: 25, y1: 22 });
    steps(g, 1);
    expect(c.isBuildingMarked(b)).toBe(true);
    const tileHits = hits.filter((h) => h.kind === 'tile');
    expect(tileHits.length).toBeGreaterThan(0);
    send(g, 'build.undo', {
      buildings: hits.filter((h) => h.kind === 'building').map((h) => ({ eid: h.eid, x: h.x, y: h.y })),
      tiles: tileHits.map((h) => [h.x, h.y] as [number, number]),
      sites: [],
    });
    steps(g, 1);
    expect(c.isBuildingMarked(b)).toBe(false);
    expect(c.isBuildingMarked(a)).toBe(true); // marked by the earlier action
    for (const t of tileHits) expect(c.isTileMarked(g.station.grid.index(t.x, t.y))).toBe(false);
    // A recycled / wrong eid on that tile is ignored.
    send(g, 'build.undo', { buildings: [{ eid: a + 1000, x: 22, y: 22 }], tiles: [], sites: [] });
    steps(g, 1);
    expect(c.isBuildingMarked(a)).toBe(true);
  });

  it('cancels blueprints placed by the action', () => {
    const g = makeTestGame();
    unlock(g, BASIC_BUILDINGS);
    games.push(g);
    const c = g.construction;
    send(g, 'build.placeMany', { building: 'platform', tiles: [[20, 24], [19, 24]] });
    steps(g, 1);
    const s1 = c.siteAt(g.station.grid.index(20, 24));
    expect(s1).toBeGreaterThanOrEqual(0);
    send(g, 'build.undo', { buildings: [], tiles: [], sites: [{ x: 20, y: 24, building: 'platform' }, { x: 19, y: 24, building: 'platform' }, { x: 5, y: 5, building: 'platform' }] });
    steps(g, 1);
    expect(hasComponent(g.sim.world, s1, Site)).toBe(false);
    expect(c.sites().length).toBe(0);
  });
});
