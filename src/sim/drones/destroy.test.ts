import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Game } from '../../game/game';
import { BASIC_BUILDINGS, giveCore, makeTestGame, placeBuilt, send, steps, unlock } from '../../game/testing';
import { exists, queryEntities } from '../ecs/world';
import { getBox, total } from '../inventory/inventory';
import { Pile } from '../logistics/piles';
import { initRapier } from '../physics/rapier';

beforeAll(async () => {
  await initRapier();
});

const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

function game(drones = 1): Game {
  const g = makeTestGame({ drones: { startingDrones: drones } });
  unlock(g, BASIC_BUILDINGS);
  games.push(g);
  return g;
}

/** Units of an item across every box and pile, plus drone cargo. */
function everywhere(g: Game, item: string): number {
  let n = 0;
  for (const t of g.logistics.networkTotals()) if (t.item === item) n += t.total;
  for (const d of g.drones.drones()) {
    const c = g.drones.mind(d)?.carry;
    if (c?.item === item) n += c.qty;
  }
  return n;
}

describe('drone.destroy', () => {
  it('removes the drone at once, no refund; the count drops and the cap stays', () => {
    const g = game(2);
    const [a, b] = Array.from(g.drones.drones());
    const cap = g.drones.capacity();
    const scrap = g.itemCount('scrap_plate');
    const fired: number[] = [];
    g.sim.events.on('drone.destroyed', (e) => fired.push(e.eid));
    send(g, 'drone.destroy', { drone: a! });
    g.sim.step();
    expect(g.sim.commandResults.every((r) => r.ok)).toBe(true);
    expect(exists(g.sim.world, a!)).toBe(false);
    expect(g.drones.droneCount).toBe(1);
    expect(Array.from(g.drones.drones())).toEqual([b]);
    expect(g.drones.capacity()).toBe(cap);
    expect(g.itemCount('scrap_plate')).toBe(scrap);
    expect(fired).toEqual([a]);
    // A building (or a gone drone) is not a drone.
    send(g, 'drone.destroy', { drone: g.coreEid });
    send(g, 'drone.destroy', { drone: a! });
    g.sim.step();
    expect(g.sim.commandResults.map((r) => r.ok)).toEqual([false, false]);
    expect(exists(g.sim.world, g.coreEid)).toBe(true);
  });

  it('a hauling drone releases its job and reservations; its cargo is dropped, nothing duplicated', () => {
    const g = game(1);
    const drone = g.drones.drones()[0]!;
    giveCore(g, 'scrap_plate', 6);
    const crate = placeBuilt(g, 'storage_crate', 22, 22);
    send(g, 'storage.configure', { entity: crate, filter: 'scrap_plate', priority: 5 });
    const before = everywhere(g, 'scrap_plate');
    steps(g, 400, () => (g.drones.mind(drone)?.carry?.qty ?? 0) > 0);
    expect(g.drones.mind(drone)?.carry?.item).toBe('scrap_plate');
    expect(g.logistics.size).toBeGreaterThan(0);

    send(g, 'drone.destroy', { drone });
    g.sim.step();
    expect(g.drones.droneCount).toBe(0);
    expect(g.logistics.size).toBe(0);
    const core = getBox(g.sim.world, g.coreEid, 'output')!;
    const store = getBox(g.sim.world, crate, 'storage')!;
    expect(total(core.out)).toBe(0);
    expect(total(store.in)).toBe(0);
    // The cargo lies in a pile where the drone stood: same total as before.
    expect(queryEntities(g.sim.world, [Pile]).length).toBe(1);
    expect(everywhere(g, 'scrap_plate')).toBe(before);
    steps(g, 20);
    expect(everywhere(g, 'scrap_plate')).toBe(before);
  });

  it('a new drone can still be ordered after the last one is destroyed', () => {
    const g = game(1);
    send(g, 'drone.destroy', { drone: g.drones.drones()[0]! });
    g.sim.step();
    expect(g.drones.droneCount).toBe(0);
    for (const c of g.drones.robot.buildCost) giveCore(g, c.item, c.qty);
    send(g, 'core.buildDrone', {});
    steps(g, 40, () => g.drones.droneCount > 0);
    expect(g.drones.droneCount).toBe(1);
  });
});
