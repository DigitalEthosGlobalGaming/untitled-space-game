import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { SimEventMap } from '../../core/events';
import type { Game } from '../../game/game';
import { makeTestGame, placeBuilt, send, steps } from '../../game/testing';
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

function collect<K extends keyof SimEventMap & string>(g: Game, type: K): SimEventMap[K][] {
  const out: SimEventMap[K][] = [];
  g.sim.events.on(type, (p) => void out.push(p));
  return out;
}

/**
 * A sealed 4×4 room (interior 31..34) away from the station, filled to `pressure` (air: 21% O₂),
 * with a combustion generator and a power node in it. Returns the game, generator and room id.
 */
function setup(pressure: number, seed = 'combustion'): { g: Game; gen: number; room: number } {
  const g = makeTestGame({ seed });
  games.push(g);
  const grid = g.station.grid;
  grid.buildRoom(30, 30, 35, 35);
  const gen = placeBuilt(g, 'combustion_generator', 32, 32);
  placeBuilt(g, 'power_node', 31, 31);
  g.station.rooms.update();
  const room = g.station.rooms.roomId[grid.index(31, 34)]!;
  g.station.atmosphere.fillRoom(room, pressure);
  g.sim.step();
  return { g, gen, room };
}

const generation = (g: Game, eid: number) => g.power.networkOf(eid)?.generation ?? 0;

describe('combustion generator (T106)', () => {
  it('burns fuel for strong output and uses the room O2; no fuel, no power', () => {
    const { g, gen, room } = setup(1);
    expect(g.production.machineInfo(gen)!.status).toBe('noFuel');
    steps(g, 2);
    expect(generation(g, gen)).toBe(0);
    const input = getBox(g.sim.world, gen, 'input')!;
    expect(input.caps).toEqual({ fuel_cell: 4, scrap_plate: 4 }); // any fuel, by default
    input.items.scrap_plate = 1;
    const o2Before = g.station.atmosphere.getRoomGas(room)!.o2;
    steps(g, 20);
    const info = g.production.machineInfo(gen)!;
    expect(info.status).toBe('working');
    expect(info.current).toBe('scrap_plate');
    expect(generation(g, gen)).toBe(60);
    expect(input.items.scrap_plate).toBeUndefined();
    expect(info.burnLeft).toBeLessThan(20);
    expect(g.station.atmosphere.getRoomGas(room)!.o2).toBeLessThan(o2Before);
    // A light load burns at the idle floor: 20 s of fuel lasts 20 / 0.15 ≈ 133 s.
    steps(g, 20 * 140);
    expect(g.production.machineInfo(gen)!.status).toBe('noFuel');
    expect(generation(g, gen)).toBe(0);
  });

  it('needs air: a vacuum room gives no power', () => {
    const { g, gen } = setup(0);
    getBox(g.sim.world, gen, 'input')!.items.fuel_cell = 2;
    steps(g, 10);
    expect(g.production.machineInfo(gen)!.status).toBe('noAir');
    expect(generation(g, gen)).toBe(0);
    expect(getBox(g.sim.world, gen, 'input')!.items.fuel_cell).toBe(2);
  });

  it('starved of O2 it can catch fire: no output while it burns, then it goes out', () => {
    // 0.4 pressure of air = 0.084 O2: enough to run (minO2 0.05), low enough to be at risk (lowO2 0.12).
    const { g, gen } = setup(0.4);
    g.sim.modifiers.add('test', [
      { stat: 'fireChancePerMin', op: 'add', value: 1, scope: { kind: 'def', id: 'combustion_generator' } },
      { stat: 'fireSeconds', op: 'mul', value: 0.1, scope: { kind: 'def', id: 'combustion_generator' } },
    ]);
    const fires = collect(g, 'generator.fire');
    const out = collect(g, 'generator.fireOut');
    getBox(g.sim.world, gen, 'input')!.items.fuel_cell = 3;
    steps(g, 3);
    expect(fires.map((f) => [f.eid, f.cause, f.seconds])).toEqual([[gen, 'lowO2', 3]]);
    const info = g.production.machineInfo(gen)!;
    expect(info.status).toBe('onFire');
    expect(info.onFire).toBe(true);
    expect(info.fireSecondsLeft).toBeGreaterThan(2.5);
    steps(g, 2);
    expect(generation(g, gen)).toBe(0);
    steps(g, 60, () => out.length > 0);
    expect(out.length).toBe(1);
    expect(g.production.machineInfo(gen)!.onFire).toBe(false);
  });

  it('fire rolls come from the seeded RNG: same seed, same fires', () => {
    const run = (): number[] => {
      const { g, gen } = setup(0.5, 'fire-seed');
      g.sim.modifiers.add('test', [{ stat: 'fireChancePerMin', op: 'add', value: 0.9, scope: { kind: 'def', id: 'combustion_generator' } }]);
      getBox(g.sim.world, gen, 'input')!.items.fuel_cell = 3;
      const ticks: number[] = [];
      g.sim.events.on('generator.fire', (_p, e) => void ticks.push(e.tick));
      steps(g, 20 * 40);
      return ticks;
    };
    const a = run();
    expect(a.length).toBeGreaterThan(0);
    expect(run()).toEqual(a);
  });

  it('fuel is requested through logistics; generator.setFuel picks one or none', () => {
    const { g, gen } = setup(1);
    send(g, 'generator.setFuel', { building: gen, item: 'fuel_cell' });
    g.sim.step();
    expect(getBox(g.sim.world, gen, 'input')!.caps).toEqual({ fuel_cell: 4 });
    expect(g.logistics.demands().some((d) => d.to === gen && d.kind === 'request' && d.item === 'fuel_cell')).toBe(true);
    send(g, 'generator.setFuel', { building: gen, item: 'none' });
    send(g, 'generator.setFuel', { building: gen, item: 'wire' });
    g.sim.step();
    expect(g.sim.commandResults.map((r) => r.error)).toEqual([undefined, "'wire' is not a fuel"]);
    expect(getBox(g.sim.world, gen, 'input')!.caps).toEqual({});
    expect(g.production.machineInfo(gen)!.status).toBe('off');
    expect(g.production.fuelItems()).toEqual([
      { item: 'fuel_cell', seconds: 120 },
      { item: 'scrap_plate', seconds: 20 },
    ]);
  });
});
