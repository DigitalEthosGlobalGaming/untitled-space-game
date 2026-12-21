import { describe, expect, it } from 'vitest';
import { loadBaseContent } from '../../content/index';
import { closestOnSegment, edgeHit, etaText, goalCount, progressPips, quotaReadout, researchHintsForItem } from './storyLogic';

describe('progress pips', () => {
  it('one pip per unit up to the cap, lit by share of the target', () => {
    expect(progressPips(0, 1)).toEqual({ total: 1, lit: 0 });
    expect(progressPips(1, 1)).toEqual({ total: 1, lit: 1 });
    expect(progressPips(2, 3)).toEqual({ total: 3, lit: 2 });
    // 20 plates: 10 pips, each worth 2.
    expect(progressPips(7, 20)).toEqual({ total: 10, lit: 3 });
    expect(progressPips(20, 20)).toEqual({ total: 10, lit: 10 });
    expect(progressPips(25, 20).lit).toBe(10);
    expect(progressPips(-1, 4).lit).toBe(0);
  });

  it('goal count clamps progress', () => {
    expect(goalCount(0, 1)).toBe('0/1');
    expect(goalCount(5, 3)).toBe('3/3');
  });
});

describe('edgeHit (storm direction to screen edge)', () => {
  const W = 1600;
  const H = 900;
  it('picks the side the direction leaves through', () => {
    expect(edgeHit(-1, 0, W, H)).toEqual({ side: 'left', x: 0, y: 450 });
    expect(edgeHit(1, 0, W, H)).toEqual({ side: 'right', x: W, y: 450 });
    expect(edgeHit(0, -1, W, H)).toEqual({ side: 'top', x: 800, y: 0 });
    expect(edgeHit(0, 5, W, H)).toEqual({ side: 'bottom', x: 800, y: H });
  });

  it('diagonals land on the edge at the right point', () => {
    // Up-left at 45°: the top edge is closer on a wide screen.
    const a = edgeHit(-1, -1, W, H);
    expect(a.side).toBe('top');
    expect(a.x).toBeCloseTo(800 - 450);
    expect(a.y).toBe(0);
    // Mostly right, a little down: the right edge.
    const b = edgeHit(10, 2, W, H);
    expect(b.side).toBe('right');
    expect(b.y).toBeCloseTo(450 + 2 * (800 / 10));
  });

  it('a zero vector falls back to the top centre', () => {
    expect(edgeHit(0, 0, W, H)).toEqual({ side: 'top', x: 800, y: 0 });
  });
});

describe('etaText', () => {
  it('formats seconds and minutes', () => {
    expect(etaText(9.2)).toBe('10s');
    expect(etaText(0)).toBe('0s');
    expect(etaText(-3)).toBe('0s');
    expect(etaText(65)).toBe('1:05');
  });
});

describe('researchHintsForItem', () => {
  it('points at visible, unresearched nodes that cost the item', () => {
    const reg = loadBaseContent().registry;
    const unlocked = new Set<string>();
    const r = { isUnlocked: (id: string) => unlocked.has(id), isItemDiscovered: () => false };
    // Only the root is visible at the start; it costs scrap.
    expect(researchHintsForItem(reg, r, 'scrap_plate')).toEqual(['core_uplink']);
    expect(researchHintsForItem(reg, r, 'data_core')).toEqual([]);
    unlocked.add('core_uplink');
    const hints = researchHintsForItem(reg, r, 'wire');
    expect(hints).toContain('storage_crates');
    expect(hints).not.toContain('core_uplink');
  });
});

describe('closestOnSegment', () => {
  it('projects onto the segment and clamps to its ends', () => {
    expect(closestOnSegment(0, 0, 10, 0, 4, 3)).toEqual({ x: 4, z: 0 });
    expect(closestOnSegment(0, 0, 10, 0, -5, 2)).toEqual({ x: 0, z: 0 });
    expect(closestOnSegment(0, 0, 10, 0, 15, 2)).toEqual({ x: 10, z: 0 });
    expect(closestOnSegment(2, 2, 2, 2, 9, 9)).toEqual({ x: 2, z: 2 });
  });
});

describe('quota line (T119)', () => {
  const q = { rate: 4, target: 6, progress: 0.4, met: false };
  it('shows the rate, the progress and what it is doing', () => {
    expect(quotaReadout(q)).toEqual({ text: '4/6 per min', percent: 40, state: 'draining' });
    expect(quotaReadout({ ...q, rate: 7, met: true }).state).toBe('filling');
    expect(quotaReadout({ ...q, progress: 0 }).state).toBe('idle');
  });
});
