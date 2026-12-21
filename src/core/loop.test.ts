import { describe, expect, it } from 'vitest';
import { FixedStepLoop } from './loop';

function makeLoop(max = 5) {
  let t = 0;
  const steps: number[] = [];
  const alphas: number[] = [];
  const loop = new FixedStepLoop({
    hz: 20,
    maxStepsPerFrame: max,
    clock: { now: () => t },
    step: (dt) => steps.push(dt),
    render: (a) => alphas.push(a),
  });
  return {
    loop,
    steps,
    alphas,
    advance(ms: number) {
      t += ms;
      return loop.frame();
    },
  };
}

describe('FixedStepLoop', () => {
  it('runs fixed 50ms steps and exposes alpha', () => {
    const h = makeLoop();
    h.loop.frame(); // establishes the time base
    expect(h.advance(16)).toBe(0);
    expect(h.advance(16)).toBe(0);
    expect(h.advance(20)).toBe(1); // 52ms accumulated
    expect(h.steps[0]).toBeCloseTo(0.05);
    expect(h.loop.alpha).toBeCloseTo(2 / 50);
    expect(h.advance(100)).toBe(2);
    expect(h.alphas.length).toBe(5);
  });

  it('caps catch-up and drops backlog', () => {
    const h = makeLoop(5);
    h.loop.frame();
    expect(h.advance(1000)).toBe(5);
    expect(h.loop.stats.droppedMs).toBeCloseTo(750);
    expect(h.advance(50)).toBe(1);
  });

  it('pause stops steps but keeps rendering; resume does not burst', () => {
    const h = makeLoop();
    h.loop.frame();
    h.loop.pause();
    expect(h.advance(500)).toBe(0);
    expect(h.alphas.length).toBe(2);
    h.loop.resume();
    expect(h.advance(10_000)).toBe(0); // first frame after resume re-bases time
    expect(h.advance(50)).toBe(1);
  });

  it('drives itself with an injected frame scheduler', () => {
    let t = 0;
    let cb: ((time: number) => void) | null = null;
    let n = 0;
    const loop = new FixedStepLoop({
      clock: { now: () => t },
      step: () => n++,
      requestFrame: (f) => {
        cb = f;
        return 1;
      },
      cancelFrame: () => {
        cb = null;
      },
    });
    loop.start();
    for (let i = 0; i < 10; i++) {
      t += 25;
      const f = cb as ((time: number) => void) | null;
      f?.(t);
    }
    loop.stop();
    expect(n).toBe(4); // 225ms after the base frame -> 4 steps of 50ms
  });
});
