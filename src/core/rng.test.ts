import { describe, expect, it } from 'vitest';
import { Rng } from './rng';

describe('Rng', () => {
  it('is deterministic for a seed', () => {
    const a = new Rng('hello');
    const b = new Rng('hello');
    for (let i = 0; i < 100; i++) expect(a.nextU32()).toBe(b.nextU32());
    expect(new Rng(1).nextU32()).not.toBe(new Rng(2).nextU32());
  });

  it('round-trips state', () => {
    const a = new Rng(42);
    a.next();
    const s = JSON.parse(JSON.stringify(a.getState()));
    const b = new Rng(s);
    for (let i = 0; i < 50; i++) expect(b.next()).toBe(a.next());
  });

  it('helpers stay in range', () => {
    const r = new Rng(7);
    for (let i = 0; i < 1000; i++) {
      const f = r.range(2, 5);
      expect(f).toBeGreaterThanOrEqual(2);
      expect(f).toBeLessThan(5);
      const n = r.int(1, 3);
      expect([1, 2, 3]).toContain(n);
    }
    expect(r.chance(0)).toBe(false);
    expect(r.chance(1)).toBe(true);
    expect(['a', 'b']).toContain(r.pick(['a', 'b']));
  });

  it('weightedPick respects weights', () => {
    const r = new Rng(3);
    const items = [
      { id: 'never', w: 0 },
      { id: 'rare', w: 1 },
      { id: 'common', w: 9 },
    ];
    const counts: Record<string, number> = { never: 0, rare: 0, common: 0 };
    for (let i = 0; i < 5000; i++) counts[r.weightedPick(items, (x) => x.w)!.id]!++;
    expect(counts.never).toBe(0);
    expect(counts.common! / 5000).toBeGreaterThan(0.85);
    expect(r.weightedPick([{ w: 0 }], (x) => x.w)).toBeUndefined();
  });
});
