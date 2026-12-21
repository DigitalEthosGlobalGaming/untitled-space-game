import { afterEach, beforeAll, describe, expect, test } from 'vitest';
import { initRapier } from '../physics/rapier.ts';
import { PhysicsWorld } from '../physics/physicsWorld.ts';
import { SalvageSim, type SalvageSimOptions } from './salvageSim.ts';
import { loadBaseContent } from '../../content/index.ts';
import { salvageContentFromRegistry } from './content.ts';
import { rollLoot } from './loot.ts';
import type { SalvageEvent } from './types.ts';

// Local seeded rng (the real one lives in src/core/rng.ts; any () => number works).
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CONTENT = salvageContentFromRegistry(loadBaseContent().registry);

beforeAll(async () => {
  await initRapier();
});

const sims: SalvageSim[] = [];
afterEach(() => {
  for (const s of sims) s.physics.dispose();
  sims.length = 0;
});

function makeSim(seed: number, opts: Partial<SalvageSimOptions> = {}): SalvageSim {
  const sim = new SalvageSim({
    physics: new PhysicsWorld(),
    defs: CONTENT.defs,
    lootTables: CONTENT.lootTables,
    rng: mulberry32(seed),
    stream: { spawnRate: 0 },
    ...opts,
  });
  sims.push(sim);
  return sim;
}

function run(sim: SalvageSim, ticks: number, until?: (ev: SalvageEvent) => boolean): { events: SalvageEvent[]; tick: number } {
  const all: SalvageEvent[] = [];
  for (let i = 0; i < ticks; i++) {
    sim.step();
    for (const e of sim.drainEvents()) {
      all.push(e);
      if (until?.(e)) return { events: all, tick: i + 1 };
    }
  }
  return { events: all, tick: ticks };
}

const MANUAL = { x: 0, z: 0, range: 30, maxForce: 60, maxPullSpeed: 6, capacity: 1, mode: 'manual' as const, hopperX: 0, hopperZ: 0 };

describe('salvage', () => {
  test('same seed -> identical capture sequence (replay determinism)', () => {
    const capture = (seed: number) => {
      const sim = makeSim(seed, { stream: { spawnRate: 2, maxDebris: 60 } });
      sim.hoppers.addHopper({ x: 0, z: 0, radius: 1.5 });
      sim.tractor.addEmitter({ x: 0, z: 0, range: 25, maxForce: 40, maxPullSpeed: 2.5, capacity: 3, mode: 'auto' });
      const { events } = run(sim, 2400);
      return events
        .filter((e) => e.type === 'captured' || e.type === 'exploded' || e.type === 'despawned')
        .map((e) => JSON.stringify(e));
    };
    const a = capture(1234);
    const b = capture(1234);
    expect(a.filter((s) => s.includes('"captured"')).length).toBeGreaterThan(5);
    expect(a).toEqual(b);
    expect(capture(999)).not.toEqual(a);
  }, 30_000); // ~7k ticks at ~0.8 ms/tick with 60 debris

  test('a beam pulls a drifting chunk into the hopper within bounded ticks (clean catch)', () => {
    const sim = makeSim(1);
    sim.hoppers.addHopper({ x: 0, z: 0, radius: 1.5 });
    const em = sim.tractor.addEmitter({ ...MANUAL, pullSpeed: 4 });
    const id = sim.field.spawn('rubble', -12, 6, 2.5, 0, 0.5, 0);
    expect(sim.tractor.lock(em, id)).toBe(true);
    const { events, tick } = run(sim, 400, (e) => e.type === 'captured');
    const cap = events.find((e) => e.type === 'captured');
    expect(cap).toBeDefined();
    expect(tick).toBeLessThan(200); // 10 s
    if (cap?.type !== 'captured') throw new Error();
    expect(cap.entityId).toBe(id);
    expect(cap.quality).toBe('clean');
    expect(cap.loot.length).toBeGreaterThan(0);
    expect(sim.field.count).toBe(0);
    expect(sim.tractor.getEmitter(em)!.targets).toEqual([]);
  });

  test('volatile canister explodes when over-pulled, not when pulled gently', () => {
    const attempt = (pullSpeed: number) => {
      const sim = makeSim(2);
      sim.hoppers.addHopper({ x: 0, z: 0, radius: 1.5 });
      const em = sim.tractor.addEmitter({ ...MANUAL, pullSpeed });
      const id = sim.field.spawn('volatile_canister', -10, 0, 0, 0, 0, 0);
      sim.tractor.lock(em, id);
      return run(sim, 600, (e) => e.type === 'captured' || e.type === 'exploded').events;
    };
    const hard = attempt(6);
    const boom = hard.find((e) => e.type === 'exploded');
    expect(boom).toBeDefined();
    if (boom?.type !== 'exploded') throw new Error();
    expect(boom.cause).toBe('overpull');
    expect(boom.radius).toBeGreaterThan(0);
    expect(hard.some((e) => e.type === 'beamBroken' && e.reason === 'destroyed')).toBe(true);

    const gentle = attempt(2);
    expect(gentle.some((e) => e.type === 'exploded')).toBe(false);
    const cap = gentle.find((e) => e.type === 'captured');
    expect(cap?.type === 'captured' && cap.quality).toBe('clean');
  });

  test('explosion pushes nearby bodies and damages wall tiles', () => {
    const sim = makeSim(3);
    sim.physics.setWalls([{ id: 5, tx: -2, tz: 2, w: 4, h: 1 }]);
    const can = sim.field.spawn('volatile_canister', 0, 0, 0, 0, 0, 0);
    const near = sim.field.spawn('rubble', 1.5, 0, 0, 0, 0, 0);
    sim.step();
    sim.drainEvents();
    expect(sim.explode(can, 'impact')).toBe(true);
    sim.step();
    const ev = sim.drainEvents();
    expect(ev.some((e) => e.type === 'exploded')).toBe(true);
    const wallDmg = ev.filter((e) => e.type === 'hullHit' && e.source === 'explosion');
    expect(wallDmg.length).toBeGreaterThan(0);
    expect(sim.physics.x(near)).toBeGreaterThan(1.5);
  });

  test('one beam cannot hold a heavy wreck; two beams catch it', () => {
    const attempt = (beams: number) => {
      const sim = makeSim(4);
      sim.hoppers.addHopper({ x: 0, z: 0, radius: 2.5 });
      const id = sim.field.spawn('derelict_wreck', -10, 4, 2, 0, 0.2, 0);
      for (let i = 0; i < beams; i++) {
        const em = sim.tractor.addEmitter({ ...MANUAL, x: i * 2, pullSpeed: 3 });
        expect(sim.tractor.lock(em, id)).toBe(true);
      }
      return run(sim, 1200, (e) => e.type === 'captured').events;
    };
    const one = attempt(1);
    expect(one.some((e) => e.type === 'beamBroken' && e.reason === 'overload')).toBe(true);
    expect(one.some((e) => e.type === 'captured')).toBe(false);

    const two = attempt(2);
    expect(two.some((e) => e.type === 'beamBroken')).toBe(false);
    const cap = two.find((e) => e.type === 'captured');
    expect(cap).toBeDefined();
    if (cap?.type !== 'captured') throw new Error();
    expect(cap.loot.some((d) => d.item === 'data_core')).toBe(true);
  });

  test('hull-hit events fire when debris strikes a wall', () => {
    const sim = makeSim(5);
    sim.physics.setWalls([{ id: 77, tx: 4, tz: -3, w: 1, h: 6 }]);
    const id = sim.field.spawn('hull_chunk', -2, 0.5, 5, 0, 0, 0);
    const { events } = run(sim, 60, (e) => e.type === 'hullHit');
    const hit = events.find((e) => e.type === 'hullHit');
    expect(hit).toBeDefined();
    if (hit?.type !== 'hullHit') throw new Error();
    expect(hit.entityId).toBe(id);
    expect(hit.wallId).toBe(77);
    expect(hit.tileX).toBe(4);
    expect(hit.tileZ).toBe(0);
    expect(hit.source).toBe('impact');
    expect(hit.impulse).toBeGreaterThan(0);
  });

  test('debris that strikes a wall is wrecked (no loot), unless a beam is bringing it into its catch zone', () => {
    const strike = (beamed: boolean) => {
      const sim = makeSim(5);
      sim.physics.setWalls([{ id: 77, tx: 4, tz: -3, w: 1, h: 6 }]);
      // A ring hopper around a point just past the wall, wide enough to cover the wall face.
      sim.hoppers.addHopper({ x: 6, z: 0, radius: 3, addTargetRadius: true });
      const id = sim.field.spawn('hull_chunk', -2, 0.5, 5, 0, 0, 0);
      const em = sim.tractor.addEmitter({ ...MANUAL, hopperX: 6, hopperZ: 0 });
      const locked = beamed && sim.tractor.lock(em, id);
      const { events } = run(sim, 60);
      return { id, events, locked, alive: !!sim.field.get(id) };
    };
    const free = strike(false);
    expect(free.events.some((e) => e.type === 'hullHit')).toBe(true);
    const w = free.events.find((e) => e.type === 'wrecked');
    if (w?.type !== 'wrecked') throw new Error('not wrecked');
    expect(w).toMatchObject({ entityId: free.id, cause: 'hull', tile: 77 });
    expect(free.events.some((e) => e.type === 'captured')).toBe(false);
    expect(free.alive).toBe(false);

    const held = strike(true);
    expect(held.locked).toBe(true);
    expect(held.events.some((e) => e.type === 'hullHit')).toBe(true);
    expect(held.events.some((e) => e.type === 'wrecked')).toBe(false);
  });

  test('stream respects cap, despawns out of bounds, wreck hook bypasses cap', () => {
    const sim = makeSim(6, { stream: { spawnRate: 20, maxDebris: 10 } });
    let despawned = 0;
    for (let i = 0; i < 1200; i++) {
      sim.step();
      for (const e of sim.drainEvents()) if (e.type === 'despawned') despawned++;
      expect(sim.field.count).toBeLessThanOrEqual(10);
    }
    expect(despawned).toBeGreaterThan(0);
    const w = sim.spawnWreck('derelict_wreck', 0.5);
    expect(sim.field.count).toBe(11);
    expect(sim.field.get(w)?.def.wreck).toBe(true);
  });

  test('auto arrays ignore wrecks and volatile canisters they would over-pull', () => {
    const sim = makeSim(7);
    const em = sim.tractor.addEmitter({ x: 0, z: 0, range: 20, maxForce: 100, maxPullSpeed: 5, capacity: 3, mode: 'auto' });
    sim.field.spawn('derelict_wreck', 5, 0, 0, 0, 0, 0);
    sim.field.spawn('volatile_canister', -5, 0, 0, 0, 0, 0);
    const chunk = sim.field.spawn('rubble', 0, 6, 0, 0, 0, 0);
    sim.step();
    expect(sim.tractor.getEmitter(em)!.targets).toEqual([chunk]);
  });

  test('rough catch when slammed in; clean bonus scales loot', () => {
    const sim = makeSim(8);
    sim.hoppers.addHopper({ x: 0, z: 0, radius: 1.5 });
    const em = sim.tractor.addEmitter({ ...MANUAL, maxPullSpeed: 12, maxForce: 200 });
    sim.tractor.lock(em, sim.field.spawn('rubble', -14, 0, 0, 0, 0, 0));
    sim.tuning.beamApproachGain = 20; // no slow-down: arrives fast
    const cap = run(sim, 400, (e) => e.type === 'captured').events.find((e) => e.type === 'captured');
    expect(cap?.type === 'captured' && cap.quality).toBe('rough');

    const table = CONTENT.lootTables.find((t) => t.id === 'rubble_loot')!;
    const sum = (mult: number) => {
      const r = mulberry32(9);
      let n = 0;
      for (let i = 0; i < 500; i++) for (const d of rollLoot(table, r, mult)) n += d.qty;
      return n;
    };
    expect(sum(1.5) / sum(1)).toBeGreaterThan(1.35);
  });
});

describe('beam pull ramp and hold-to-pull', () => {
  const vel = (sim: SalvageSim, id: number): [number, number] => {
    const o = sim.physics.slotOf(id) * 6;
    return [sim.physics.state[o + 3], sim.physics.state[o + 4]];
  };
  const grab = (tuning: Partial<SalvageSimOptions['tuning']>) => {
    const sim = makeSim(7, { tuning });
    sim.hoppers.addHopper({ x: 0, z: 0, radius: 1.5 });
    const em = sim.tractor.addEmitter({ ...MANUAL, maxForce: 200, maxPullSpeed: 6 });
    // Drifting past the hopper, already moving away (+x) above it.
    const id = sim.field.spawn('rubble', 4, 8, 3, 0, 0, 0);
    sim.tractor.lock(em, id);
    return { sim, em, id };
  };

  test('a fresh grab pulls weaker than a held one, then catches up', () => {
    const ramped = grab({ beamRampTime: 3, beamRampStartSpeed: 0.2, beamRampStartForce: 0.3 });
    const instant = grab({});
    for (let i = 0; i < 4; i++) {
      ramped.sim.step();
      instant.sim.step();
    }
    // Instant beam has already killed most of the +x drift; the ramped one is still slowing it.
    expect(vel(ramped.sim, ramped.id)[0]).toBeGreaterThan(vel(instant.sim, instant.id)[0] + 0.5);
    // Held long enough, the ramped beam still brings it home.
    const { events } = run(ramped.sim, 600, (e) => e.type === 'captured');
    expect(events.some((e) => e.type === 'captured')).toBe(true);
  });

  test('releasing keeps the velocity the beam gave it', () => {
    const { sim, em, id } = grab({});
    for (let i = 0; i < 10; i++) sim.step();
    sim.tractor.release(em, id);
    const before = vel(sim, id);
    sim.step();
    const after = vel(sim, id);
    expect(after[0]).toBeCloseTo(before[0], 3);
    expect(after[1]).toBeCloseTo(before[1], 3);
  });
});
