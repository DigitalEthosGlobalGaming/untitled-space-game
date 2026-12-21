import { describe, expect, it } from 'vitest';
import { SlotAllocator } from './slotAllocator';

describe('SlotAllocator', () => {
  it('hands out packed slots and reuses an owner’s slot', () => {
    const a = new SlotAllocator();
    expect(a.add(10)).toBe(0);
    expect(a.add(20)).toBe(1);
    expect(a.add(10)).toBe(0);
    expect(a.count).toBe(2);
    expect(a.slotOf(20)).toBe(1);
    expect(a.slotOf(99)).toBe(-1);
    expect(a.ownerAt(1)).toBe(20);
  });

  it('moves the last slot into a hole', () => {
    const a = new SlotAllocator();
    for (const o of [1, 2, 3, 4]) a.add(o);
    expect(a.remove(2)).toEqual({ slot: 1, from: 3 });
    expect(a.count).toBe(3);
    expect(a.slotOf(4)).toBe(1);
    expect(a.ownerAt(1)).toBe(4);
    expect(a.has(2)).toBe(false);
  });

  it('removing the last slot moves nothing; unknown owners are ignored', () => {
    const a = new SlotAllocator();
    a.add(1);
    a.add(2);
    expect(a.remove(2)).toEqual({ slot: 1, from: -1 });
    expect(a.remove(2)).toBeNull();
    expect(a.count).toBe(1);
    expect(a.add(3)).toBe(1);
  });

  it('stays packed and consistent under churn', () => {
    const a = new SlotAllocator();
    const live = new Set<number>();
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let i = 0; i < 2000; i++) {
      const o = Math.floor(rnd() * 64);
      if (rnd() < 0.55) {
        a.add(o);
        live.add(o);
      } else {
        a.remove(o);
        live.delete(o);
      }
      expect(a.count).toBe(live.size);
    }
    const seen = new Set<number>();
    for (let s = 0; s < a.count; s++) {
      const o = a.ownerAt(s);
      expect(live.has(o)).toBe(true);
      expect(a.slotOf(o)).toBe(s);
      seen.add(o);
    }
    expect(seen.size).toBe(live.size);
  });
});
