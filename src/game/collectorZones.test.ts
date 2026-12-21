import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadSnapshot, parseSnapshot, serializeSnapshot, snapshotSim } from '../save/serializer';
import { initRapier } from '../sim/physics/rapier';
import { total } from '../sim/inventory/inventory';
import { shapeRadius } from '../sim/salvage/types';
import { COLLECTOR, type Game } from './game';
import { makeTestGame, placeBuilt, send, steps } from './testing';

beforeAll(async () => {
  await initRapier();
});

const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

function game(seed = 'collector-zones'): Game {
  const g = makeTestGame({ seed });
  games.push(g);
  return g;
}

/** Debris that stays put unless a beam moves it (no stream drift). */
function still(g: Game, def: string, x: number, z: number): number {
  return g.salvage.field.spawn(def, x, z, 0, 0, 0, g.sim.tick, 0, 0, 0);
}

type Captured = { eid: number; x: number; z: number; catcher?: number; loot: { item: string; qty: number }[] };
function watchCaptures(g: Game): Captured[] {
  const out: Captured[] = [];
  g.sim.events.on('salvage.captured', (e) => out.push(e));
  return out;
}

/** A powered collector west of the station at world (-6.5, -1.5), inside the Core's power radius. */
function withCollector(g: Game, tx = 17, ty = 22): number {
  const col = placeBuilt(g, COLLECTOR, tx, ty);
  steps(g, 2);
  expect(g.collectorPowered(col)).toBe(true);
  return col;
}

describe('collector catch zones (T33)', () => {
  it('a collector pulls debris into its own catch zone; the catch lands in its own hold', () => {
    const g = game();
    const col = withCollector(g);
    const [zone] = g.collectorZones();
    expect(zone).toEqual({ eid: col, x: -6.5, z: -1.5, range: 7, catchRadius: g.config.collectorCatchRadius, powered: true });

    const caps = watchCaptures(g);
    const id = still(g, 'rubble', -11.5, -3.5); // ~5.4 tiles out
    const r = shapeRadius(g.salvage.field.get(id)!.def.shape);
    const coreBefore = g.itemCount('scrap_plate') + g.itemCount('wire') + g.itemCount('gear');
    steps(g, 400, () => caps.length > 0);
    expect(caps).toHaveLength(1);
    expect(caps[0]!.eid).toBe(id);
    expect(caps[0]!.catcher).toBe(col);
    // Caught on first contact: the piece's edge touches the zone, its centre may still be outside.
    const dist = Math.hypot(caps[0]!.x - zone!.x, caps[0]!.z - zone!.z);
    expect(dist).toBeLessThanOrEqual(zone!.catchRadius + r + 1e-6);
    expect(dist).toBeGreaterThan(zone!.catchRadius - 0.5);
    const hold = g.collectorHold(col);
    expect(total(hold.items)).toBeGreaterThan(0);
    expect(total(hold.items)).toBe(caps[0]!.loot.reduce((n, l) => n + l.qty, 0));
    expect(g.itemCount('scrap_plate') + g.itemCount('wire') + g.itemCount('gear')).toBe(coreBefore);
  });

  it('a drone empties the collector hold into the network', () => {
    const g = makeTestGame({ seed: 'collector-haul', drones: { startingDrones: 1 } });
    games.push(g);
    const col = withCollector(g, 22, 22); // inside the starter room, where a drone can walk to it
    const hold = g.collectorHold(col);
    hold.items['wire'] = 4;
    const before = g.itemCount('wire');
    steps(g, 1200, () => g.itemCount('wire') === before + 4);
    expect(total(hold.items)).toBe(0);
    expect(g.itemCount('wire')).toBe(before + 4);
  });

  it('catches anything that enters the zone at once, even fast; a nearly full hold overfills, then stops', () => {
    const g = game();
    const col = withCollector(g);
    const zone = g.collectorZones()[0]!;
    const hold = g.collectorHold(col);
    hold.items['wire'] = g.config.collectorStorage - 1; // room for 1
    const caps = watchCaptures(g);
    // Fired straight through the zone at 6 tiles/s: far above the Core's capture speed.
    const id = g.salvage.field.spawn('hull_chunk', zone.x - 1, zone.z - 5, 0, 6, 0, g.sim.tick, 0, 0, 0); // loot is 2+ items
    steps(g, 40, () => caps.length > 0);
    expect(caps).toHaveLength(1);
    expect(caps[0]!.eid).toBe(id);
    expect(caps[0]!.catcher).toBe(col);
    const got = caps[0]!.loot.reduce((n, l) => n + l.qty, 0);
    expect(got).toBeGreaterThan(1);
    expect(total(hold.items)).toBe(g.config.collectorStorage - 1 + got); // over capacity, nothing lost
    steps(g, 2);
    expect(g.collectorZones()[0]!.powered).toBe(false); // full now: zone off
  });

  it('a collector beside the Core still catches pieces approaching through the Core ring (B2)', () => {
    const g = game();
    const col = withCollector(g, 22, 22); // (-1.5, -1.5): its zone overlaps the Core's catch ring
    const caps = watchCaptures(g);
    // From outside the hull, through the Core's ring, moving (so the Core's slow-catch rule
    // doesn't take it first).
    const id = g.salvage.field.spawn('rubble', -1.5, -6.5, 0, 2, 0, g.sim.tick, 0, 0, 0);
    steps(g, 300, () => caps.length > 0);
    expect(caps).toHaveLength(1);
    expect(caps[0]!.eid).toBe(id);
    expect(caps[0]!.catcher).toBe(col);
  });

  it('only one collector pulls a piece at a time', () => {
    const g = game();
    withCollector(g, 17, 22); // (-6.5, -1.5)
    withCollector(g, 17, 20); // (-6.5, -3.5)
    const id = still(g, 'rubble', -11.5, -2.5); // in range of both
    steps(g, 40, () => g.salvage.tractor.locks.has(id));
    expect(g.salvage.tractor.locks.has(id)).toBe(true);
    let most = 0;
    for (let i = 0; i < 20; i++) {
      g.sim.step();
      most = Math.max(most, g.salvage.tractor.locks.get(id)?.emitterIds.length ?? 0);
    }
    expect(most).toBe(1);
  });

  it('a full collector stops pulling and catching until its hold has room', () => {
    const g = game();
    const col = withCollector(g);
    const hold = g.collectorHold(col);
    expect(hold.capacity).toBe(g.config.collectorStorage);
    hold.items['scrap_plate'] = g.config.collectorStorage;
    const caps = watchCaptures(g);
    const id = still(g, 'rubble', -11.5, -3.5);
    steps(g, 200);
    expect(g.salvage.tractor.locks.has(id)).toBe(false);
    expect(caps).toHaveLength(0);
    expect(g.collectorZones()[0]!.powered).toBe(false); // zone off while full

    hold.items['scrap_plate'] = 0;
    steps(g, 400, () => caps.length > 0);
    expect(caps).toHaveLength(1);
    expect(caps[0]!.catcher).toBe(col);
  });

  it('a collector ignores debris beyond its beam range', () => {
    const g = game();
    withCollector(g);
    const caps = watchCaptures(g);
    const id = still(g, 'rubble', -15, -1.5); // 8.5 tiles out (range 7)
    steps(g, 200);
    expect(g.salvage.tractor.locks.has(id)).toBe(false);
    expect(caps).toHaveLength(0);
  });

  it('an unpowered collector zone is reported and catches nothing', () => {
    const g = game();
    const col = withCollector(g);
    // Move the collector out of the Core's power radius.
    const far = placeBuilt(g, COLLECTOR, 5, 22);
    steps(g, 2);
    const zones = g.collectorZones();
    expect(zones.map((z) => z.eid)).toEqual([col, far].toSorted((a, b) => a - b));
    expect(zones.find((z) => z.eid === far)!.powered).toBe(false);
    const caps = watchCaptures(g);
    still(g, 'rubble', -18.5, -1.5); // inside the unpowered zone, already slow
    steps(g, 20);
    expect(caps).toHaveLength(0);
  });
});

describe('player grabs go to the nearest collector when it is closer than the Core (T35)', () => {
  it('far debris is pulled into the nearest powered collector zone; survives save/load', () => {
    const g = game();
    const near = withCollector(g, 17, 22); // (-6.5, -1.5)
    withCollector(g, 22, 17); // (-1.5, -6.5): farther from the piece
    const caps = watchCaptures(g);
    let redirected: { eid: number; collector: number } | undefined;
    g.sim.events.on('salvage.redirected', (e) => (redirected = e));
    // 10 tiles from the nearest built tile, ~16.6 from the Core (inside its beam range).
    const id = still(g, 'rubble', -16.5, -1.5);
    send(g, 'beam.aim', { target: { x: -16.5, y: -1.5 }, entity: id });
    g.sim.step();
    expect(redirected).toEqual({ eid: id, collector: near, playerId: 'p1' });
    expect(g.coreRedirect).toBe(near);
    expect(g.coreEmitter()!.targets).toEqual([id]);
    expect(g.coreEmitter()!.hopperX).toBe(-6.5);

    steps(g, 20);
    const b = game('other');
    expect(loadSnapshot(b.sim, parseSnapshot(serializeSnapshot(snapshotSim(g.sim))))).toEqual([]);
    // (Salvage only: the station's room list can come back in another order after a load.)
    expect(snapshotSim(b.sim).sections.salvage).toEqual(snapshotSim(g.sim).sections.salvage);
    expect(b.coreRedirect).toBe(near);

    const n = steps(g, 600, () => caps.length > 0);
    expect(caps[0]?.eid).toBe(id);
    expect(caps[0]?.catcher).toBe(near);
    g.sim.step();
    expect(g.coreRedirect).toBe(-1);
    steps(b, n + 1);
    expect(snapshotSim(b.sim).sections.salvage).toEqual(snapshotSim(g.sim).sections.salvage);
  });

  it('debris close to the station goes to a collector when that collector is nearer than the Core', () => {
    const g = game();
    const col = withCollector(g); // (-6.5, -1.5)
    const id = still(g, 'rubble', -9.5, -4.5); // ~4 tiles from the collector, ~10.6 from the Core
    send(g, 'beam.aim', { target: { x: -9.5, y: -4.5 }, entity: id });
    g.sim.step();
    expect(g.coreRedirect).toBe(col);
  });

  it('the Core beam does not send a piece to a collector already pulling one', () => {
    const g = game();
    withCollector(g); // (-6.5, -1.5)
    const own = still(g, 'rubble', -11.5, -1.5);
    steps(g, 20, () => g.salvage.tractor.locks.has(own));
    expect(g.salvage.tractor.locks.get(own)?.emitterIds).toHaveLength(1);
    const id = still(g, 'rubble', -9.5, -6.5); // nearer that collector than the Core
    send(g, 'beam.aim', { target: { x: -9.5, y: -6.5 }, entity: id });
    g.sim.step();
    expect(g.coreRedirect).toBe(-1);
  });

  it('debris nearer the Core than any collector goes to the Core', () => {
    const g = game();
    withCollector(g);
    const caps = watchCaptures(g);
    const id = still(g, 'rubble', 2.5, -10.5); // ~10.8 from the Core, ~12.7 from the collector
    send(g, 'beam.aim', { target: { x: 2.5, y: -10.5 }, entity: id });
    g.sim.step();
    expect(g.coreRedirect).toBe(-1);
    steps(g, 600, () => caps.length > 0);
    expect(caps[0]?.catcher).toBe(g.coreEid);
  });

  it('with no powered collector, far debris falls back to the Core beam', () => {
    const g = game();
    const caps = watchCaptures(g);
    const id = still(g, 'rubble', -16.5, -1.5);
    send(g, 'beam.aim', { target: { x: -16.5, y: -1.5 }, entity: id });
    g.sim.step();
    expect(g.coreRedirect).toBe(-1);
    expect(g.coreEmitter()!.targets).toEqual([id]);
    steps(g, 600, () => caps.length > 0);
    expect(caps[0]?.catcher).toBe(g.coreEid);
  });
});

describe('a collector pulls one piece at a time', () => {
  /** Pieces pulled toward this collector's zone: its own beam's, plus the Core's while redirected to it. */
  function pulling(g: Game, col: number): number {
    const em = g.salvage.tractor.getEmitter(g.emitterByEid.get(col)!)!;
    return em.targets.length + (g.coreRedirect === col ? g.coreEmitter()!.targets.length : 0);
  }

  it.each([false, true])('never more than one, with several pieces in range and a Core redirect (all research: %s)', (research) => {
    const g = game(`one-at-a-time-${research}`);
    if (research) for (const d of g.sim.registry.research.all()) g.sim.completeResearch(d.id);
    const col = withCollector(g);
    for (const [x, z] of [[-11.5, -3.5], [-11.5, 0.5], [-10.5, -5.5], [-9.5, 2.5], [-12.5, -1.5]] as const) still(g, 'rubble', x, z);
    let most = 0;
    let redirected = false;
    for (let i = 0; i < 600; i++) {
      // Once the collector is idle, the player grabs a far piece that gets redirected to it.
      if (!redirected && pulling(g, col) === 0 && i > 0) {
        const far = still(g, 'rubble', -16.5, -1.5);
        send(g, 'beam.aim', { target: { x: -16.5, y: -1.5 }, entity: far });
        redirected = true;
      }
      g.sim.step();
      most = Math.max(most, pulling(g, col));
      // Hold room never runs out in this test.
      g.collectorHold(col).items = {};
    }
    expect(redirected).toBe(true);
    expect(most).toBe(1);
  });
});
