import { describe, expect, it } from 'vitest';
import { EventBus } from './events';

interface TestEvents {
  ping: { n: number };
  pong: { s: string };
}

describe('EventBus', () => {
  it('queues until flush, then delivers and is readable', () => {
    const bus = new EventBus<TestEvents>();
    const got: number[] = [];
    bus.on('ping', (p) => got.push(p.n));
    bus.tick = 5;
    bus.emit('ping', { n: 1 });
    bus.emit('pong', { s: 'x' });
    expect(got).toEqual([]);
    expect(bus.read('ping')).toHaveLength(0);
    bus.flush();
    expect(got).toEqual([1]);
    expect(bus.read('ping')[0]).toEqual({ type: 'ping', payload: { n: 1 }, tick: 5 });
    expect(bus.read('pong')).toHaveLength(1);
    bus.flush();
    expect(bus.read('ping')).toHaveLength(0);
  });

  it('events emitted during flush go to the next flush', () => {
    const bus = new EventBus<TestEvents>();
    bus.on('ping', () => bus.emit('pong', { s: 'later' }));
    bus.emit('ping', { n: 1 });
    bus.flush();
    expect(bus.read('pong')).toHaveLength(0);
    expect(bus.pendingCount).toBe(1);
    bus.flush();
    expect(bus.read('pong')).toHaveLength(1);
  });

  it('unsubscribes', () => {
    const bus = new EventBus<TestEvents>();
    let n = 0;
    const off = bus.on('ping', () => n++);
    off();
    bus.emit('ping', { n: 1 });
    bus.flush();
    expect(n).toBe(0);
  });
});
