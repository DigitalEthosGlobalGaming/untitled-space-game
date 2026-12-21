import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { makeCommand } from '../net/commands';
import { initRapier } from '../sim/physics/rapier';
import { TileKind } from '../sim/grid/tileGrid';
import { loadSnapshot, parseSnapshot, serializeSnapshot, snapshotSim } from '../save/serializer';
import { COLLECTOR, Game } from './game';
import { giveCore, placeBuilt } from './testing';

beforeAll(async () => {
  await initRapier();
});

const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

/** Quiet game: no ambient stream, no storyteller unless asked. */
function makeGame(seed = 'game-test', spawnRate = 0): Game {
  const g = new Game({
    seed,
    stream: { spawnRate },
    storyteller: { firstWreck: [1e9, 1e9] },
    drones: { startingDrones: 0 },
    think: { budgetMs: Infinity },
  });
  g.newGame();
  games.push(g);
  return g;
}

function steps(g: Game, n: number, until?: () => boolean): number {
  for (let i = 0; i < n; i++) {
    g.sim.step();
    if (until?.()) return i + 1;
  }
  return n;
}

function aim(g: Game, eid: number, gentle = false) {
  g.sim.enqueue(makeCommand('beam.aim', { target: { x: 0, y: 0 }, entity: eid, gentle }, 'p1', g.sim.tick));
}

describe('Game (salvage slice)', () => {
  it('builds a starter station: walls ring with an airlock, Core 2x2 in the middle', () => {
    const g = makeGame();
    const grid = g.station.grid;
    const kinds = Array.from(grid.kinds);
    expect(kinds.filter((k) => k === TileKind.Wall).length).toBe(19);
    expect(kinds.filter((k) => k === TileKind.Airlock).length).toBe(1);
    expect(g.coreX).toBe(0);
    expect(g.coreZ).toBe(0);
    expect(g.physics.wallRects.length).toBe(20);
    expect(g.coreEmitter()?.mode).toBe('manual');
  });

  it('catching debris puts its loot in the Core inventory and discovers items', () => {
    const g = makeGame();
    const id = g.salvage.field.spawn('hull_chunk', -12, 6, 2.5, 0, 0.3, 0);
    aim(g, id);
    let captured: { quality: string; loot: { item: string; qty: number }[] } | undefined;
    g.sim.events.on('salvage.captured', (e) => (captured = e));
    const t = steps(g, 400, () => captured !== undefined);
    expect(captured).toBeDefined();
    expect(t).toBeLessThan(220);
    for (const l of captured!.loot) {
      expect(g.itemCount(l.item)).toBe(l.qty);
      expect(g.sim.research.isItemDiscovered(l.item)).toBe(true);
    }
    expect(captured!.loot.length).toBeGreaterThan(0);
  });

  it('full-speed pulls arrive rough, gentle pulls arrive clean; volatile only survives gentle', () => {
    const run = (def: string, gentle: boolean) => {
      const g = makeGame('q');
      const id = g.salvage.field.spawn(def, -12, 5, 0, 0, 0, 0);
      aim(g, id, gentle);
      const out: string[] = [];
      g.sim.events.on('salvage.captured', (e) => out.push(e.quality));
      g.sim.events.on('salvage.exploded', () => out.push('boom'));
      steps(g, 800, () => out.length > 0);
      return out[0];
    };
    expect(run('rubble', false)).toBe('rough');
    expect(run('rubble', true)).toBe('clean');
    expect(run('volatile_canister', false)).toBe('boom');
    expect(run('volatile_canister', true)).toBe('clean');
  });

  it('pulled debris stops outside the hull instead of hitting it', () => {
    const g = makeGame();
    let hits = 0;
    g.sim.events.on('salvage.hullHit', () => hits++);
    for (const [x, z] of [[-12, 0], [0, -12], [10, 8]] as const) {
      const id = g.salvage.field.spawn('hull_chunk', x, z, 0, 0, 0, 0);
      aim(g, id);
      let done = false;
      const off = g.sim.events.on('salvage.captured', () => (done = true));
      steps(g, 600, () => done);
      off();
      expect(done).toBe(true);
    }
    expect(hits).toBe(0);
  });

  it('hull hits damage walls; a destroyed wall becomes vacuum and loses its collider', () => {
    const g = makeGame();
    const grid = g.station.grid;
    const tile = grid.index(21, 24); // west wall
    expect(grid.kinds[tile]).toBe(TileKind.Wall);
    let destroyed = 0;
    g.sim.events.on('salvage.hullHit', (e) => e.destroyed && destroyed++);
    for (let i = 0; i < 12 && grid.kinds[tile] === TileKind.Wall; i++) {
      g.salvage.field.spawn('planet_chunk', -9, 0.5, 9, 0, 0, 0);
      steps(g, 40);
    }
    expect(grid.kinds[tile]).toBe(TileKind.Vacuum);
    expect(destroyed).toBeGreaterThan(0);
    expect(g.physics.wallRects.some((r) => r.id === tile)).toBe(false);
  });

  it('a wall edit rebuilds only the wall colliders of its own 16x16 chunk', () => {
    const g = makeGame();
    const grid = g.station.grid;
    const C = g.config.floorChunkSize;
    const cw = Math.ceil(grid.width / C);
    const keyOf = (x: number, y: number) => Math.floor(y / C) * cw + Math.floor(x / C);
    grid.setKind(grid.index(4, 4), TileKind.Wall);
    grid.setKind(grid.index(40, 40), TileKind.Door);
    steps(g, 1);
    const keys = [...new Set(g.physics.wallRects.map((r) => keyOf(r.tx, r.tz)))];
    expect(keys.length).toBe(3);
    const before = new Map(keys.map((k) => [k, g.physics.wallChunkBody(k)]));
    const builds = g.physics.wallChunkBuilds;

    const tile = grid.index(21, 24); // west wall
    grid.setKind(tile, TileKind.Floor);
    steps(g, 1);
    expect(g.physics.wallChunkBuilds).toBe(builds + 1);
    const changed = keys.filter((k) => g.physics.wallChunkBody(k) !== before.get(k));
    expect(changed).toEqual([keyOf(21, 24)]);
    expect(g.physics.wallRects.some((r) => r.id === tile)).toBe(false);

    grid.setKind(tile, TileKind.Wall);
    steps(g, 1);
    expect(g.physics.wallChunkBuilds).toBe(builds + 2);
    expect(g.physics.wallRects.some((r) => r.id === tile)).toBe(true);
    // A non-hull edit rebuilds no wall chunk.
    grid.setKind(grid.index(24, 24), TileKind.Floor);
    steps(g, 1);
    expect(g.physics.wallChunkBuilds).toBe(builds + 2);
  });

  it('caps the Core output: catch loot over the cap is lost (overflow event)', () => {
    const g = new Game({
      seed: 'cap',
      stream: { spawnRate: 0 },
      storyteller: { firstWreck: [1e9, 1e9] },
      drones: { startingDrones: 0 },
      coreCaps: { scrap_plate: 2, '*': 1 },
    });
    games.push(g);
    g.newGame();
    for (const item of ['gear', 'wire', 'circuit', 'data_core']) giveCore(g, item, 1);
    giveCore(g, 'scrap_plate', 1);
    let overflow: { lost: { item: string; qty: number }[] } | undefined;
    let captured: { loot: { item: string; qty: number }[]; lost: { item: string; qty: number }[] } | undefined;
    g.sim.events.on('inventory.overflow', (e) => (overflow = e));
    g.sim.events.on('salvage.captured', (e) => (captured = e));
    const id = g.salvage.field.spawn('hull_chunk', -12, 6, 2.5, 0, 0.3, 0);
    aim(g, id);
    steps(g, 400, () => captured !== undefined);
    expect(captured).toBeDefined();
    // Only one more scrap fits; everything else is lost.
    const kept = captured!.loot.reduce((n, l) => n + l.qty, 0);
    const lost = captured!.lost.reduce((n, l) => n + l.qty, 0);
    expect(kept).toBeLessThanOrEqual(1);
    expect(captured!.loot.every((l) => l.item === 'scrap_plate')).toBe(true);
    expect(lost).toBeGreaterThan(0);
    expect(g.itemCount('scrap_plate')).toBe(1 + kept);
    for (const item of ['gear', 'wire']) expect(g.itemCount(item)).toBe(1);
    expect(overflow?.lost).toEqual(captured!.lost);
  });

  it('a powered collector catches routine debris on its own, and helps the Core beam hold a wreck', () => {
    const g = makeGame();
    // West of the station (world -6.5, -1.5), inside the Core's power radius; collectors reach ~6 tiles.
    const col = placeBuilt(g, COLLECTOR, 17, 22);
    g.sim.step();
    g.sim.step();
    expect(g.power.status(col)).toBe('powered');
    expect(g.salvage.tractor.emitters.filter((e) => e.mode === 'auto')).toHaveLength(1);
    let caught = 0;
    g.sim.events.on('salvage.captured', () => caught++);
    g.salvage.field.spawn('rubble', -11.5, -3.5, 0, 0, 0, 0);
    steps(g, 400, () => caught > 0);
    expect(caught).toBe(1);

    // Wreck: the Core alone strains and snaps...
    const solo = makeGame('solo');
    const w1 = solo.salvage.field.spawn('derelict_wreck', -10, 8, 0, 0, 0, 0);
    aim(solo, w1);
    let broke = false;
    solo.sim.events.on('salvage.beamBroken', (e) => e.reason === 'overload' && (broke = true));
    steps(solo, 200, () => broke);
    expect(broke).toBe(true);

    // ...with the array assisting it holds and lands it (data core guaranteed).
    const w2 = g.salvage.field.spawn('derelict_wreck', -10, -5, 0, 0, 0, 0);
    aim(g, w2, true);
    let wreckLoot: { item: string }[] | undefined;
    g.sim.events.on('salvage.captured', (e) => e.def === 'derelict_wreck' && (wreckLoot = e.loot));
    steps(g, 1200, () => wreckLoot !== undefined);
    expect(wreckLoot?.some((l) => l.item === 'data_core')).toBe(true);
  });

  it('storyteller spawns a wreck within its window', () => {
    const g = new Game({ seed: 's', stream: { spawnRate: 0 }, storyteller: { firstWreck: [100, 200], wreckInterval: [100, 200] } });
    games.push(g);
    g.newGame();
    let wrecks = 0;
    g.sim.events.on('salvage.wreckSpawned', () => wrecks++);
    steps(g, 210);
    expect(wrecks).toBe(1);
  });

  it('save round-trip (incl. physics) restores identical state and continues deterministically', () => {
    const a = makeGame('save', 1.5);
    placeBuilt(a, COLLECTOR, 27, 22);
    steps(a, 200);
    const target = a.salvage.field.list[0]!.id;
    aim(a, target);
    steps(a, 60);

    const json = serializeSnapshot(snapshotSim(a.sim));
    const b = new Game({ seed: 'other', stream: { spawnRate: 0 }, drones: { startingDrones: 0 }, think: { budgetMs: Infinity } });
    games.push(b);
    b.newGame();
    expect(loadSnapshot(b.sim, parseSnapshot(json))).toEqual([]);
    expect(snapshotSim(b.sim)).toEqual(snapshotSim(a.sim));

    for (let i = 0; i < 300; i++) {
      a.sim.step();
      b.sim.step();
    }
    const sa = snapshotSim(a.sim);
    const sb = snapshotSim(b.sim);
    expect(sb.tick).toBe(sa.tick);
    expect(sb.sections.salvage).toEqual(sa.sections.salvage);
    expect(sb.ecs).toEqual(sa.ecs);
    expect((sb.sections.physics as { cur: number[] }).cur).toEqual((sa.sections.physics as { cur: number[] }).cur);
    expect(a.itemCount('scrap_plate') + a.itemCount('wire')).toBeGreaterThan(0);
  });
});
