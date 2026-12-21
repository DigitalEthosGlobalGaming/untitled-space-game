/**
 * T91 power rework: buildings hold no energy of their own. Every power building draws its base
 * powerUse from its network; only the Core / Batteries store energy for the network.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { COLLECTOR, type Game } from '../../game/game';
import { floorRect, makeTestGame, placeBuilt, steps, unlock } from '../../game/testing';
import { loadSnapshot, parseSnapshot, serializeSnapshot, snapshotSim } from '../../save/serializer';
import { Battery } from '../ecs/components';
import { addComponent, hasComponent, store } from '../ecs/world';
import { initRapier } from '../physics/rapier';

beforeAll(async () => {
  await initRapier();
});

const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

function game(seed = 'test'): Game {
  const g = makeTestGame({ seed });
  unlock(g, ['storage_crate', 'storage_crate_large', 'power_node', 'charger', 'drone_hub', COLLECTOR]);
  games.push(g);
  return g;
}

/** Base-draw buildings just outside the airlock, all within the Core's reach. */
function layout(g: Game) {
  floorRect(g, 20, 27, 27, 32);
  return {
    crate: placeBuilt(g, 'storage_crate', 21, 28),
    large: placeBuilt(g, 'storage_crate_large', 21, 30),
    hub: placeBuilt(g, 'drone_hub', 23, 29),
    node: placeBuilt(g, 'power_node', 26, 28),
    charger: placeBuilt(g, 'charger', 26, 30),
  };
}

function spawnDroneAt(g: Game, tx: number, ty: number, frac: number): number {
  const st = g.station;
  const d = g.sim.spawn('robot', 'drone', st.tileCenterX(tx), st.tileCenterZ(ty));
  const bat = store(g.sim.world, Battery);
  bat.charge[d] = bat.capacity[d]! * frac;
  return d;
}

function setCoreCharge(g: Game, joules: number): void {
  g.power.system.restoreBatteries({ [g.coreEid]: joules });
}

describe('T91: base draw, no per-building buffers', () => {
  it('base powerUse of crates, nodes, chargers and hubs appears in demand; a new station runs them on the Core', () => {
    const g = game();
    const b = layout(g);
    g.sim.step();
    const use = (id: string) => g.buildingDef(id).powerUse;
    expect(g.power.draw(b.crate)).toBe(use('storage_crate'));
    expect(g.power.draw(b.large)).toBe(use('storage_crate_large'));
    expect(g.power.draw(b.node)).toBe(use('power_node'));
    expect(g.power.draw(b.charger)).toBe(use('charger'));
    expect(g.power.draw(b.hub)).toBe(use('drone_hub'));
    for (const id of ['storage_crate', 'storage_crate_large', 'power_node', 'charger', 'drone_hub']) expect(use(id)).toBeGreaterThan(0);
    const net = g.power.networkOf(g.coreEid)!;
    const total = Object.values(b).reduce((s, e) => s + g.power.draw(e), 0);
    expect(net.demand).toBeCloseTo(total);
    // Standby load fits in the Core's own output: nothing dark, battery untouched.
    expect(net.demand).toBeLessThan(net.generation);
    expect(net.brownout).toBe(false);
    for (const e of Object.values(b)) expect(g.power.status(e)).toBe('powered');
    expect(g.power.batteryCharge(g.coreEid)).toBe(g.power.batteryCapacity(g.coreEid));
    // Only battery-type buildings store energy.
    expect(g.power.batteryCapacity(b.crate)).toBe(0);
    expect(g.power.batteryCapacity(b.charger)).toBe(0);
    expect(hasComponent(g.sim.world, g.coreEid, Battery)).toBe(false);
  });

  it('a building with no network power does not work: collectors stop pulling, chargers stop charging', () => {
    const g = game();
    const b = layout(g);
    const col = placeBuilt(g, COLLECTOR, 27, 32);
    const far = placeBuilt(g, COLLECTOR, 5, 5); // out of every node's reach
    const d = spawnDroneAt(g, 27, 31, 0.1);
    g.sim.step();
    expect(g.power.status(far)).toBe('disconnected');
    expect(g.collectorPowered(far)).toBe(false);
    expect(g.collectorPowered(col)).toBe(true);

    // Black out: no generation, empty Core battery.
    g.power.system.supplyMultiplier = 0;
    setCoreCharge(g, 0);
    steps(g, 2);
    for (const e of [...Object.values(b), col]) expect(g.power.status(e)).toBe('unpowered');
    expect(g.collectorPowered(col)).toBe(false);
    const start = g.drones.battery01(d);
    steps(g, 100);
    expect(g.drones.battery01(d)).toBeLessThanOrEqual(start); // no charging without power
  });

  it('a charger draws much more while a drone charges', () => {
    const g = game();
    const { charger } = layout(g);
    const d = spawnDroneAt(g, 27, 31, 0.1);
    g.sim.step();
    const base = g.buildingDef('charger').powerUse;
    expect(g.power.draw(charger)).toBe(base);
    let peak = 0;
    steps(g, 400, () => {
      peak = Math.max(peak, g.power.draw(charger));
      return g.drones.battery01(d) > 0.5;
    });
    const per = g.sim.modifiers.getStat('charger', 'chargePower');
    expect(peak).toBe(base + per);
    expect(per).toBeGreaterThanOrEqual(4 * base);
    expect(g.drones.battery01(d)).toBeGreaterThan(0.5); // and it charged on grid power
  });

  it('the Core battery buffers a shortfall, drains, then the network goes dark; it recharges from surplus', () => {
    const g = game();
    const b = layout(g);
    g.sim.step();
    const load = g.power.networkOf(g.coreEid)!.demand;
    const cap = g.power.batteryCapacity(g.coreEid);
    expect(cap).toBe(g.buildingDef('core').powerStorage);

    g.power.system.supplyMultiplier = 0; // generation lost
    steps(g, 200); // 10 s
    for (const e of Object.values(b)) expect(g.power.status(e)).toBe('powered');
    expect(g.power.batteryCharge(g.coreEid)).toBeCloseTo(cap - load * 10, 0);
    expect(g.power.networkOf(g.coreEid)!.batteryFlow).toBeCloseTo(-load);

    setCoreCharge(g, load * 0.5); // half a second left
    steps(g, 20);
    expect(g.power.batteryCharge(g.coreEid)).toBeLessThan(load * 0.05);
    expect(Object.values(b).some((e) => g.power.status(e) === 'unpowered')).toBe(true);

    g.power.system.supplyMultiplier = 1;
    steps(g, 20);
    for (const e of Object.values(b)) expect(g.power.status(e)).toBe('powered');
    expect(g.power.networkOf(g.coreEid)!.batteryFlow).toBeGreaterThan(0);
  });

  it('save/load round-trips the Core battery', () => {
    const g = game();
    layout(g);
    g.sim.step();
    setCoreCharge(g, 1234.5);
    const json = serializeSnapshot(snapshotSim(g.sim));
    const b = game('other');
    expect(loadSnapshot(b.sim, parseSnapshot(json))).toEqual([]);
    expect(b.power.batteryCharge(b.coreEid)).toBeCloseTo(1234.5);
    expect(b.power.batteryCapacity(b.coreEid)).toBe(g.power.batteryCapacity(g.coreEid));
    expect(snapshotSim(b.sim)).toEqual(snapshotSim(g.sim));
  });

  it('an old save with per-building buffers (ECS Battery on the Core / Batteries) still loads and drops them', () => {
    const g = game();
    unlock(g, ['battery']);
    const { crate } = layout(g);
    const bat = placeBuilt(g, 'battery', 27, 28);
    g.sim.step();
    setCoreCharge(g, 900);
    // Pre-T91 saves spawned an (unused) ECS Battery on every powerStorage building.
    addComponent(g.sim.world, g.coreEid, Battery, { charge: 0, capacity: 2000 });
    addComponent(g.sim.world, bat, Battery, { charge: 0, capacity: 5000 });
    const snap = parseSnapshot(serializeSnapshot(snapshotSim(g.sim)));
    // Old power section: the same shape, but older saves may lack satisfaction.
    const sec = snap.sections.power as { batteries: Record<number, number>; satisfaction?: unknown };
    delete sec.satisfaction;
    const b = game('other');
    loadSnapshot(b.sim, snap);
    expect(hasComponent(b.sim.world, b.coreEid, Battery)).toBe(false);
    expect(hasComponent(b.sim.world, bat, Battery)).toBe(false);
    expect(b.power.batteryCharge(b.coreEid)).toBeCloseTo(900);
    expect(b.power.batteryCapacity(bat)).toBe(5000);
    steps(b, 2);
    expect(b.power.status(crate)).toBe('powered');
  });
});
