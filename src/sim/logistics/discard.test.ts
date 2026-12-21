import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Game } from '../../game/game';
import { BASIC_BUILDINGS, makeTestGame, placeBuilt, send, steps, unlock } from '../../game/testing';
import { bump, getBox, total } from '../inventory/inventory';
import { initRapier } from '../physics/rapier';
import { dropPile } from './piles';

beforeAll(async () => {
  await initRapier();
});

const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

function game(drones = 0): Game {
  const g = makeTestGame({ drones: { startingDrones: drones } });
  unlock(g, BASIC_BUILDINGS);
  games.push(g);
  return g;
}

describe('inventory.discard', () => {
  it('empties one stack of a building box, no refund; other stacks stay', () => {
    const g = game();
    const crate = placeBuilt(g, 'storage_crate', 22, 22);
    const box = getBox(g.sim.world, crate, 'storage')!;
    bump(box.items, 'scrap_plate', 7);
    const fired: number[] = [];
    g.sim.events.on('inventory.discarded', (e) => fired.push(e.qty));
    send(g, 'inventory.discard', { building: crate, box: 'storage', item: 'scrap_plate' });
    g.sim.step();
    expect(g.sim.commandResults[0]?.ok).toBe(true);
    expect(box.items.scrap_plate).toBeUndefined();
    expect(fired).toEqual([7]);

    // The Core's output: only the named item goes.
    const core = getBox(g.sim.world, g.coreEid, 'output')!;
    bump(core.items, 'wire', 3);
    bump(core.items, 'gear', 2);
    send(g, 'inventory.discard', { building: g.coreEid, box: 'output', item: 'wire' });
    g.sim.step();
    expect(core.items.wire).toBeUndefined();
    expect(core.items.gear).toBe(2);
  });

  it('rejects empty stacks, missing boxes and non-buildings', () => {
    const g = game();
    const crate = placeBuilt(g, 'storage_crate', 22, 22);
    const pile = dropPile(g.sim, g.station.grid.index(22, 25), 0, 0, [{ item: 'wire', qty: 2 }]);
    send(g, 'inventory.discard', { building: crate, box: 'storage', item: 'gear' });
    send(g, 'inventory.discard', { building: crate, box: 'input', item: 'gear' });
    send(g, 'inventory.discard', { building: pile, box: 'output', item: 'wire' });
    g.sim.step();
    expect(g.sim.commandResults.map((r) => r.ok)).toEqual([false, false, false]);
    expect(getBox(g.sim.world, pile, 'output')!.items.wire).toBe(2);
  });

  it('a drone on its way to pick up the stack drops the job: no phantom haul, nothing duplicated', () => {
    const g = game(1);
    const drone = g.drones.drones()[0]!;
    // A crate set to accept nothing evicts its scrap: the Core takes it (a dump job).
    const crate = placeBuilt(g, 'storage_crate', 22, 22);
    const box = getBox(g.sim.world, crate, 'storage')!;
    bump(box.items, 'scrap_plate', 10);
    const coreBefore = g.itemCount('scrap_plate');
    steps(g, 200, () => g.logistics.list().some((j) => j.from === crate));
    const job = g.logistics.list().find((j) => j.from === crate)!;
    expect(job.stage).toBe('pickup');
    expect(box.out.scrap_plate).toBeGreaterThan(0);

    send(g, 'inventory.discard', { building: crate, box: 'storage', item: 'scrap_plate' });
    g.sim.step();
    expect(g.sim.commandResults[0]?.ok).toBe(true);
    // Cancelled before pickup: the reservation is gone with the stack, the drone carries nothing.
    expect(g.logistics.get(job.id)).toBeUndefined();
    expect(total(box.items)).toBe(0);
    expect(total(box.out)).toBe(0);
    const carried = g.drones.mind(drone)?.carry?.qty ?? 0;
    expect(carried).toBe(0);

    steps(g, 300);
    expect(total(box.items)).toBe(0);
    expect(g.itemCount('scrap_plate')).toBe(coreBefore);
    expect(g.logistics.size).toBe(0);
    expect(g.drones.mind(drone)?.carry ?? null).toBeNull();
  });

  it('a drone already carrying part of the stack delivers just that part', () => {
    const g = game(1);
    const drone = g.drones.drones()[0]!;
    const crate = placeBuilt(g, 'storage_crate', 22, 22);
    const box = getBox(g.sim.world, crate, 'storage')!;
    bump(box.items, 'scrap_plate', 40);
    const coreBefore = g.itemCount('scrap_plate');
    steps(g, 400, () => (g.drones.mind(drone)?.carry?.qty ?? 0) > 0);
    const carried = g.drones.mind(drone)!.carry!.qty;
    expect(carried).toBeGreaterThan(0);
    expect(carried).toBeLessThan(40);
    send(g, 'inventory.discard', { building: crate, box: 'storage', item: 'scrap_plate' });
    steps(g, 300);
    expect(total(box.items)).toBe(0);
    expect(g.itemCount('scrap_plate')).toBe(coreBefore + carried);
  });
});
