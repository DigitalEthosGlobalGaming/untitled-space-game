import { describe, expect, it } from 'vitest';
import { CommandQueue, makeCommand, parseCommand, serializeCommand } from './commands';

interface Ctx {
  log: string[];
}

describe('CommandQueue', () => {
  it('applies due commands in (tick, seq) order via handlers', () => {
    const q = new CommandQueue<Ctx>();
    q.register('research.queue', (d, cmd, ctx) => {
      ctx.log.push(`${cmd.playerId}:${d.node}`);
    });
    q.register('game.pause', () => 'not allowed');
    q.enqueue(makeCommand('research.queue', { node: 'b' }, 'p1', 2));
    q.enqueue(makeCommand('research.queue', { node: 'a' }, 'p2', 1));
    q.enqueue(makeCommand('research.queue', { node: 'later' }, 'p1', 9));
    q.enqueue(makeCommand('game.pause', {}, 'p1', 2));
    q.enqueue(makeCommand('beam.release', {}, 'p1', 2));
    const ctx: Ctx = { log: [] };
    const results = q.apply(2, ctx);
    expect(ctx.log).toEqual(['p2:a', 'p1:b']);
    expect(results.map((r) => r.ok)).toEqual([true, true, false, false]);
    expect(results[2]!.error).toBe('not allowed');
    expect(results[3]!.error).toMatch(/no handler/);
    expect(q.size).toBe(1);
  });

  it('round-trips through JSON', () => {
    const c = makeCommand('build.place', { building: 'smelter', x: 3, y: 4, rotation: 1 }, 'host', 10);
    expect(parseCommand(serializeCommand(c))).toEqual(c);
    expect(() => parseCommand('{"type":1}')).toThrow('Invalid command');
  });

  it('rejects duplicate registration unless replacing; catches throws', () => {
    const q = new CommandQueue<Ctx>();
    q.register('beam.release', () => undefined);
    expect(() => q.register('beam.release', () => undefined)).toThrow('already registered');
    q.register(
      'beam.release',
      () => {
        throw new Error('boom');
      },
      { replace: true },
    );
    q.enqueue(makeCommand('beam.release', {}, 'p', 0));
    expect(q.apply(0, { log: [] })[0]).toMatchObject({ ok: false, error: 'boom' });
  });
});
