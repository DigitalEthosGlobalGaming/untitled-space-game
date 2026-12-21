import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadSnapshot, parseSnapshot, serializeSnapshot, snapshotSim } from '../save/serializer';
import { initRapier } from '../sim/physics/rapier';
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

function game(seed = 'tug'): Game {
  const g = makeTestGame({ seed });
  games.push(g);
  return g;
}

/** Debris that stays put unless something moves it. */
function still(g: Game, def: string, x: number, z: number): number {
  return g.salvage.field.spawn(def, x, z, 0, 0, 0, g.sim.tick, 0, 0, 0);
}
const dist = (g: Game, id: number): number => Math.hypot(g.physics.x(id) - g.coreX, g.physics.z(id) - g.coreZ);
const rejections = (g: Game): string[] => {
  const out: string[] = [];
  g.sim.events.on('command.rejected', (e) => out.push(e.reason));
  return out;
};

describe('hand tug (T115)', () => {
  it('one tap yanks a piece a few tiles toward the Core, without a lock', () => {
    const g = game();
    const id = still(g, 'rubble', 0, 15);
    const d0 = dist(g, id);
    send(g, 'beam.tug', { entity: id });
    steps(g, 30);
    const moved = d0 - dist(g, id);
    expect(moved).toBeGreaterThan(2);
    expect(moved).toBeLessThan(5);
    expect(g.salvage.tractor.locks.size).toBe(0);
    expect(g.coreEmitter()!.targets).toEqual([]);
    // The yank is spent: it no longer closes in.
    const rest = dist(g, id);
    steps(g, 40);
    expect(rest - dist(g, id)).toBeLessThan(1);
  });

  it('heavier pieces move less, wrecks barely', () => {
    const moved = (def: string): number => {
      const g = game();
      const id = still(g, def, 0, 15);
      send(g, 'beam.tug', { entity: id });
      steps(g, 40);
      return 15 - dist(g, id);
    };
    const [rubble, hull, planet, wreck] = ['rubble', 'hull_chunk', 'planet_chunk', 'derelict_wreck'].map(moved) as [number, number, number, number];
    expect(rubble).toBeGreaterThan(hull);
    expect(hull).toBeGreaterThan(planet);
    expect(planet).toBeGreaterThan(0.5);
    expect(wreck).toBeGreaterThan(0);
    expect(wreck).toBeLessThan(0.3);
  });

  it('works past the beam range, up to the tug range', () => {
    const g = game();
    const bad = rejections(g);
    const range = g.coreEmitter()!.range;
    const id = still(g, 'rubble', 0, range + 2);
    const far = still(g, 'rubble', 0, -(g.tugRange() + 1));
    send(g, 'beam.aim', { target: { x: 0, y: 0 }, entity: id });
    send(g, 'beam.tug', { entity: far });
    send(g, 'beam.tug', { entity: id });
    steps(g, 20);
    expect(bad).toEqual(['out of range', 'out of range']);
    expect(dist(g, id)).toBeLessThan(range);
  });

  it('has a cooldown per player', () => {
    const g = game();
    const bad = rejections(g);
    const id = still(g, 'rubble', 0, 15);
    send(g, 'beam.tug', { entity: id });
    send(g, 'beam.tug', { entity: id });
    g.sim.enqueue({ type: 'beam.tug', playerId: 'p2', tick: g.sim.tick, data: { entity: id } });
    steps(g, 1);
    expect(bad).toEqual(['beam recharging']);
    steps(g, g.config.tugCooldownTicks);
    expect(g.tugCooldown('p1')).toBe(0);
    send(g, 'beam.tug', { entity: id });
    steps(g, 1);
    expect(bad).toHaveLength(1);
  });

  it('mashing lands pieces in the catch ring from any side: never wrecked, never past it', () => {
    for (const def of ['rubble', 'crystal_rock', 'hull_chunk', 'planet_chunk'])
      for (const [x, z] of [[-14, 0], [10, 10], [0, -15], [6, 3]] as const) {
        const g = game();
        let caught = 0;
        let lost = 0;
        g.sim.events.on('salvage.captured', (e) => (caught += e.quality === 'rough' ? 1 : 0));
        g.sim.events.on('salvage.hullHit', () => lost++);
        g.sim.events.on('salvage.wrecked', () => lost++);
        const id = g.salvage.field.spawn(def, x, z, 1.3, 0, 0.3, g.sim.tick);
        steps(g, 500, () => {
          if (g.salvage.field.get(id) && g.tugCooldown('p1') === 0) send(g, 'beam.tug', { entity: id });
          return caught + lost > 0;
        });
        expect([def, x, z, caught, lost]).toEqual([def, x, z, 1, 0]);
      }
  });

  it('one tug on a volatile is safe; a quick series sets it off', () => {
    const run = (taps: number): boolean => {
      const g = game();
      let boom = false;
      g.sim.events.on('salvage.exploded', () => (boom = true));
      const id = still(g, 'volatile_canister', 0, 20);
      steps(g, 120, () => {
        if (taps > 0 && g.salvage.field.get(id) && g.tugCooldown('p1') === 0) {
          send(g, 'beam.tug', { entity: id });
          taps--;
        }
        return boom;
      });
      return boom;
    };
    expect(run(1)).toBe(false);
    expect(run(4)).toBe(true);
  });

  it('takes a piece from a collector, but not from a player holding it', () => {
    const g = game();
    placeBuilt(g, COLLECTOR, 17, 22);
    steps(g, 2);
    const id = still(g, 'planet_chunk', -12, -1.5);
    steps(g, 6);
    expect(g.salvage.tractor.locks.has(id)).toBe(true);
    send(g, 'beam.tug', { entity: id });
    steps(g, 8);
    expect(g.salvage.tractor.locks.has(id)).toBe(false);

    const bad = rejections(g);
    const held = still(g, 'rubble', 0, 15);
    send(g, 'beam.aim', { target: { x: 0, y: 0 }, entity: held });
    steps(g, 12);
    send(g, 'beam.tug', { entity: held });
    steps(g, 1);
    expect(bad).toEqual(['already held']);
    expect(g.coreEmitter()!.targets).toEqual([held]);
  });

  it('does nothing while paused', () => {
    const g = game();
    const bad = rejections(g);
    const id = still(g, 'rubble', 0, 15);
    send(g, 'game.pause', {});
    send(g, 'beam.tug', { entity: id });
    steps(g, 1);
    expect(bad).toEqual(['paused']);
  });

  it('mid-tug state and the cooldown survive save / load', () => {
    const a = game();
    const id = still(a, 'rubble', 0, 15);
    send(a, 'beam.tug', { entity: id });
    steps(a, 4);
    const b = game('other');
    loadSnapshot(b.sim, parseSnapshot(serializeSnapshot(snapshotSim(a.sim))));
    expect(b.salvage.field.get(id)!.tug).toBe(a.salvage.field.get(id)!.tug);
    expect(b.tugCooldown('p1')).toBeCloseTo(a.tugCooldown('p1'));
    expect(b.tugCooldown('p1')).toBeGreaterThan(0);
    steps(a, 30);
    steps(b, 30);
    expect(dist(b, id)).toBeCloseTo(dist(a, id), 5);
  });
});
