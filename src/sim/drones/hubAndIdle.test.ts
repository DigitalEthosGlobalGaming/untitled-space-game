import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Game } from '../../game/game';
import type { GameOptions } from '../../game/config';
import { BASIC_BUILDINGS, floorRect, giveCore, makeTestGame, placeBuilt, send, steps, unlock } from '../../game/testing';
import { Battery, Position } from '../ecs/components';
import { store } from '../ecs/world';
import { initRapier } from '../physics/rapier';

beforeAll(async () => {
  await initRapier();
});

const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

function game(opts: Partial<GameOptions> = {}): Game {
  const g = makeTestGame(opts);
  unlock(g, BASIC_BUILDINGS);
  games.push(g);
  return g;
}

function spawnDroneAt(g: Game, tx: number, ty: number): number {
  const st = g.station;
  return g.sim.spawn('robot', 'drone', st.tileCenterX(tx), st.tileCenterZ(ty));
}

function setBattery(g: Game, eid: number, frac: number): void {
  const bat = store(g.sim.world, Battery);
  bat.charge[eid] = bat.capacity[eid]! * frac;
}

/** Chebyshev tile distance from a drone to a building footprint. */
function distTo(g: Game, drone: number, building: number): number {
  const pos = store(g.sim.world, Position);
  const x = g.station.worldToTileX(pos.x[drone]!);
  const y = g.station.worldToTileY(pos.y[drone]!);
  const fp = g.station.grid.getBuilding(building)!;
  const dx = x < fp.x ? fp.x - x : x >= fp.x + fp.w ? x - (fp.x + fp.w - 1) : 0;
  const dy = y < fp.y ? fp.y - y : y >= fp.y + fp.h ? y - (fp.y + fp.h - 1) : 0;
  return Math.max(dx, dy);
}

const DRONE_COST = [
  ['scrap_plate', 4],
  ['wire', 2],
  ['gear', 2],
  ['circuit', 1],
] as const;

describe('Drone Hub', () => {
  it('is gated after Drone Chargers and raises the drone cap by its droneCapacity', () => {
    const g = game({ drones: { startingDrones: 2, maxDrones: 2 } });
    const node = g.sim.registry.research.get('drone_hubs');
    expect(node.prerequisites).toEqual(['drone_chargers']);
    expect(node.unlocks.buildings).toEqual(['drone_hub']);
    expect(g.sim.isBuildingUnlocked('drone_hub')).toBe(false);

    expect(g.drones.capacity()).toBe(2);
    for (const [item, qty] of DRONE_COST) giveCore(g, item, qty * 2);
    send(g, 'core.buildDrone', {});
    g.sim.step();
    expect(g.sim.commandResults[0]!.error).toBe('drone limit reached');

    unlock(g, ['drone_hub']);
    // South of the airlock, joined to it by a platform; inside the Core's power radius.
    floorRect(g, 23, 27, 23, 27);
    const hub = placeBuilt(g, 'drone_hub', 23, 28);
    expect(g.drones.capacity()).toBe(2 + 4);
    send(g, 'core.buildDrone', {});
    let built = 0;
    g.sim.events.on('drone.fabricated', () => built++);
    steps(g, 5, () => built > 0);
    expect(built).toBe(1);
    expect(g.drones.droneCount).toBe(3);

    // A charger with 4 slots that draws standby power.
    expect(g.drones.chargers()).toContain(hub);
    expect(g.drones.chargerSlots(hub)).toBe(4);
    steps(g, 2);
    expect(g.power.status(hub)).toBe('powered');
    expect(g.power.networkOf(hub)!.demand).toBeGreaterThanOrEqual(g.buildingDef('drone_hub').powerUse);

    // Removing the hub lowers the cap again (existing drones stay).
    g.station.grid.removeBuilding(hub);
    g.sim.despawn(hub);
    expect(g.drones.capacity()).toBe(2);
    expect(g.drones.droneCount).toBe(3);
  });

  it('charges up to four drones at once', () => {
    const g = game();
    unlock(g, ['drone_hub']);
    floorRect(g, 20, 27, 27, 31);
    const hub = placeBuilt(g, 'drone_hub', 23, 29);
    const ds = [
      [21, 30],
      [22, 31],
      [25, 31],
      [26, 30],
      [21, 28],
    ].map(([x, y]) => spawnDroneAt(g, x!, y!));
    for (const d of ds) setBattery(g, d, 0.1);
    let maxCharging = 0;
    steps(g, 1500, () => {
      maxCharging = Math.max(maxCharging, g.drones.chargerUse(hub).charging);
      return ds.every((d) => g.drones.battery01(d) >= 0.95);
    });
    expect(maxCharging).toBe(4);
  });
});

describe('idle drones', () => {
  it('drain noticeably while idle, but not while charging', () => {
    const g = game();
    const d = spawnDroneAt(g, 22, 22); // next to the Core
    setBattery(g, d, 1);
    steps(g, 200); // 10 s
    const drain = g.sim.modifiers.getStat('drone', 'idleDrain');
    expect(drain).toBeGreaterThanOrEqual(0.3);
    const cap = store(g.sim.world, Battery).capacity[d]!;
    expect(g.drones.battery01(d)).toBeCloseTo(1 - (drain * 10) / cap, 2);
  });

  it('an idle drone far from a charger walks back and parks there, charged', () => {
    const g = game();
    floorRect(g, 23, 27, 23, 36); // corridor south of the airlock
    const d = spawnDroneAt(g, 23, 36);
    setBattery(g, d, 0.9); // above the top-up threshold: only parking sends it home
    expect(distTo(g, d, g.coreEid)).toBeGreaterThan(g.drones.tuning.parkRadius);
    steps(g, 1200, () => g.drones.battery01(d) >= g.drones.tuning.chargedAt && !g.drones.mind(d)!.task);
    expect(distTo(g, d, g.coreEid)).toBeLessThanOrEqual(g.drones.tuning.parkRadius);
    expect(g.drones.nearCharger(d)).toBe(true);
    expect(g.drones.battery01(d)).toBeGreaterThanOrEqual(g.drones.tuning.chargedAt - 0.01);
  });

  it('parked drones top up only below the threshold (no charge/idle thrash)', () => {
    const g = game();
    const d = spawnDroneAt(g, 22, 22);
    setBattery(g, d, 1);
    const t = g.drones.tuning;
    const startFracs: number[] = [];
    let wasCharging = false;
    let minFrac = 1;
    for (let i = 0; i < 3600; i++) {
      // 3 minutes
      g.sim.step();
      const task = g.drones.mind(d)!.task;
      const charging = task?.kind === 'recharge';
      if (charging && !wasCharging) startFracs.push(g.drones.battery01(d));
      wasCharging = charging;
      minFrac = Math.min(minFrac, g.drones.battery01(d));
      expect(distTo(g, d, g.coreEid)).toBeLessThanOrEqual(t.parkRadius);
    }
    // 0.4/s idle: ~70 s from full to the threshold, so 2-3 short top-ups in 3 minutes, each
    // started only once below the threshold.
    expect(startFracs.length).toBeGreaterThanOrEqual(1);
    expect(startFracs.length).toBeLessThanOrEqual(3);
    for (const f of startFracs) expect(f).toBeLessThan(t.topUpBelow);
    expect(minFrac).toBeGreaterThan(t.lowBattery);
  });

  it('an idle top-up gives way to work; a low-battery recharge does not', () => {
    const g = game();
    const grid = g.station.grid;
    const d = spawnDroneAt(g, 25, 25);
    setBattery(g, d, 0.5);
    steps(g, 20, () => g.drones.mind(d)!.task?.kind === 'recharge');
    const task = g.drones.mind(d)!.task;
    expect(task?.kind === 'recharge' && !task.low).toBe(true);
    const wall = grid.index(26, 23);
    grid.damage(wall, 30);
    steps(g, 40, () => g.drones.mind(d)!.task?.kind === 'repair');
    expect(g.drones.mind(d)!.task?.kind).toBe('repair');

    // Low battery: keeps charging until charged.
    const g2 = game();
    const d2 = spawnDroneAt(g2, 25, 25);
    setBattery(g2, d2, 0.1);
    steps(g2, 20, () => g2.drones.mind(d2)!.task?.kind === 'recharge');
    g2.station.grid.damage(g2.station.grid.index(26, 23), 30);
    for (let i = 0; i < 60; i++) {
      g2.sim.step();
      expect(g2.drones.mind(d2)!.task?.kind).toBe('recharge');
    }
  });
});
