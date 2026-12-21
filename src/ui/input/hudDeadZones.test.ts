import { describe, expect, it } from 'vitest';
import { inInflatedRects } from './hudDeadZones';

describe('HUD dead zones', () => {
  const bar = { left: 100, top: 700, right: 300, bottom: 740 };
  it('covers the element plus its margin', () => {
    expect(inInflatedRects([bar], 200, 720, 28)).toBe(true);
    expect(inInflatedRects([bar], 200, 765, 28)).toBe(true); // just below, inside margin
    expect(inInflatedRects([bar], 75, 720, 28)).toBe(true);
    expect(inInflatedRects([bar], 60, 720, 28)).toBe(false);
    expect(inInflatedRects([bar], 200, 770, 28)).toBe(false);
  });
  it('ignores hidden (zero-size) elements', () => {
    expect(inInflatedRects([{ left: 0, top: 0, right: 0, bottom: 0 }], 5, 5, 28)).toBe(false);
  });
});
