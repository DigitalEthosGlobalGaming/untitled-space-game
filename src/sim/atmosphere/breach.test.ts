import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { SimEventMap } from '../../core/events';
import type { Game } from '../../game/game';
import { floorRect, makeTestGame, send, steps } from '../../game/testing';
import { loadSnapshot, parseSnapshot, serializeSnapshot, snapshotSim } from '../../save/serializer';
import { Battery, Position } from '../ecs/components';
import { store } from '../ecs/world';
import { TileKind } from '../grid/tileGrid';
import { dropPile } from '../logistics/piles';
import { initRapier } from '../physics/rapier';

beforeAll(async () => {
  await initRapier();
});

const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

function game(seed = 'breach'): Game {
  const g = makeTestGame({ seed });
  games.push(g);
  return g;
}

/** Collect events of one type as they are delivered. */
function collect<K extends keyof SimEventMap & string>(g: Game, type: K): SimEventMap[K][] {
  const out: SimEventMap[K][] = [];
  g.sim.events.on(type, (p) => void out.push(p));
  return out;
}

/** Starter room interior tile (22, 22) is beside the west wall (21, 22). */
const WEST_WALL = [21, 22] as const;

function starterRoomPressure(g: Game): number {
  const grid = g.station.grid;
  return g.station.atmosphere.pressureAt(grid.index(22, 22));
}

/** Pull a debris piece to the Core with the beam until it is caught. */
function beamIn(g: Game, debris: number, maxTicks = 1200): boolean {
  send(g, 'beam.aim', { target: { x: 0, y: 0 }, entity: debris });
  let caught = false;
  const off = g.sim.events.on('salvage.captured', (e) => void (e.eid === debris && (caught = true)));
  steps(g, maxTicks, () => caught);
  off();
  return caught;
}

describe('breaches (T102)', () => {
  it('a drone in a breached room slides to the hole and is ejected as a lost drone; catching it restores it', () => {
    const g = game();
    const drone = g.drones.spawnDrone();
    const grid = g.station.grid;
    expect(g.drones.tileOf(drone)).toBe(grid.index(22, 22));
    store(g.sim.world, Battery).charge[drone] = 63;
    const breaches = collect(g, 'atmo.breach');
    const ejected = collect(g, 'drone.ejected');
    const recovered = collect(g, 'drone.recovered');

    g.sim.step(); // the room is seen sealed and pressurised (indoor)
    grid.setKind(grid.index(...WEST_WALL), TileKind.Vacuum); // hull destroyed
    steps(g, 60, () => ejected.length > 0);
    expect(breaches.length).toBe(1);
    expect(breaches[0]!.tile).toBe(grid.index(...WEST_WALL));
    expect(ejected.length).toBe(1);
    expect(ejected[0]!.eid).toBe(drone);
    expect(g.drones.droneCount).toBe(0);
    const debris = ejected[0]!.debris;
    expect(g.salvage.field.get(debris)?.def.id).toBe('lost_drone');
    const rec = g.breach.ejectaOf(debris);
    expect(rec?.kind).toBe('drone');
    const charge = rec?.kind === 'drone' ? rec.charge : 0;
    expect(charge).toBeGreaterThan(60); // it kept its charge (it may have topped up at the Core first)
    expect(charge).toBeLessThan(100);

    expect(beamIn(g, debris)).toBe(true);
    steps(g, 3, () => recovered.length > 0);
    expect(recovered.length).toBe(1);
    expect(g.drones.droneCount).toBe(1);
    expect(store(g.sim.world, Battery).charge[recovered[0]!.eid]).toBeCloseTo(charge, 3);
    expect(g.breach.ejectaList()).toEqual([]);
    // The room vented; rebuilding the wall seals it.
    grid.setKind(grid.index(...WEST_WALL), TileKind.Wall);
    const sealed = collect(g, 'atmo.sealed');
    steps(g, 3);
    expect(sealed.length).toBe(1);
    expect(g.breach.breaches()).toEqual([]);
  });

  it('a sealed room does not push: drones and piles stay put', () => {
    const g = game();
    const st = g.station;
    const pos = store(g.sim.world, Position);
    const pile = dropPile(g.sim, st.grid.index(22, 25), st.tileCenterX(22), st.tileCenterZ(25), [{ item: 'wire', qty: 2 }]);
    steps(g, 40);
    expect([pos.x[pile], pos.y[pile]]).toEqual([st.tileCenterX(22), st.tileCenterZ(25)]);
    g.sim.despawn(pile);
    // An idle drone (nothing to do, full battery beside the Core) stays where it is.
    const drone = g.drones.spawnDrone();
    const before = [pos.x[drone], pos.y[drone]];
    steps(g, 40);
    expect([pos.x[drone], pos.y[drone]]).toEqual(before);
    expect(g.breach.breaches()).toEqual([]);
    expect(starterRoomPressure(g)).toBeCloseTo(1, 2);
    expect(g.breach.ejectaList()).toEqual([]);
  });

  it('a pile near the breach is ejected as cargo; catching it returns its items to the Core', () => {
    const g = game();
    const grid = g.station.grid;
    const st = g.station;
    dropPile(g.sim, grid.index(22, 25), st.tileCenterX(22), st.tileCenterZ(25), [{ item: 'wire', qty: 3 }]);
    const ejected = collect(g, 'pile.ejected');
    const recovered = collect(g, 'cargo.recovered');
    g.sim.step();
    grid.setKind(grid.index(21, 25), TileKind.Vacuum);
    steps(g, 60, () => ejected.length > 0);
    expect(ejected.length).toBe(1);
    expect(ejected[0]!.items).toEqual([{ item: 'wire', qty: 3 }]);
    const debris = ejected[0]!.debris;
    expect(g.salvage.field.get(debris)?.def.id).toBe('ejected_cargo');
    const wireBefore = g.itemCount('wire');
    expect(beamIn(g, debris)).toBe(true);
    steps(g, 3, () => recovered.length > 0);
    expect(recovered[0]!.items).toEqual([{ item: 'wire', qty: 3 }]);
    expect(g.itemCount('wire')).toBe(wireBefore + 3);
  });

  it('a drone far from the hole is pushed but the room empties before it reaches it', () => {
    const g = game();
    const grid = g.station.grid;
    // A long room: the starter room plus a corridor east, breached at the far end.
    floorRect(g, 27, 22, 40, 22);
    for (let x = 27; x <= 40; x++) {
      grid.setKind(grid.index(x, 21), TileKind.Wall);
      grid.setKind(grid.index(x, 23), TileKind.Wall);
    }
    grid.setKind(grid.index(26, 22), TileKind.Floor); // opening in the east wall
    grid.setKind(grid.index(41, 22), TileKind.Wall);
    g.station.rooms.update();
    g.station.atmosphere.fillRoom(g.station.rooms.roomId[grid.index(22, 22)]!, 1);
    const drone = g.drones.spawnDrone();
    const ejected = collect(g, 'drone.ejected');
    g.sim.step();
    grid.setKind(grid.index(41, 22), TileKind.Vacuum);
    steps(g, 200);
    expect(ejected.length).toBe(0);
    expect(g.drones.droneCount).toBe(1);
    expect(g.drones.tileOf(drone)).toBeGreaterThanOrEqual(0);
  });

  it('breach tracking and ejecta survive a save round-trip', () => {
    const g = game();
    g.drones.spawnDrone();
    const grid = g.station.grid;
    const ejected = collect(g, 'drone.ejected');
    g.sim.step();
    grid.setKind(grid.index(...WEST_WALL), TileKind.Vacuum);
    steps(g, 60, () => ejected.length > 0);
    const debris = ejected[0]!.debris;
    const snap = serializeSnapshot(snapshotSim(g.sim));
    const h = game();
    loadSnapshot(h.sim, parseSnapshot(snap));
    expect(h.breach.ejectaOf(debris)).toEqual(g.breach.ejectaOf(debris));
    h.sim.step();
    expect(h.breach.breaches().map((b) => b.tile)).toEqual([grid.index(...WEST_WALL)]);
  });
});
