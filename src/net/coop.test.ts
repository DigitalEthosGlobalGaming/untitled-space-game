import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Rng } from '../core/rng';
import { NET_TUNING, type GameOptions } from '../game/config';
import { Game } from '../game/game';
import { buildStressStation, stressGameOptions } from '../game/stress';
import { giveCore, unlockAll } from '../game/testing';
import { parseSnapshot, serializeSnapshot, snapshotSim, loadSnapshot } from '../save/serializer';
import { initRapier } from '../sim/physics/rapier';
import { ClientSession, type ClientOptions } from './clientSession';
import { HostSession } from './hostSession';
import type { SessionOptions } from './session';
import { hashGame } from './stateHash';
import { CommandBot, diffJson } from './testing';
import { LoopbackNetwork, type LoopbackOptions, type Transport } from './transport';

beforeAll(() => initRapier());

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup.splice(0)) fn();
});

function newGame(opts: Partial<GameOptions> = {}, rich = false): Game {
  const g = new Game({ seed: 'coop', storyteller: { firstWreck: [200, 300] }, ...opts });
  g.newGame();
  if (rich) {
    unlockAll(g);
    for (const item of ['scrap_plate', 'gear', 'wire', 'circuit']) giveCore(g, item, 300);
  }
  cleanup.push(() => g.dispose());
  return g;
}

/** A host, its clients and a simulated clock. */
class Table {
  readonly net: LoopbackNetwork;
  readonly host: HostSession;
  readonly clients: ClientSession[] = [];
  readonly links: Transport[] = [];

  constructor(game: Game, link: LoopbackOptions = {}, opts: Partial<SessionOptions> = {}) {
    const rng = new Rng('net');
    this.net = new LoopbackNetwork({ random: () => rng.next(), ...link });
    this.host = new HostSession(game, { name: 'Ann', now: () => this.net.now, ...opts });
  }

  /** Connect a raw link (the client's end is returned). */
  link(): Transport {
    const [a, b] = this.net.link();
    this.host.accept(a);
    this.links.push(b);
    return b;
  }

  join(name = 'Bob', opts: Partial<ClientOptions> = {}): ClientSession {
    const c = new ClientSession(this.link(), {
      name,
      now: () => this.net.now,
      contentVersion: this.host.game.sim.registry.version,
      ...opts,
    });
    this.clients.push(c);
    cleanup.push(() => c.game?.dispose());
    return c;
  }

  run(ms: number, each?: (i: number) => void, frame = 25): void {
    for (let i = 0; i < ms / frame; i++) {
      each?.(i);
      this.net.advance(frame);
      this.host.update();
      for (const c of this.clients) c.update();
    }
  }

  /** Let clients play out everything the host has sent. */
  settle(): void {
    for (let i = 0; i < 400; i++) {
      this.net.advance(25);
      for (const c of this.clients) c.update();
      if (i > 40 && this.clients.every((c) => c.closed || c.backlog === 0)) return;
    }
  }

  /** How the clients' states differ from the host's, once they've played out what it sent. */
  differences(): string[] {
    this.settle();
    const games = this.clients.flatMap((c) => (c.game ? [c.game] : []));
    if (games.length === 0) return ['no clients'];
    return games.flatMap((g) => (hashGame(g) === hashGame(this.host.game) ? [] : ['hash', ...compare(this.host.game, g)]));
  }
}

const saved = (g: Game): unknown => JSON.parse(serializeSnapshot(snapshotSim(g.sim)));
const compare = (a: Game, b: Game): string[] => diffJson(saved(a), saved(b));

describe('determinism', () => {
  it.each(['fresh', 'rich', 'stress'])('a game reloaded from a snapshot carries on exactly as the original (%s)', (kind) => {
    const think = { budgetMs: Infinity, maxPerTick: NET_TUNING.thinksPerStep };
    const options = kind === 'stress' ? stressGameOptions(30, { seed: 's' }) : {};
    const a = newGame({ ...options, think }, kind === 'rich');
    if (kind === 'stress') buildStressStation(a, { size: 30 });
    const bot = new CommandBot(kind);
    let b: Game | null = null;
    const differences: string[] = [];
    for (let i = 0; i < (kind === 'stress' ? 360 : 1700); i++) {
      const act = i % 7 === 0 ? bot.next(a) : null;
      for (const g of [a, b]) if (act && g) g.sim.enqueue({ ...act, playerId: 'local', tick: g.sim.tick } as never);
      a.sim.step();
      b?.sim.step();
      // Reload at odd moments; compare in between.
      if (i % (kind === 'stress' ? 170 : 410) === 23) {
        if (b) differences.push(...compare(a, b));
        b?.dispose();
        b = new Game({ ...options, seed: 'other', think });
        b.newGame();
        differences.push(...loadSnapshot(b.sim, parseSnapshot(serializeSnapshot(snapshotSim(a.sim)))), ...compare(a, b));
      }
    }
    expect(differences).toEqual([]);
    expect(hashGame(b!)).toBe(hashGame(a));
    b!.dispose();
  }, 20_000);

  it('the hash notices a small change', () => {
    const g = newGame();
    const h = hashGame(g);
    expect(hashGame(g)).toBe(h);
    const d = g.salvage.field.list[0]!;
    g.physics.setVelocity(d.id, 0.001, 0);
    expect(hashGame(g)).not.toBe(h);
  });
});

describe('co-op sessions', () => {
  it('three players with latency, jitter and loss stay identical, also when one joins late', () => {
    const t = new Table(newGame({}, true), { latencyMs: 60, jitterMs: 40, drop: 0.02 });
    const bob = t.join('Bob');
    let cat: ClientSession | null = null;
    const bots = ['a', 'b', 'c'].map((s) => new CommandBot(s));
    t.run(60_000, (i) => {
      if (i === 900) cat = t.join('Cat');
      if (i % 12 !== 0) return;
      [t.host, bob, cat].forEach((s, k) => {
        const act = s?.status === 'playing' ? bots[k]!.next(s.game!) : null;
        if (act) s!.send(act.type, act.data);
      });
    });
    expect(t.host.players.map((p) => `${p.id}:${p.name}`)).toEqual(['local:Ann', 'p2:Bob', 'p3:Cat']);
    expect(cat!.players).toEqual(t.host.players);
    expect([bob.playerId, cat!.playerId]).toEqual(['p2', 'p3']);
    expect(t.host.game.sim.tick).toBeGreaterThan(900);
    expect(t.host.resyncCount).toBe(0);
    expect(t.host.refusedCommands).toBe(0);
    expect(bob.rtt).toBeGreaterThan(100);
    expect(t.differences()).toEqual([]);
  }, 20_000);

  it('plays smoothly: close behind the host, no stalls or bursts on a steady link', () => {
    const t = new Table(newGame(), { latencyMs: 40, jitterMs: 20 });
    const c = t.join();
    t.run(5000, undefined, 16);
    let most = 0;
    let dry = 0;
    for (let i = 0; i < 600; i++) {
      t.net.advance(16);
      t.host.update();
      most = Math.max(most, c.update());
      if (c.alpha === 1) dry++;
      expect(t.host.game.sim.tick - c.game!.sim.tick).toBeLessThan(8);
    }
    expect(most).toBe(1);
    expect(dry).toBeLessThan(12);
    expect(c.stalled).toBe(false);
  });

  it('stands still when the host goes quiet and catches up afterwards', () => {
    const t = new Table(newGame());
    const c = t.join();
    t.run(1000);
    const tick = c.game!.sim.tick;
    for (let i = 0; i < 40; i++) {
      t.net.advance(50);
      c.update();
    }
    expect(c.stalled).toBe(true);
    expect(c.alpha).toBe(1);
    expect(c.game!.sim.tick).toBeLessThan(tick + 5);
    t.run(3000);
    expect(c.stalled).toBe(false);
    expect(t.host.game.sim.tick - c.game!.sim.tick).toBeLessThan(6);
    expect(t.differences()).toEqual([]);
  });

  it('pause and resume work from any player, and commands apply while paused', () => {
    const t = new Table(newGame());
    const c = t.join();
    t.run(500);
    c.send('game.pause', {});
    t.run(500);
    expect([t.host.game.sim.paused, c.game!.sim.paused]).toEqual([true, true]);
    const tick = t.host.game.sim.tick;
    t.run(1000);
    expect(t.host.game.sim.tick).toBe(tick);
    t.host.send('game.resume', {});
    t.run(500);
    expect([t.host.game.sim.paused, c.game!.sim.paused]).toEqual([false, false]);
    expect(t.differences()).toEqual([]);
  });

  it('joins a stress station built with its own options', () => {
    const size = 24;
    const g = newGame(stressGameOptions(size, { seed: 's' }));
    buildStressStation(g, { size });
    const t = new Table(g, { latencyMs: 30 });
    const seen: number[] = [];
    const c = t.join();
    c.onChange = () => seen.push(c.progress);
    t.run(6000);
    expect(seen.length).toBeGreaterThan(5);
    expect(c.progress).toBe(1);
    expect(c.game!.drones.tuning.maxDrones).toBe(g.drones.tuning.maxDrones);
    expect(t.differences()).toEqual([]);
  });

  it('detects a diverged client and repairs it, but not too often', () => {
    const t = new Table(newGame());
    const c = t.join();
    const found: string[] = [];
    let resyncs = 0;
    t.host.onDesync = (id) => found.push(id);
    c.onResync = () => resyncs++;
    t.run(1000);
    giveCore(c.game!, 'gear', 1);
    t.run(6000);
    expect(found).toEqual(['p2']);
    expect([resyncs, t.host.resyncCount]).toEqual([1, 1]);
    expect(t.differences()).toEqual([]);
    // Again at once: reported, but repaired only after the wait.
    giveCore(c.game!, 'gear', 1);
    t.run(5000);
    expect(found).toHaveLength(2);
    expect(resyncs).toBe(1);
    t.run(6000);
    expect(resyncs).toBe(2);
    expect(t.differences()).toEqual([]);
  });

  it('gives up on a client that keeps diverging', () => {
    const t = new Table(newGame(), {}, { tuning: { resyncMinSeconds: 1 } });
    const c = t.join();
    t.run(60_000, () => {
      if (!c.closed && c.game) giveCore(c.game, 'gear', 1);
    }, 250);
    expect(c.closed?.code).toBe('desync');
    expect(t.host.resyncCount).toBe(NET_TUNING.resyncLimit);
  }, 20_000);

  it('a client that fell far behind asks for a snapshot', () => {
    const t = new Table(newGame());
    const c = t.join();
    t.run(500);
    for (let i = 0; i < 1000; i++) {
      t.net.advance(50); // client's tab asleep: messages arrive, no updates
      t.host.update();
    }
    expect(c.backlog).toBeGreaterThan(NET_TUNING.maxBacklogSteps);
    t.run(1000);
    expect(t.host.resyncCount).toBe(1);
    expect(c.backlog).toBeLessThan(10);
    expect(t.differences()).toEqual([]);
  });

  it('a leaving client releases its beam; the others play on', () => {
    const g = newGame();
    const d = pieceInReach(g);
    const t = new Table(g);
    const bob = t.join('Bob');
    const cat = t.join('Cat');
    t.run(500);
    const left: string[] = [];
    cat.game!.sim.events.on('player.left', (e) => left.push(e.name));
    bob.send('beam.aim', { target: { x: 0, y: 0 }, entity: d });
    t.run(300);
    expect(t.host.game.sim.beams.p2).toBeDefined();
    expect(t.host.game.salvage.tractor.locks.has(d)).toBe(true);
    bob.close();
    expect(bob.closed?.code).toBe('left');
    t.run(300);
    expect(t.host.game.sim.beams.p2).toBeUndefined();
    expect(t.host.game.salvage.tractor.locks.has(d)).toBe(false);
    expect(t.host.players.map((p) => p.name)).toEqual(['Ann', 'Cat']);
    expect(cat.players.map((p) => p.name)).toEqual(['Ann', 'Cat']);
    expect(left).toEqual(['Bob']);
    // Bob can carry on alone in his copy.
    const tick = bob.game!.sim.tick;
    bob.send('game.pause', {});
    t.run(500);
    expect(bob.game!.sim.paused).toBe(true);
    expect(bob.game!.sim.tick).toBeLessThan(tick + 3);
    t.clients.shift();
    expect(t.differences()).toEqual([]);
  });

  it('when the host leaves or the link dies, the client says why and can play on', () => {
    const t = new Table(newGame());
    const bob = t.join();
    t.run(500);
    const budget = 3;
    t.host.close();
    expect(t.host.game.sim.think.budgetMs).toBe(budget);
    t.run(500);
    expect(bob.closed?.code).toBe('hostLeft');
    expect(bob.game!.sim.think.budgetMs).toBe(budget);
    const tick = bob.game!.sim.tick;
    t.run(1000);
    expect(bob.game!.sim.tick).toBeGreaterThanOrEqual(tick + 19);

    const u = new Table(newGame());
    const cat = u.join();
    u.run(500);
    for (let i = 0; i < 300; i++) {
      u.net.now += 50; // nothing is delivered any more
      u.host.update();
      cat.update();
    }
    expect(cat.closed?.code).toBe('lost');
    expect(u.host.players).toHaveLength(1);
  });

  it('refuses other versions, other content and a full game', () => {
    const t = new Table(newGame(), {}, { tuning: { maxPlayers: 3 }, build: 'abc' });
    const old = t.join('Old', { build: 'abd' });
    const mod = t.join('Mod', { build: 'abc', contentVersion: 'base@0' });
    t.run(200);
    expect([old.closed?.code, mod.closed?.code]).toEqual(['version', 'content']);
    expect(mod.closed?.detail).toContain('base@0');
    const more = ['A', 'B', 'C'].map((n) => t.join(n, { build: 'abc' }));
    t.run(500);
    expect(more.map((c) => c.closed?.code ?? c.status)).toEqual(['playing', 'playing', 'full']);
  });

  it('shares cursors, cameras and names', () => {
    const t = new Table(newGame());
    const bob = t.join('  Bob\u0007\u202e the   very long named player ');
    t.run(500);
    t.host.setPresence({ cursor: { x: 1.234, z: 2 }, camera: { x: 3, z: 4 } });
    bob.setPresence({ cursor: null, camera: { x: 5, z: 6 } });
    t.run(400);
    expect(bob.others()).toEqual([{ id: 'local', name: 'Ann', cursor: { x: 1.23, z: 2 }, camera: { x: 3, z: 4 } }]);
    expect(t.host.others()).toEqual([{ id: 'p2', name: 'Bob the very long na', cursor: null, camera: { x: 5, z: 6 } }]);
    bob.close();
    t.run(100);
    expect(t.host.others()).toEqual([]);
  });
});

describe("two players' beams", () => {
  const aim = (g: Game, playerId: string, entity: number, gentle?: boolean) =>
    g.sim.enqueue({ type: 'beam.aim', playerId, tick: g.sim.tick, data: { target: { x: 0, y: 0 }, entity, gentle } });
  const release = (g: Game, playerId: string) => g.sim.enqueue({ type: 'beam.release', playerId, tick: g.sim.tick, data: {} });

  it('pull different pieces at once, each with its own speed and release', () => {
    const g = newGame({ stream: { spawnRate: 0 } });
    const a = pieceInReach(g, 9, 8);
    const b = pieceInReach(g, -9, 8);
    aim(g, 'local', a);
    g.sim.step();
    aim(g, 'p2', b, true);
    g.sim.step();
    g.sim.step();
    const mine = g.coreEmitter('local')!;
    const theirs = g.coreEmitter('p2')!;
    expect([mine.targets, theirs.targets]).toEqual([[a], [b]]);
    expect(theirs.pullSpeed).toBeLessThan(mine.pullSpeed);
    release(g, 'local');
    g.sim.step();
    expect(g.salvage.tractor.locks.has(a)).toBe(false);
    expect(g.salvage.tractor.locks.has(b)).toBe(true);
    release(g, 'p2');
    g.sim.step();
    g.sim.step();
    expect(g.salvage.tractor.locks.size).toBe(0);
    expect(g.salvage.tractor.emitters.filter((e) => e.mode === 'manual')).toHaveLength(1);
  });

  it('hosting a save lets go of a beam held by someone who is no longer there', () => {
    const g = newGame({ stream: { spawnRate: 0 } });
    aim(g, 'local', pieceInReach(g, 9, 8));
    aim(g, 'p2', pieceInReach(g, -9, 8));
    g.sim.step();
    expect(g.beamHolders()).toEqual(['local', 'p2']);
    new Table(g).run(200);
    expect(g.beamHolders()).toEqual(['local']);
    expect(g.beamOf('p2')).toBeUndefined();
    expect(g.beamOf('local')!.targets).toHaveLength(1);
  });

  it('pool their force on the same piece', () => {
    const g = newGame({ stream: { spawnRate: 0 } });
    const a = pieceInReach(g);
    aim(g, 'local', a);
    aim(g, 'p2', a);
    g.sim.step();
    expect(g.salvage.tractor.locks.get(a)!.emitterIds).toHaveLength(2);
    release(g, 'local');
    g.sim.step();
    expect(g.salvage.tractor.locks.get(a)!.emitterIds).toHaveLength(1);
  });
});

describe('untrusted peers', () => {
  const hello = (g: Game) => JSON.stringify({ t: 'hello', v: 1, content: g.sim.registry.version, build: '', name: 'X' });

  it('malformed, oversized or out-of-order messages end the connection', () => {
    const g = newGame();
    const t = new Table(g);
    const bad = [
      'nonsense',
      '[]',
      '{"t":"cmd","k":"game.pause","d":{}}', // before hello
      '{"t":"hello","v":"1"}',
      `{"t":"hello","v":1,"content":"x","build":"","name":"a","__proto__":{"x":1}}`,
      '['.repeat(50_000),
      `{"t":"hello","v":1,"content":"x","build":"","name":"${'x'.repeat(70_000)}"}`,
    ];
    for (const text of bad) {
      const l = t.link();
      l.send(text);
      t.run(100);
      expect(l.open).toBe(false);
    }
    expect(t.host.players).toHaveLength(1);
    expect(({} as { x?: number }).x).toBeUndefined();
  });

  it('commands are stamped by the host, checked and rate limited', () => {
    const g = newGame();
    const t = new Table(g);
    const l = t.link();
    l.send(hello(g));
    l.send('{"t":"ready"}');
    t.run(100);
    const seen: string[] = [];
    g.sim.events.on('game.paused', (e) => seen.push(e.playerId));
    l.send('{"t":"cmd","k":"game.pause","d":{},"playerId":"local","tick":-5}');
    t.run(100);
    expect(seen).toEqual(['p2']);
    for (const c of ['{"t":"cmd","k":"debug.freeResearch","d":{"on":true}}', '{"t":"cmd","k":"player.left","d":{"name":""}}', '{"t":"cmd","k":"storage.configure","d":{"entity":1,"priority":"x"}}'])
      l.send(c);
    t.run(100);
    expect(t.host.refusedCommands).toBe(3);
    expect(g.research.free).toBe(false);
    for (let i = 0; i < 300; i++) l.send('{"t":"cmd","k":"beam.release","d":{}}');
    t.run(50);
    expect(t.host.refusedCommands).toBeGreaterThan(150);
    expect(l.open).toBe(true);
    for (let i = 0; i < 1000; i++) l.send('{"t":"ping","n":0}');
    t.run(50);
    expect(l.open).toBe(false);
  });

  it('a client refuses nonsense from a host', () => {
    const text = (n: number) => `{"t":"welcome","you":"p2","players":[{"id":"local","name":"H"}],"options":{}}${' '.repeat(n)}`;
    const cases: [string[], string][] = [
      [['{"t":"step","s":1,"c":[["__proto__","x",{}]]}'], 'protocol'],
      [[text(0), 'S1,1,2,0|abc'], 'protocol'],
      [[text(0), 'S1,0,1,0|{"format":1}'], 'joinFailed'],
      [[text(0), 'S1,0,1,0|{"format":1,"ecs":{"maxId":1e12,"aliveCount":0,"dense":[]},"sections":{"station":{"grid":{"width":48,"height":48}}}}'], 'joinFailed'],
    ];
    for (const [messages, code] of cases) {
      const net = new LoopbackNetwork();
      const [a, b] = net.link();
      const c = new ClientSession(b, { name: 'x', contentVersion: 'v', now: () => net.now });
      for (const m of messages) a.send(m);
      net.advance(1);
      expect(c.closed?.code).toBe(code);
      expect(c.game).toBeNull();
    }
  });
});

/** Put a piece of debris within the Core beam's reach. */
function pieceInReach(g: Game, x = 8, z = 8): number {
  const def = g.sim.registry.debris.all().find((d) => !d.wreck)!;
  return g.salvage.field.spawn(def.id, x, z, 0, 0, 0, g.salvage.tick);
}
