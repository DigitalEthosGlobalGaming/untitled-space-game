import { describe, expect, it } from 'vitest';
import { CORE_STAGES, coreGlow, coreMotes, coreStages, MAX_HEIGHT, MAX_MOTES } from './coreLooks';

describe('Core looks (T125)', () => {
  it('adds one stage a level, then only intensifies', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 40].map(coreStages)).toEqual([0, 1, 2, 3, 4, 5, 5, 5]);
    expect(coreMotes(4)).toBe(0);
    expect(coreMotes(5)).toBeGreaterThan(0);
    expect(coreMotes(99)).toBe(MAX_MOTES);
    expect(coreGlow(9)).toBeGreaterThan(coreGlow(6));
    expect(coreGlow(99)).toBeLessThanOrEqual(1.8);
  });

  it('keeps parts by the frame, under the holo and clear of the eye', () => {
    for (const p of CORE_STAGES.flat()) {
      const [x, y, z] = p.at;
      const hx = p.kind === 'box' ? p.size[0] / 2 : p.kind === 'model' ? p.size / 2 : p.radius;
      const hz = p.kind === 'box' ? p.size[2] / 2 : p.kind === 'model' ? p.size / 2 : p.radius;
      expect(Math.abs(x) + hx).toBeLessThan(1.2);
      expect(Math.abs(z) + hz).toBeLessThan(1.2);
      expect(y + (p.kind === 'rod' ? p.height : 0.1)).toBeLessThan(MAX_HEIGHT);
      // The eye is at (0, 2.05, 0) with a 0.38 radius: nothing on top comes near it.
      const clear = y < 1.6 ? Infinity : Math.hypot(x, z) - Math.min(hx, hz);
      expect(clear).toBeGreaterThan(0.45);
    }
  });
});
