import { describe, expect, it } from 'vitest';
import { SimGate } from './simGate';

describe('SimGate', () => {
  it('opens once per sim tick', () => {
    const sim = { tick: 0, paused: false };
    const gate = new SimGate(() => sim);
    expect(gate.poll(0.016)).toBe(true);
    expect(gate.poll(0.016)).toBe(false);
    expect(gate.poll(0.5)).toBe(false);
    sim.tick = 1;
    expect(gate.poll(0.016)).toBe(true);
    expect(gate.poll(0.016)).toBe(false);
    gate.invalidate();
    expect(gate.poll(0.016)).toBe(true);
  });

  it('keeps opening at its period while paused', () => {
    const sim = { tick: 5, paused: true };
    const gate = new SimGate(() => sim, 0.1);
    expect(gate.poll(0.016)).toBe(true);
    let opened = 0;
    for (let i = 0; i < 60; i++) if (gate.poll(1 / 60)) opened++;
    expect(opened).toBeGreaterThanOrEqual(8);
    expect(opened).toBeLessThanOrEqual(10);
  });
});
