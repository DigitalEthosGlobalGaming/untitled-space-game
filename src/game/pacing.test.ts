import { beforeAll, describe, expect, it } from 'vitest';
import { initRapier } from '../sim/physics/rapier';
import type { GameOptions } from './config';
import { Game } from './game';
import { pacingGaps, playPacing, type PacingReport } from './pacing';

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};

beforeAll(async () => {
  await initRapier();
});

function play(seed: string, minutes: number, opts: Partial<GameOptions> = {}): PacingReport {
  const g = new Game({ seed, think: { budgetMs: Infinity }, ...opts });
  try {
    g.newGame();
    return playPacing(g, seed, minutes);
  } finally {
    g.dispose();
  }
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

describe('pacing (T118)', () => {
  it('keeps something new coming in the first five minutes', () => {
    const minutes = 5;
    const r = play('pace-3', minutes);
    const gaps = pacingGaps(r.timeline, minutes);
    // Measured: 25+ things, longest gap under 1:30. Loose, so balance tweaks don't trip it.
    expect(gaps.count).toBeGreaterThanOrEqual(15);
    expect(gaps.longest).toBeLessThan(150);
    const ids = r.timeline.map((e) => `${e.kind} ${e.id}`);
    expect(ids).toContain('building collector');
    expect(ids).toContain('quota scrap_flow');
    expect(ids).toContain('level 2');
  }, 30_000); // Under a second alone; the limit only allows for a busy machine.

  // Opt-in (several seconds per seed): PACING=1 [PACING_SEEDS=5] [PACING_FROM=1] [PACING_MINUTES=15] bun test src/game/pacing.test.ts
  it.skipIf(!env.PACING)('prints the unlock timeline of a scripted player over several seeds', () => {
    const minutes = Number(env.PACING_MINUTES ?? 15);
    const seeds = Number(env.PACING_SEEDS ?? 5);
    const at = new Map<string, number[]>();
    const lines: string[] = [];
    const from = Number(env.PACING_FROM ?? 1);
    for (let i = from; i < from + seeds; i++) {
      const r = play(`pace-${i}`, minutes, env.PACING_NO_QUOTAS ? { quotas: { enabled: false } } : {});
      const gaps = pacingGaps(r.timeline, minutes);
      for (const e of r.timeline) {
        const key = `${e.kind} ${e.id}`;
        at.set(key, [...(at.get(key) ?? []), e.tick / 20]);
      }
      lines.push(
        `seed ${i}: ${gaps.count} new things, longest gap ${mmss(gaps.longest)}; over 2 min: ` +
          `${gaps.over.map(([a, b]) => `${mmss(a)}-${mmss(b)}`).join(', ') || 'none'}; ${r.pieces} caught by hand, ` +
          `loot ${JSON.stringify(r.caught)}; waiting for ${r.waiting || '-'}`,
      );
      if (env.PACING_VERBOSE) lines.push(...r.timeline.map((e) => `    ${mmss(e.tick / 20)} ${e.kind} ${e.id}`));
      expect(gaps.count).toBeGreaterThan(0);
    }
    const median = (v: number[]) => [...v].sort((x, y) => x - y)[Math.floor(v.length / 2)]!;
    const rows = [...at].sort((x, y) => median(x[1]) - median(y[1]));
    lines.push('median (earliest-latest), seeds that got there:');
    for (const [k, v] of rows) lines.push(`  ${mmss(median(v))} (${mmss(Math.min(...v))}-${mmss(Math.max(...v))}) ${k} ${v.length}/${seeds}`);
    console.log(lines.join('\n'));
  }, 600_000);
});
