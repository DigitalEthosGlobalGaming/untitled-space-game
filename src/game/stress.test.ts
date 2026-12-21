import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { initRapier } from '../sim/physics/rapier';
import { snapshotSim } from '../save/serializer';
import { Game } from './game';
import { buildStressStation, stressGameOptions } from './stress';

beforeAll(async () => {
  await initRapier();
});

const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

function makeStress(size: number, seed = 'stress-test'): Game {
  const g = new Game(stressGameOptions(size, { seed, now: () => performance.now(), think: { budgetMs: Infinity }, storyteller: { firstWreck: [1e9, 1e9] } }));
  g.newGame();
  games.push(g);
  return g;
}

describe('stress station', () => {
  it('generates a large busy station and runs within a time budget', () => {
    // STRESS_SIZE=64 npx vitest run src/game/stress.test.ts to profile a bigger station.
    const size = Number((globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.STRESS_SIZE ?? 40);
    const g = makeStress(size);
    const t0 = performance.now();
    const rep = buildStressStation(g, { size });
    const genMs = performance.now() - t0;
    expect(rep.drones).toBeGreaterThanOrEqual(30);
    expect(rep.buildings).toBeGreaterThan(40);
    expect(rep.rooms).toBeGreaterThan(4);
    expect(rep.blueprints).toBeGreaterThan(20);
    expect(g.construction.deconTargets().length).toBeGreaterThan(0);
    expect(g.salvage.field.count).toBeGreaterThan(10);

    const ticks = 200;
    const times: number[] = [];
    const bySystem = new Map<string, number>();
    for (let i = 0; i < ticks; i++) {
      const a = performance.now();
      g.sim.step();
      times.push(performance.now() - a);
      for (const [id, ms] of g.sim.systems.timings) bySystem.set(id, (bySystem.get(id) ?? 0) + ms);
    }
    const total = times.reduce((s, x) => s + x, 0);
    const sorted = [...times].sort((a, b) => a - b);
    const p95 = sorted[Math.floor(sorted.length * 0.95)]!;
    console.log(
      `[stress] size ${size}: gen ${genMs.toFixed(0)} ms, ${ticks} ticks ${total.toFixed(0)} ms ` +
        `(avg ${(total / ticks).toFixed(2)} ms, p95 ${p95.toFixed(2)} ms, max ${sorted[sorted.length - 1]!.toFixed(2)} ms), ` +
        `${JSON.stringify(rep)}, debris ${g.salvage.field.count}\n  per system (avg ms/tick): ` +
        [...bySystem].sort((x, y) => y[1] - x[1]).map(([id, ms]) => `${id} ${(ms / ticks).toFixed(2)}`).join(', '),
    );
    // Generous: CI machines are slow. A 20 Hz tick has 50 ms.
    expect(total / ticks).toBeLessThan(25);
    // Drones got to work.
    expect(g.construction.sites().length + g.logistics.size).toBeGreaterThan(0);
  }, 20_000); // ~1.3 s alone; the per-tick budget above is the real check, this only stops a busy machine (parallel test files) timing it out.

  it('is deterministic for a seed', () => {
    const a = makeStress(24, 'det');
    const b = makeStress(24, 'det');
    buildStressStation(a, { size: 24 });
    buildStressStation(b, { size: 24 });
    for (let i = 0; i < 40; i++) {
      a.sim.step();
      b.sim.step();
    }
    const sa = snapshotSim(a.sim);
    const sb = snapshotSim(b.sim);
    expect(JSON.stringify(sa.sections.station)).toBe(JSON.stringify(sb.sections.station));
    expect(JSON.stringify(sa.ecs)).toBe(JSON.stringify(sb.ecs));
  });
});
