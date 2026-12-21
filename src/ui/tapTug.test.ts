import { describe, expect, it } from 'vitest';
import { TapTug } from './tapTug';

describe('TapTug', () => {
  it('a quick press is a tug, a longer one is not', () => {
    const t = new TapTug();
    expect(t.down(7, true)).toBe(true);
    expect(t.hold(0.1)).toBeNull();
    expect(t.up(0.05)).toBe(7);
    expect(t.up()).toBeNull();
    t.down(7, true);
    t.hold(0.15);
    t.hold(0.15);
    expect(t.up()).toBeNull();
  });

  it('press and release in the same frame still tugs', () => {
    const t = new TapTug();
    t.down(3, false);
    expect(t.up()).toBe(3);
  });

  it('past beam range the grab waits until the press is clearly a hold, once', () => {
    const t = new TapTug();
    expect(t.down(5, false)).toBe(false);
    expect(t.hold(0.15)).toBeNull();
    expect(t.hold(0.1)).toBe(5);
    expect(t.hold(0.1)).toBeNull();
    expect(t.up()).toBeNull();
  });

  it('cancel forgets the press', () => {
    const t = new TapTug();
    t.down(5, true);
    t.cancel();
    expect(t.up()).toBeNull();
  });
});
