import { describe, expect, it } from 'vitest';
import { EventBus } from './events';
import { ThinkScheduler } from './thinkScheduler';

describe('ThinkScheduler', () => {
  it('processes round-robin within the budget', () => {
    let t = 0;
    const s = new ThinkScheduler({ budgetMs: 3, now: () => t });
    const seen: number[] = [];
    s.register('hauler', (id) => {
      seen.push(id);
      t += 1; // each think costs 1ms
    });
    for (let i = 1; i <= 10; i++) s.request('hauler', i);
    s.request('hauler', 1); // dedupe
    expect(s.queued).toBe(10);
    expect(s.update(0).processed).toBe(3);
    expect(seen).toEqual([1, 2, 3]);
    s.request('hauler', 1); // goes to the back
    s.update(1);
    expect(seen).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('always processes minPerTick even over budget', () => {
    let t = 0;
    const s = new ThinkScheduler({ budgetMs: 0, minPerTick: 2, now: () => t });
    let n = 0;
    s.register('a', () => {
      n++;
      t += 10;
    });
    s.request('a', 1);
    s.request('a', 2);
    s.request('a', 3);
    s.update(0);
    expect(n).toBe(2);
  });

  it('re-plans every N ticks', () => {
    const s = new ThinkScheduler({ budgetMs: Infinity, now: () => 0 });
    const ticks: number[] = [];
    s.register('b', (_id, tick) => ticks.push(tick));
    s.setInterval('b', 7, 3, 0);
    for (let tick = 0; tick <= 10; tick++) s.update(tick);
    expect(ticks).toEqual([3, 6, 9]);
    s.cancel('b', 7);
    for (let tick = 11; tick <= 13; tick++) s.update(tick);
    expect(ticks).toEqual([3, 6, 9]);
  });

  it('wakes agents on events and round-trips state', () => {
    const bus = new EventBus<{ 'job.posted': { workers: number[] } }>();
    const s = new ThinkScheduler({ budgetMs: Infinity, maxPerTick: 1, now: () => 0 });
    const seen: number[] = [];
    s.register('w', (id) => seen.push(id));
    s.requestOnEvent(bus, 'job.posted', (p) => p.workers.map((id) => ['w', id] as const));
    bus.emit('job.posted', { workers: [4, 5] });
    bus.flush();
    s.setInterval('w', 9, 2, 0);
    const state = JSON.parse(JSON.stringify(s.getState()));
    const s2 = new ThinkScheduler({ budgetMs: Infinity, maxPerTick: 1, now: () => 0 });
    const seen2: number[] = [];
    s2.register('w', (id) => seen2.push(id));
    s2.setState(state);
    for (let tick = 0; tick < 4; tick++) {
      s.update(tick);
      s2.update(tick);
    }
    expect(seen2).toEqual(seen);
    expect(seen.slice(0, 2)).toEqual([4, 5]);
    expect(seen).toContain(9);
  });
});
