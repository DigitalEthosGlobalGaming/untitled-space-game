import { describe, expect, it } from 'vitest';
import { AIR_LOOK, airLevel, airLook, O2_STANDARD } from './airLook';

describe('room air look (T101)', () => {
  it('air level is pressure capped by the O₂ share', () => {
    expect(airLevel(1, O2_STANDARD)).toBe(1);
    expect(airLevel(0.5, 0.5 * O2_STANDARD)).toBeCloseTo(0.5);
    expect(airLevel(1, 0)).toBe(0); // a full room of inert gas
    expect(airLevel(2, 2 * O2_STANDARD)).toBe(1);
    expect(airLevel(0, 0)).toBe(0);
    expect(airLevel(Number.NaN, 0)).toBe(0);
  });

  it('full air: no darkening and full haze; vacuum: darkest and no haze', () => {
    expect(airLook(1)).toEqual({ dark: 0, haze: AIR_LOOK.hazeMax });
    const v = airLook(0);
    expect(v.dark).toBeCloseTo(AIR_LOOK.darkMax);
    expect(v.haze).toBe(0);
  });

  it('dims monotonically as the air thins', () => {
    let prev = airLook(1);
    for (let l = 0.95; l >= 0; l -= 0.05) {
      const cur = airLook(l);
      expect(cur.dark).toBeGreaterThanOrEqual(prev.dark);
      expect(cur.haze).toBeLessThanOrEqual(prev.haze);
      prev = { ...cur };
    }
    // Small dips near full barely show.
    expect(airLook(0.97).dark).toBe(0);
  });
});
