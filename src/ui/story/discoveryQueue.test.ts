import { describe, expect, it } from 'vitest';
import { DiscoveryQueue } from './discoveryQueue';

/** Run for `seconds`; the items shown in order, with the time each was up. */
function play(q: DiscoveryQueue, seconds: number): { item: string; t: number }[] {
  const out: { item: string; t: number }[] = [];
  for (let t = 0; t < seconds; t += 0.05) {
    const item = q.update(0.05);
    if (!item) continue;
    const last = out[out.length - 1];
    if (last?.item === item) last.t += 0.05;
    else out.push({ item, t: 0.05 });
  }
  return out;
}

describe('DiscoveryQueue', () => {
  it('shows several one after another, 2-3 s each', () => {
    const q = new DiscoveryQueue();
    for (const i of ['gear', 'wire', 'gear', 'circuit']) q.push(i);
    const shown = play(q, 12);
    expect(shown.map((s) => s.item)).toEqual(['gear', 'wire', 'circuit']);
    for (const s of shown) {
      expect(s.t).toBeGreaterThan(1.9);
      expect(s.t).toBeLessThan(3);
    }
    expect(q.current).toBeNull();
  });

  it('never reveals what a loaded save already knew', () => {
    const q = new DiscoveryQueue(['gear']);
    q.push('gear');
    expect(play(q, 4)).toEqual([]);
    q.push('wire');
    expect(play(q, 4).map((s) => s.item)).toEqual(['wire']);
  });
});
