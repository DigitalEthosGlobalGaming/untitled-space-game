import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { SimEventMap } from '../core/events';
import { initRapier } from '../sim/physics/rapier';
import { TileKind } from '../sim/grid/tileGrid';
import { isHullKind } from '../sim/station/station';
import { loadSnapshot, parseSnapshot, serializeSnapshot, snapshotSim } from '../save/serializer';
import type { Game } from './game';
import { makeTestGame, placeBuilt, send, steps } from './testing';
import type { GameOptions } from './config';

beforeAll(async () => {
  await initRapier();
});

const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

/** Quiet test game with the parent on (makeTestGame turns it off). */
function game(opts: Partial<GameOptions> = {}): Game {
  const g = makeTestGame({ ...opts, parent: { enabled: true, ...opts.parent } });
  games.push(g);
  return g;
}

/** Record every payload of one event type. */
function record<K extends keyof SimEventMap & string>(g: Game, type: K): SimEventMap[K][] {
  const out: SimEventMap[K][] = [];
  g.sim.events.on(type, (p) => void out.push(p));
  return out;
}

/** Open the starter room (walls -> platform) so the Core's power reaches outside it. */
function openStation(g: Game): void {
  const grid = g.station.grid;
  for (let i = 0; i < grid.size; i++) if (isHullKind(grid.kinds[i])) grid.setKind(i, TileKind.Floor);
}

describe('debris storm (T97)', () => {
  it('warns with a direction, then fast debris hits and damages the hull', () => {
    const g = game();
    const warn = record(g, 'storm.warning');
    const started = record(g, 'storm.started');
    const ended = record(g, 'storm.ended');
    const hits = record(g, 'salvage.hullHit');
    const story = record(g, 'story.ended');
    send(g, 'debug.triggerEvent', { id: 'debris_storm', warn: true });
    steps(g, 2);
    expect(warn).toHaveLength(1);
    const w = warn[0]!;
    expect(w.warnTicks).toBe(20 * 10);
    expect(Math.hypot(w.dirX, w.dirZ)).toBeCloseTo(1);
    expect(w.durationTicks).toBe(20 * 25);
    expect(started).toHaveLength(0);
    steps(g, 20 * 10);
    expect(started).toHaveLength(1);
    steps(g, 20 * 12);
    expect(hits.length).toBeGreaterThan(0);
    const grid = g.station.grid;
    const damaged = [...grid.kinds.keys()].filter((i) => isHullKind(grid.kinds[i]) && grid.integrity[i]! < 100).length;
    const breaches = hits.filter((h) => h.destroyed).length;
    expect(damaged + breaches).toBeGreaterThan(0);
    steps(g, 20 * 14);
    expect(ended).toHaveLength(1);
    // Pieces still in flight after the end hit too; the storm counts its own window.
    expect(ended[0]!.hits).toBeGreaterThan(0);
    expect(ended[0]!.hits).toBeLessThanOrEqual(hits.length);
    expect(story.map((e) => [e.id, e.outcome])).toEqual([['debris_storm', 'done']]);
  });

  it('a breach vents the room', () => {
    const g = game();
    const grid = g.station.grid;
    const inside = grid.index(22, 22);
    const before = g.station.atmosphere.pressureAt(inside);
    expect(before).toBeGreaterThan(0.9);
    // What a storm hit does when it destroys a wall (see Game.handleSalvageEvent 'hullHit').
    grid.damage(grid.index(21, 23), 1e6);
    steps(g, 40);
    expect(grid.kinds[grid.index(21, 23)]).toBe(TileKind.Vacuum);
    expect(g.station.atmosphere.pressureAt(inside)).toBeLessThan(before * 0.5);
  });

  it('needs walls to start', () => {
    const g = game();
    openStation(g);
    send(g, 'debug.triggerEvent', { id: 'debris_storm' });
    steps(g, 1);
    expect(g.sim.commandResults[0]?.error).toMatch(/cannot start/);
  });
});

describe('derelict signal (T98)', () => {
  it('announces a path and ETA, arrives on it, and leaves the field if not caught', () => {
    const g = game();
    const ann = record(g, 'derelict.announced');
    const arr = record(g, 'derelict.arrived');
    const left = record(g, 'derelict.left');
    send(g, 'debug.triggerEvent', { id: 'derelict_signal', warn: true });
    steps(g, 2);
    expect(ann).toHaveLength(1);
    const a = ann[0]!;
    expect(a.etaTicks).toBe(20 * 20);
    expect(a.def).toBe('derelict_hulk');
    expect(Math.abs(a.entryZ - g.coreZ)).toBeGreaterThanOrEqual(7);
    expect(a.leaveTick).toBeGreaterThan(a.arriveTick);
    steps(g, a.arriveTick - g.sim.tick + 1);
    expect(arr).toHaveLength(1);
    const eid = arr[0]!.eid;
    expect(g.salvage.field.get(eid)?.def.id).toBe('derelict_hulk');
    steps(g, 20 * 10);
    // On the announced straight path.
    const t = (g.sim.tick - a.arriveTick) * g.physics.dt;
    expect(g.physics.x(eid)).toBeCloseTo(a.entryX + a.vx * t, 0);
    expect(g.physics.z(eid)).toBeCloseTo(a.entryZ + a.vz * t, 0);
    steps(g, a.leaveTick - g.sim.tick + 40, () => left.length > 0);
    expect(left).toEqual([{ uid: a.uid, eid, def: 'derelict_hulk', reason: 'left' }]);
    expect(g.salvage.field.get(eid)).toBeUndefined();
  });

  it('is too heavy for the Core beam alone', () => {
    const g = game();
    const arr = record(g, 'derelict.arrived');
    const broken = record(g, 'salvage.beamBroken');
    send(g, 'debug.triggerEvent', { id: 'derelict_signal' });
    steps(g, 2);
    const eid = arr[0]!.eid;
    g.physics.teleport(eid, g.coreX - 10, g.coreZ);
    send(g, 'beam.aim', { target: { x: 0, y: 0 }, entity: eid });
    steps(g, 60, () => broken.length > 0);
    expect(broken.map((b) => b.reason)).toEqual(['overload']);
  });
});

/** Open station; Core: 20 W supply and no battery flow, so the supply is all there is. */
function powered(): Game {
  const g = game({ power: { batteryRateFactor: 0, batteryCapacityRate: 0, batteryMinRate: 0 } });
  openStation(g);
  return g;
}

describe('power priority and surge (T99)', () => {
  it('brownout sheds the lowest priority first, then the newest within a priority', () => {
    const g = powered();
    const fabA = placeBuilt(g, 'fabricator', 19, 23);
    const fabB = placeBuilt(g, 'fabricator', 26, 23); // newer
    const charger = placeBuilt(g, 'charger', 23, 20);
    steps(g, 3);
    const on = () => [g.power.isPowered(charger), g.power.isPowered(fabA), g.power.isPowered(fabB)];
    // Draws 1 + 10 + 10 W on a 20 W supply: one fabricator must go.
    expect([g.power.draw(charger), g.power.draw(fabA), g.power.draw(fabB)]).toEqual([1, 10, 10]);
    // All normal: the newest is shed.
    expect(on()).toEqual([true, true, false]);
    // Low priority goes first.
    send(g, 'power.setPriority', { building: fabA, priority: 0 });
    steps(g, 3);
    expect(on()).toEqual([true, false, true]);
    // Player priority outranks the kind base (chargers before machines).
    send(g, 'power.setPriority', { building: fabA, priority: 2 });
    send(g, 'power.setPriority', { building: fabB, priority: 2 });
    steps(g, 3);
    expect(on()).toEqual([false, true, true]);
    // Clamped to 0..3 and saved in the ECS.
    send(g, 'power.setPriority', { building: charger, priority: 9 });
    steps(g, 3);
    expect(g.power.priority(charger)).toBe(3);
    expect(g.power.isPowered(charger)).toBe(true);
    send(g, 'power.setPriority', { building: -5, priority: 1 });
    steps(g, 1);
    expect(g.sim.commandResults[0]?.ok).toBe(false);
  });

  it('a surge shuts a generator (never the Core) down, then it recovers', () => {
    const g = powered();
    // Only the Core: nothing to surge.
    send(g, 'debug.triggerEvent', { id: 'power_surge' });
    steps(g, 1);
    expect(g.sim.commandResults[0]?.error).toMatch(/cannot start/);

    const solar = placeBuilt(g, 'solar_panel', 26, 26);
    const surge = record(g, 'power.surge');
    const ended = record(g, 'power.surgeEnded');
    steps(g, 2);
    const net = () => g.power.networkOf(solar)?.generation ?? 0;
    expect(net()).toBe(35);
    send(g, 'debug.triggerEvent', { id: 'power_surge' });
    steps(g, 3);
    expect(surge.map((s) => s.eid)).toEqual([solar]);
    expect(g.power.isOutage(solar)).toBe(true);
    expect(net()).toBe(20);
    steps(g, 20 * 40);
    expect(ended).toEqual([{ uid: surge[0]!.uid, eid: solar, restored: true }]);
    expect(g.power.isOutage(solar)).toBe(false);
    expect(net()).toBe(35);
  });
});

describe('storyteller pacing', () => {
  it('nothing in the first minutes; random events wait for the tier; a cooldown follows each event', () => {
    const g = game();
    const st = g.storyteller;
    // A parent-sent event during the opening is fine; random ones are not.
    const warn = record(g, 'story.warning');
    steps(g, 20 * 60);
    expect(warn).toHaveLength(0);
    expect(st.nextRandomPick).toBe(st.config.firstEventTick);
    // Parent requests wait for quiet + cooldown: two requests run one after the other.
    st.request(g.sim.registry, 'derelict_signal', { tick: g.sim.tick, source: 'parent', warnTicks: 0 });
    st.request(g.sim.registry, 'derelict_signal', { tick: g.sim.tick, source: 'parent', warnTicks: 0 });
    const ended = record(g, 'story.ended');
    steps(g, 20 * 90, () => ended.length > 0);
    expect(warn).toHaveLength(1);
    const endTick = g.sim.tick;
    steps(g, 20 * 300, () => warn.length > 1);
    expect(g.sim.tick - endTick).toBe(st.config.minGapTicks);
  });

  it('escalates with tier and station size, capped', () => {
    const g = game();
    const st = g.storyteller;
    expect(st.escalation(0, 0)).toBe(1);
    expect(st.escalation(5, 20)).toBeGreaterThan(st.escalation(2, 20));
    expect(st.escalation(1000, 1000)).toBe(1 + st.config.maxEscalation);
  });
});

describe('story save/load', () => {
  it('round-trips the parent, storyteller and passed tests', () => {
    const a = game({ seed: 'story-save' });
    steps(a, 120);
    for (let i = 0; i < 3; i++) a.parent.onCatch('rubble');
    steps(a, 5);
    expect(a.parent.history().map((h) => h.id)).toEqual(['catch_debris']);
    expect(a.sim.research.passedTests.has('catch_debris')).toBe(true);
    send(a, 'debug.triggerEvent', { id: 'debris_storm' });
    steps(a, 60);
    expect(a.storyteller.running('debris_storm')).toHaveLength(1);

    const json = serializeSnapshot(snapshotSim(a.sim));
    const b = game({ seed: 'other' });
    expect(loadSnapshot(b.sim, parseSnapshot(json))).toEqual([]);
    expect(b.parent.getState()).toEqual(a.parent.getState());
    expect(b.storyteller.save()).toEqual(a.storyteller.save());
    expect([...b.sim.research.passedTests]).toEqual(['catch_debris']);
    expect(b.parent.active()).toEqual(a.parent.active());

    for (let i = 0; i < 200; i++) {
      a.sim.step();
      b.sim.step();
    }
    const sa = snapshotSim(a.sim);
    const sb = snapshotSim(b.sim);
    expect(sb.sections.parent).toEqual(sa.sections.parent);
    expect(sb.sections.storyteller).toEqual(sa.sections.storyteller);
    expect(sb.sections.salvage).toEqual(sa.sections.salvage);
    expect(sb.ecs).toEqual(sa.ecs);
  });
});
