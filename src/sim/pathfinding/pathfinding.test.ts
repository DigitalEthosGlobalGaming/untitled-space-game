import { describe, expect, it } from 'vitest';
import { TileGrid, TileKind } from '../grid/tileGrid';
import { AStar } from './astar';
import { computeFlowField } from './flowField';
import { Pathfinder } from './pathfinder';
import { PathRequestQueue } from './requestQueue';
import { PathFlags, isWalkable } from './walkability';

/** Deterministic LCG. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function randomGrid(w: number, h: number, wallP: number, seed: number): TileGrid {
  const g = new TileGrid(w, h, TileKind.Floor);
  const r = rng(seed);
  for (let i = 0; i < g.size; i++) if (r() < wallP) g.setKind(i, TileKind.Wall);
  return g;
}

/** Dijkstra reference with identical move rules. */
function dijkstraCost(g: TileGrid, flags: number, start: number, goal: number): number {
  const walk = new Uint8Array(g.size);
  for (let i = 0; i < g.size; i++) walk[i] = isWalkable(g, i, flags) ? 1 : 0;
  return computeFlowField(g, walk, [goal], flags).dist[start];
}

describe('A*', () => {
  it('matches Dijkstra cost on random grids (admissibility)', () => {
    for (let s = 1; s <= 50; s++) {
      const g = randomGrid(24, 24, 0.28, s);
      const r = rng(s * 7);
      const pf = new Pathfinder(g);
      for (let k = 0; k < 4; k++) {
        const a = (r() * g.size) | 0;
        const b = (r() * g.size) | 0;
        if (g.kinds[a] !== TileKind.Floor || g.kinds[b] !== TileKind.Floor) continue;
        const ref = dijkstraCost(g, 0, a, b);
        const p = pf.findPath(a, b);
        expect(p === null).toBe(ref === Infinity);
        expect(p === null ? 0 : Math.abs(p.cost - ref)).toBeLessThan(1e-3);
      }
    }
  });

  it('finds the optimal octile path on an open grid', () => {
    const g = new TileGrid(10, 10, TileKind.Floor);
    const p = new Pathfinder(g).findPath(g.index(0, 0), g.index(6, 3))!;
    expect(p.cost).toBeCloseTo(3 * Math.SQRT2 + 3);
    expect(p.tiles.length).toBe(7);
  });

  it('never cuts corners', () => {
    const g = new TileGrid(3, 3, TileKind.Floor);
    g.setKind(g.index(1, 0), TileKind.Wall);
    const p = new Pathfinder(g).findPath(g.index(0, 0), g.index(2, 1))!;
    // cannot go (0,0)->(1,1) diagonally past the wall at (1,0)
    expect(Array.from(p.tiles)).toEqual([g.index(0, 0), g.index(0, 1), g.index(1, 1), g.index(2, 1)]);
    // every step is a legal move
    const g2 = randomGrid(30, 30, 0.3, 99);
    const pf = new Pathfinder(g2);
    const p2 = pf.findPath(g2.index(0, 0), g2.index(29, 29));
    // Every diagonal step must have both orthogonal neighbours open (no corner cutting).
    const cutCorners: number[] = [];
    const tiles = p2?.tiles ?? [];
    for (let k = 1; k < tiles.length; k++) {
      const a = tiles[k - 1];
      const b = tiles[k];
      const dx = (b % 30) - (a % 30);
      const dy = ((b / 30) | 0) - ((a / 30) | 0);
      if (dx !== 0 && dy !== 0 && (g2.kinds[a + dx] !== TileKind.Floor || g2.kinds[a + dy * 30] !== TileKind.Floor))
        cutCorners.push(a);
    }
    expect(cutCorners).toEqual([]);
  });

  it('respects walls, vacuum, doors and airlock flags', () => {
    const g = new TileGrid(7, 3, TileKind.Floor);
    for (let y = 0; y < 3; y++) g.setKind(g.index(3, y), TileKind.Wall);
    const pf = new Pathfinder(g);
    const a = g.index(0, 1);
    const b = g.index(6, 1);
    expect(pf.findPath(a, b)).toBeNull();
    g.setKind(g.index(3, 1), TileKind.Door); // closed
    expect(pf.findPath(a, b)).not.toBeNull();
    expect(pf.findPath(a, b, PathFlags.NoDoors)).toBeNull();
    g.setDoorOpen(g.index(3, 1), true);
    expect(pf.findPath(a, b, PathFlags.NoDoors)).not.toBeNull();
    g.setKind(g.index(3, 1), TileKind.Airlock);
    expect(pf.findPath(a, b)).not.toBeNull();
    expect(pf.findPath(a, b, PathFlags.NoAirlocks)).toBeNull();
    g.setKind(g.index(3, 1), TileKind.Vacuum);
    expect(pf.findPath(a, b)).toBeNull();
    expect(pf.findPath(a, b, PathFlags.CanUseVacuum)).not.toBeNull();
  });

  it('allows goals inside solid buildings but not walking through them', () => {
    const g = new TileGrid(5, 1, TileKind.Floor);
    g.placeBuilding(1, 2, 0, 1, 1);
    const pf = new Pathfinder(g);
    expect(pf.findPath(0, 2)!.tiles.length).toBe(3);
    expect(pf.findPath(0, 4)).toBeNull();
    expect(pf.findPath(0, 4, PathFlags.IgnoreBuildings)).not.toBeNull();
  });

  it('invalidates cached paths when the grid changes', () => {
    const g = new TileGrid(10, 10, TileKind.Floor);
    const pf = new Pathfinder(g);
    const a = g.index(0, 5);
    const b = g.index(9, 5);
    const p1 = pf.findPath(a, b)!;
    expect(pf.findPath(a, b)).toBe(p1); // cache hit
    expect(pf.stats.hits).toBe(1);
    // unrelated far-away change keeps the entry
    g.setKind(g.index(9, 0), TileKind.Wall);
    expect(pf.findPath(a, b)).toBe(p1);
    // door toggling doesn't affect default robots
    g.setKind(g.index(0, 0), TileKind.Door);
    pf.findPath(a, b);
    // wall on the path invalidates
    for (let y = 0; y < 10; y++) if (y !== 9) g.setKind(g.index(5, y), TileKind.Wall);
    const p2 = pf.findPath(a, b)!;
    expect(p2).not.toBe(p1);
    expect(p2.cost).toBeGreaterThan(p1.cost);
    for (const t of p2.tiles) expect(g.kinds[t]).not.toBe(TileKind.Wall);
    // failures are cached then invalidated when a gap opens
    g.setKind(g.index(5, 9), TileKind.Wall);
    expect(pf.findPath(a, b)).toBeNull();
    g.setKind(g.index(5, 0), TileKind.Floor);
    expect(pf.findPath(a, b)).not.toBeNull();
  });

  it('flow field agrees with A* costs and invalidates on change', () => {
    const g = randomGrid(40, 40, 0.25, 5);
    const goal = g.index(20, 20);
    g.setKind(goal, TileKind.Floor);
    const pf = new Pathfinder(g);
    const ff = pf.getFlowField([goal]);
    expect(pf.getFlowField([goal])).toBe(ff);
    const r = rng(3);
    for (let k = 0; k < 20; k++) {
      const s = (r() * g.size) | 0;
      if (g.kinds[s] !== TileKind.Floor) continue;
      const p = pf.findPath(s, goal);
      expect(ff.reachable(s)).toBe(p !== null);
      const flowPath = ff.pathFrom(s);
      expect(p === null ? 0 : Math.abs(ff.dist[s] - p.cost)).toBeLessThan(1e-3);
      expect(flowPath === null ? goal : flowPath[flowPath.length - 1]).toBe(goal);
    }
    g.setKind(g.index(21, 20), g.kinds[g.index(21, 20)] === TileKind.Wall ? TileKind.Floor : TileKind.Wall);
    expect(pf.getFlowField([goal])).not.toBe(ff);
  });

  it('request queue respects per-tick cap, dedupes by requester and honours a budget', () => {
    const g = new TileGrid(20, 20, TileKind.Floor);
    const pf = new Pathfinder(g);
    const q = new PathRequestQueue(pf, { maxPerTick: 3 });
    for (let i = 0; i < 5; i++) q.request({ requesterId: i, start: 0, goal: 10 + i });
    q.request({ requesterId: 0, start: 0, goal: 399 }); // replaces, keeps position
    const r1 = q.process();
    expect(r1.map((r) => r.requesterId)).toEqual([0, 1, 2]);
    expect(r1[0].goal).toBe(399);
    expect(q.size).toBe(2);
    expect(q.process()).toHaveLength(2);

    let clock = 0;
    const qb = new PathRequestQueue(pf, { maxPerTick: 100, budgetMs: 5, now: () => (clock += 3) });
    for (let i = 0; i < 10; i++) qb.request({ requesterId: i, start: 0, goal: 100 + i });
    expect(qb.process().length).toBe(2); // t0=3, check 6 (<5? no: 3 elapsed) → 2nd, check 9 → stop
  });
});

describe('pathfinding perf', () => {
  it('200×200 maze, 300 paths', () => {
    // Maze-ish: wall lines every 4 tiles with random gaps, plus scattered blocks.
    const W = 200;
    const g = new TileGrid(W, W, TileKind.Floor);
    const r = rng(42);
    for (let x = 4; x < W; x += 4)
      for (let y = 0; y < W; y++) if (r() > 0.06) g.setKind(g.index(x, y), TileKind.Wall);
    for (let y = 6; y < W; y += 6)
      for (let x = 0; x < W; x++) if (g.kinds[g.index(x, y)] === TileKind.Floor && r() > 0.5) g.setKind(g.index(x, y), TileKind.Wall);
    const pf = new Pathfinder(g);
    const astar = new AStar(W, W);
    const pairs: [number, number][] = [];
    while (pairs.length < 300) {
      const a = (r() * g.size) | 0;
      const b = (r() * g.size) | 0;
      if (g.kinds[a] === TileKind.Floor && g.kinds[b] === TileKind.Floor) pairs.push([a, b]);
    }
    const walk = pf.walk.get(0);
    let found = 0;
    let expanded = 0;
    const t0 = performance.now();
    for (const [a, b] of pairs) {
      if (astar.findPath(g, walk, a, b)) found++;
      expanded += astar.lastExpanded;
    }
    const t1 = performance.now();
    for (const [a, b] of pairs) pf.findPath(a, b);
    const t2 = performance.now();
    for (const [a, b] of pairs) pf.findPath(a, b);
    const t3 = performance.now();
    const ffGoal = pairs.find(([a, b]) => pf.findPath(a, b) !== null)![1];
    const ffT0 = performance.now();
    const ff = pf.getFlowField([ffGoal]);
    let reach = 0;
    for (let i = 0; i < g.size; i++) if (ff.reachable(i)) reach++;
    const ffT = performance.now() - ffT0;
    console.log(
      `[perf] 200x200 maze: 300 A* in ${(t1 - t0).toFixed(1)}ms (${((t1 - t0) / 300).toFixed(2)}ms/path, ` +
        `${found} found, avg ${(expanded / 300) | 0} expansions); via cache miss ${(t2 - t1).toFixed(1)}ms; ` +
        `cache hit ${(t3 - t2).toFixed(2)}ms; flow field ${ffT.toFixed(1)}ms (${reach} tiles reached)`,
    );
    expect(found).toBeGreaterThan(200);
    expect(t1 - t0).toBeLessThan(10000); // very loose: only catches pathological regressions
  }, 30_000); // timing varies with machine load; the bound above is the real check
});
