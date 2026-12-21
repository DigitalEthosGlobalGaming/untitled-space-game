import { describe, expect, it } from 'vitest';
import { DirRepeat, padDir, pickNext, type Box } from './menuNav';

const box = (x: number, y: number, w = 100, h = 20): Box => ({ left: x, top: y, right: x + w, bottom: y + h });

describe('pickNext', () => {
  // Two list rows with a wide button and two small ones, then a single button below.
  const rows = [box(0, 0, 200), box(210, 0, 20), box(240, 0, 20), box(0, 30, 200), box(210, 30, 20), box(240, 30, 20), box(0, 60, 80)];

  it('starts at the first control', () => {
    expect(pickNext(rows, -1, 'down')).toBe(0);
    expect(pickNext([], -1, 'down')).toBe(-1);
  });
  it('moves along a row and stops at its ends', () => {
    expect(pickNext(rows, 0, 'right')).toBe(1);
    expect(pickNext(rows, 1, 'right')).toBe(2);
    expect(pickNext(rows, 2, 'right')).toBe(2);
    expect(pickNext(rows, 5, 'left')).toBe(4);
  });
  it('keeps the column between rows', () => {
    expect(pickNext(rows, 2, 'down')).toBe(5);
    expect(pickNext(rows, 4, 'up')).toBe(1);
    expect(pickNext(rows, 5, 'down')).toBe(6);
    expect(pickNext(rows, 6, 'up')).toBe(3);
  });
  it('wraps up and down', () => {
    expect(pickNext(rows, 6, 'down')).toBe(0);
    expect(pickNext(rows, 1, 'up')).toBe(6);
    expect(pickNext([box(0, 0)], 0, 'down')).toBe(0);
  });
});

describe('pad input', () => {
  it('steps once, then repeats', () => {
    const r = new DirRepeat();
    const out = Array.from({ length: 12 }, () => r.update('down', 0.05));
    expect(out[0]).toBe('down');
    expect(out.slice(1, 7).every((d) => d === null)).toBe(true);
    expect(out.slice(7).filter(Boolean).length).toBeGreaterThan(0);
    expect(r.update(null, 0.05)).toBeNull();
    expect(r.update('up', 0.05)).toBe('up');
  });
  it('reads the d-pad and the stick', () => {
    const none = Array.from({ length: 16 }, () => ({ pressed: false }));
    expect(padDir(none, [0.2, 0.3])).toBeNull();
    expect(padDir(none, [0.2, -0.9])).toBe('up');
    expect(padDir(none.map((b, i) => (i === 15 ? { pressed: true } : b)), [0, 0])).toBe('right');
  });
});
