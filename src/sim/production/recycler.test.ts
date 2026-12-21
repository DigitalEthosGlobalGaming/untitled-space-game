import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Game } from '../../game/game';
import { floorRect, giveCore, makeTestGame, placeBuilt, send, steps, unlock } from '../../game/testing';
import { loadSnapshot, parseSnapshot, serializeSnapshot, snapshotSim } from '../../save/serializer';
import { getBox } from '../inventory/inventory';
import { initRapier } from '../physics/rapier';

beforeAll(async () => {
  await initRapier();
});

const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

function game(seed: string | number = 'recycler'): Game {
  const g = makeTestGame({ seed });
  games.push(g);
  return g;
}

/** A recycler just south of the starter airlock (inside the Core's power reach). */
function recycler(g: Game): number {
  floorRect(g, 23, 27, 23, 27);
  unlock(g, ['recycler']);
  const eid = placeBuilt(g, 'recycler', 22, 28);
  g.sim.step(); // power sync
  return eid;
}

/** Recycle `units` gears delivered from the Core; returns the scrap events' outputs in order. */
function recycleRun(seed: string | number, units: number): { scrap: number; rolls: number[] } {
  const g = game(seed);
  const r = recycler(g);
  g.drones.spawnDrone();
  giveCore(g, 'gear', units);
  const rolls: number[] = [];
  g.sim.events.on('recycler.recycled', (e) => void rolls.push(e.outputs.reduce((n, o) => n + o.qty, 0)));
  send(g, 'recycler.setItem', { building: r, item: 'gear' });
  steps(g, 4000, () => rolls.length >= units);
  return { scrap: rolls.reduce((a, b) => a + b, 0), rolls };
}

describe('recycler (T109)', () => {
  it('a new recycler is off at priority 0; setItem validates', () => {
    const g = game();
    const r = recycler(g);
    const info = g.production.machineInfo(r)!;
    expect(info.kind).toBe('recycler');
    expect(info.accept).toBe('none');
    expect(info.status).toBe('off');
    expect(info.priority).toBe(0);
    expect(getBox(g.sim.world, r, 'input')!.caps).toEqual({});
    send(g, 'recycler.setItem', { building: r, item: 'scrap_plate' });
    send(g, 'recycler.setItem', { building: r, item: 'nope' });
    send(g, 'recycler.setItem', { building: g.coreEid, item: 'gear' });
    send(g, 'recycler.setPriority', { building: r, priority: 42 });
    g.sim.step();
    expect(g.sim.commandResults.map((c) => c.error)).toEqual(["'scrap_plate' can't be recycled", "unknown item 'nope'", 'not a recycler', undefined]);
    expect(g.production.machineInfo(r)!.priority).toBe(10);
    expect(g.production.recyclableItems()).not.toContain('scrap_plate');
  });

  it('requests its item, drones deliver it, and it yields scrap by chance, deterministically by seed', () => {
    const a = recycleRun('rec-a', 6);
    const b = recycleRun('rec-a', 6);
    expect(a).toEqual(b);
    expect(a.rolls).toHaveLength(6);
    for (const n of a.rolls) expect([0, 1]).toContain(n);
    // Over a few seeds both outcomes of the 50% roll show up.
    const all = [1, 2, 3].flatMap((s) => recycleRun(s, 4).rolls);
    expect(all.some((n) => n === 1)).toBe(true);
    expect(all.some((n) => n === 0)).toBe(true);
  });

  it('consumes one unit per processTime while powered, scrap goes to its output', () => {
    const g = game();
    const r = recycler(g);
    send(g, 'recycler.setItem', { building: r, item: 'wire' });
    g.sim.step();
    expect(getBox(g.sim.world, r, 'input')!.caps).toEqual({ wire: 4 });
    getBox(g.sim.world, r, 'input')!.items.wire = 3;
    steps(g, 20); // 1 s of 2
    const info = g.production.machineInfo(r)!;
    expect(info.status).toBe('working');
    expect(info.current).toBe('wire');
    expect(info.duration).toBe(2);
    expect(info.progress).toBeGreaterThan(0.4);
    expect(info.progress).toBeLessThan(0.6);
    steps(g, 3 * 40);
    expect(getBox(g.sim.world, r, 'input')!.items.wire ?? 0).toBe(0);
    expect(Object.keys(getBox(g.sim.world, r, 'output')!.items).every((i) => i === 'scrap_plate')).toBe(true);
  });

  it('changing the item moves delivered units of the old one to the output', () => {
    const g = game();
    const r = recycler(g);
    send(g, 'recycler.setItem', { building: r, item: 'wire' });
    g.sim.step();
    getBox(g.sim.world, r, 'input')!.items.wire = 3;
    send(g, 'recycler.setItem', { building: r, item: 'none' });
    g.sim.step();
    expect(getBox(g.sim.world, r, 'input')!.items).toEqual({});
    expect(getBox(g.sim.world, r, 'output')!.items.wire).toBe(3);
    expect(g.production.machineInfo(r)!.status).toBe('off');
  });

  it('selected item, priority, progress and contents survive a save round-trip', () => {
    const g = game();
    const r = recycler(g);
    send(g, 'recycler.setItem', { building: r, item: 'gear' });
    send(g, 'recycler.setPriority', { building: r, priority: 4 });
    g.sim.step();
    getBox(g.sim.world, r, 'input')!.items.gear = 3;
    steps(g, 70);
    const before = g.production.machineInfo(r)!;
    expect(before.accept).toBe('gear');
    expect(before.priority).toBe(4);
    const h = game();
    loadSnapshot(h.sim, parseSnapshot(serializeSnapshot(snapshotSim(g.sim))));
    expect(h.production.machineInfo(r)).toEqual(before);
    steps(g, 40);
    steps(h, 40);
    expect(h.production.machineInfo(r)).toEqual(g.production.machineInfo(r));
    expect(getBox(h.sim.world, r, 'output')).toEqual(getBox(g.sim.world, r, 'output'));
  });
});
