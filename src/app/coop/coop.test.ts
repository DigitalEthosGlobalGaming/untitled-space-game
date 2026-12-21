import * as THREE from 'three';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { CameraRig } from '../../render/cameraRig';
import { loadBaseContent } from '../../content';
import { Game } from '../../game/game';
import { ClientSession } from '../../net/clientSession';
import { makeCommand, type Command } from '../../net/commands';
import { HostSession } from '../../net/hostSession';
import { hashGame } from '../../net/stateHash';
import { LoopbackNetwork, type Transport } from '../../net/transport';
import { snapshotSim } from '../../save/serializer';
import { MemoryBackend, SaveStore } from '../../save/store';
import { initRapier } from '../../sim/physics/rapier';
import { CursorSmoother, groundToScreen, PLAYER_COLORS, PlayerColors } from '../../ui/coop/presenceModel';
import type { StepDriver } from '../session';
import { guestIdentity, saveGuestCopy, startFromSlot, startNew } from '../startGame';
import { LobbyError } from '../net/lobbyError';
import { CodeError } from '../net/sdpCode';
import { CoopGame, type CoopHost, type CoopHudLike } from './coopGame';
import { InviteFlow } from './inviteFlow';
import { JoinFlow } from './joinFlow';
import { PlayerProfile } from './profile';
import { closedText, troubleText } from './text';

beforeAll(() => initRapier());
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup.splice(0).toReversed()) fn();
});

const content = loadBaseContent().registry.version;
const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

/** What CoopGame needs of a GameSession, driven by hand. */
class FakeSession implements CoopHost {
  onFrame: CoopHost['onFrame'] = null;
  rebuilding = false;
  driver: StepDriver = {};
  role: string | null = null;
  menuPauses = true;
  rebuilds = 0;
  readonly game: Game;
  constructor(game: Game) {
    this.game = game;
  }
  setDriver(d: StepDriver): void {
    this.driver.dispose?.();
    this.driver = d;
  }
  setCoop(role: 'host' | 'client' | null): void {
    this.role = role;
  }
  setMenuPauses(on: boolean): void {
    this.menuPauses = on;
  }
  rebuild(): Promise<void> {
    this.rebuilds++;
    return Promise.resolve();
  }
  send(type: 'game.pause' | 'game.resume', playerId: string): void {
    this.driver.send!(makeCommand(type, {}, playerId, this.game.sim.tick) as Command, this.game);
  }
}

class FakeHud implements CoopHudLike {
  readonly colors = new PlayerColors();
  readonly messages: string[] = [];
  trouble: string | null = null;
  names: string[] = [];
  disposed = false;
  setPlayers(players: readonly { id: string; name: string }[]): void {
    this.names = players.map((p) => p.name);
    this.colors.sync(players.map((p) => p.id));
  }
  message(text: string): void {
    this.messages.push(text);
  }
  setTrouble(text: string | null): void {
    this.trouble = text;
  }
  drawCursors(): void {}
  dispose(): void {
    this.disposed = true;
  }
}

/** Host and guest, each as the app runs them, connected through the real lobby flows. */
async function table() {
  const net = new LoopbackNetwork({ latencyMs: 20 });
  const now = (): number => net.now;
  const game = new Game({ seed: 'lobby' });
  game.newGame();
  cleanup.push(() => game.dispose());
  const hostNet = new HostSession(game, { name: 'Ann', now, build: 'x' });
  const [hostEnd, guestEnd] = net.link();

  let toHost: (code: string) => void = () => undefined;
  const invites = new InviteFlow({
    check: (c) => {
      if (c !== 'Rcode') throw new CodeError('Bad code.');
    },
    accept: (link) => hostNet.accept(link),
    connect: async (signalling) => {
      await signalling.exchange('Hcode');
      return hostEnd;
    },
  });
  let tick = (): void => undefined;
  const join = new JoinFlow({
    lobby: () => Promise.reject(new Error('not used')),
    connect: async (signalling) => {
      expect(await signalling.offer()).toBe('Hcode');
      const replied = new Promise<void>((resolve) => (toHost = () => resolve()));
      await signalling.answer('Rcode');
      await replied;
      return guestEnd;
    },
    createSession: (link: Transport) => new ClientSession(link, { name: 'Bob', now, build: 'x', contentVersion: content }),
    every: (fn) => {
      tick = fn;
      return () => (tick = () => undefined);
    },
  });
  const hostSide = new FakeSession(game);
  const hostHud = new FakeHud();
  const host = new CoopGame({ session: hostSide, net: hostNet, hud: hostHud, invites });
  cleanup.push(() => host.end());

  const run = (ms: number, sides: FakeSession[] = [hostSide]): void => {
    for (let i = 0; i < ms / 25; i++) {
      net.advance(25);
      tick();
      for (const s of sides) s.driver.frame?.(s.game);
    }
  };
  return { net, invites, join, host, hostNet, hostSide, hostHud, run, replyArrived: () => toHost('') };
}

async function joined() {
  const t = await table();
  let client: ClientSession | null = null;
  t.join.onReady = (s) => (client = s);
  void t.invites.start();
  await flush();
  void t.join.start('Hcode');
  await flush();
  t.invites.reply('Rcode');
  t.replyArrived();
  await flush();
  t.run(2000);
  const guestNet = client as ClientSession | null;
  if (!guestNet?.game) throw new Error(`not joined: ${JSON.stringify(t.join.state)}`);
  cleanup.push(() => guestNet.game?.dispose());
  const guestSide = new FakeSession(guestNet.game);
  const guestHud = new FakeHud();
  const closed: { why: string; intact: boolean }[] = [];
  const guest = new CoopGame({ session: guestSide, net: guestNet, hud: guestHud, onClosed: (why, intact) => closed.push({ why, intact }) });
  cleanup.push(() => guest.end());
  return { ...t, guestNet, guestSide, guestHud, guest, closed, both: [t.hostSide, guestSide] };
}

describe('lobby', () => {
  it('goes from invite to a shared station, step by step', async () => {
    const t = await table();
    const steps: string[] = [];
    t.join.onChange = () => {
      if (steps.at(-1) !== t.join.state.step) steps.push(t.join.state.step);
    };
    void t.invites.start();
    await flush();
    expect(t.invites.state).toEqual({ step: 'invite', code: 'Hcode', error: null });
    void t.join.start('Hcode');
    await flush();
    expect(t.join.state).toEqual({ step: 'reply', code: 'Rcode' });
    // A wrong reply can be corrected without a new invite.
    t.invites.reply('nonsense');
    expect(t.invites.state).toMatchObject({ step: 'invite', code: 'Hcode', error: 'Bad code.' });
    t.invites.reply('Rcode');
    expect(t.invites.state.step).toBe('connecting');
    t.replyArrived();
    await flush();
    expect(t.invites.state).toEqual({ step: 'idle', error: null });
    t.run(2000);
    expect(steps).toEqual(['preparing', 'reply', 'loading', 'ready']);
    expect(t.join.busy).toBe(false);
  });

  it('can be cancelled at each step, and a late connection is closed', async () => {
    const net = new LoopbackNetwork();
    const [a, b] = net.link();
    let connected: (t: Transport) => void = () => undefined;
    let reply = false;
    const join = new JoinFlow({
    lobby: () => Promise.reject(new Error('not used')),
      connect: async (s) => {
        if (reply) await s.answer('R');
        return new Promise((resolve) => (connected = resolve));
      },
      createSession: (link) => new ClientSession(link, { name: '', now: () => net.now, contentVersion: content }),
      every: () => () => undefined,
    });
    for (const step of ['preparing', 'reply', 'loading']) {
      reply = step !== 'preparing';
      void join.start('H');
      await flush();
      if (step === 'loading') connected(a);
      await flush();
      expect(join.state.step).toBe(step);
      join.cancel();
      expect(join.state).toEqual({ step: 'start', error: null });
      expect(join.busy).toBe(false);
      if (step !== 'loading') continue;
      net.advance(1);
      expect([a.open, b.open]).toEqual([false, false]);
    }
    const [late] = net.link();
    void join.start('H');
    await flush();
    join.cancel();
    connected(late);
    await flush();
    expect(late.open).toBe(false);
    expect(join.state.step).toBe('start');
  });

  it('with a join code: asks for the password as often as needed, then downloads', async () => {
    const t = await table();
    const [a, b] = t.net.link();
    const steps: unknown[] = [];
    const tried: string[] = [];
    const join = new JoinFlow({
      lobby: async (code, ask) => {
        expect(code).toBe('ABC234');
        for (let left = 3; ; left--) {
          tried.push(await ask({ again: left < 3, left }));
          if (tried.at(-1) === 'right') break;
          if (left === 1) throw new LobbyError('password');
        }
        t.hostNet.accept(a);
        return b;
      },
      connect: () => Promise.reject(new Error('not used')),
      createSession: (link) => new ClientSession(link, { name: 'Bob', now: () => t.net.now, build: 'x', contentVersion: content }),
      every: () => () => undefined,
    });
    join.onChange = () => steps.push(join.state.step);
    void join.join('ABC234');
    await flush();
    expect(join.state).toEqual({ step: 'password', again: false, left: 3 });
    join.password('no');
    expect(join.state.step).toBe('connecting');
    await flush();
    expect(join.state).toEqual({ step: 'password', again: true, left: 2 });
    join.password('right');
    await flush();
    expect(join.state.step).toBe('loading');
    expect(steps).toEqual(['connecting', 'password', 'connecting', 'password', 'connecting', 'loading']);
    join.cancel();
    expect(join.state).toEqual({ step: 'start', error: null });
    // Out of tries.
    void join.join('ABC234');
    for (const _ of [1, 2, 3]) {
      await flush();
      join.password('no');
    }
    await flush();
    expect(join.state).toEqual({ step: 'start', error: 'Wrong password.' });
    expect(join.busy).toBe(false);
  });

  it('says why joining failed and lets the player try again', async () => {
    const t = await table();
    const [a, b] = t.net.link();
    t.hostNet.accept(a);
    const join = new JoinFlow({
    lobby: () => Promise.reject(new Error('not used')),
      connect: () => Promise.resolve(b),
      createSession: (link) => new ClientSession(link, { name: 'Old', now: () => t.net.now, build: 'other', contentVersion: content }),
      every: () => () => undefined,
    });
    await join.start('H');
    t.run(200);
    expect(join.state).toMatchObject({ step: 'start', error: expect.stringContaining('different version') });
    expect(join.busy).toBe(false);
  });
});

describe('two running games through the app’s driver', () => {
  it('stay identical, pause for everyone, and tell who did what', async () => {
    const t = await joined();
    t.run(1500, t.both);
    expect(t.hostHud.names).toEqual(['Ann', 'Bob']);
    expect(t.hostHud.messages).toContain('Bob joined');
    // Nobody is told about themselves.
    expect(t.guestHud.messages).not.toContain('Bob joined');
    expect([t.hostSide.role, t.guestSide.role]).toEqual(['host', 'client']);
    // With company, an open menu must not stop the world.
    expect([t.hostSide.menuPauses, t.guestSide.menuPauses]).toEqual([false, false]);
    t.guestSide.send('game.pause', t.guestNet.playerId);
    t.run(500, t.both);
    expect([t.hostSide.game.sim.paused, t.guestSide.game.sim.paused]).toEqual([true, true]);
    expect(t.hostHud.messages).toContain('Bob paused the game');
    t.hostSide.send('game.resume', 'local');
    t.run(500, t.both);
    expect(t.guestHud.messages).toContain('Ann resumed the game');
    // Stop the host's clock and let the guest play out what it has.
    t.run(1500, [t.guestSide]);
    expect(t.guestNet.stalled).toBe(true);
    expect(hashGame(t.guestSide.game)).toBe(hashGame(t.hostSide.game));
    expect(t.host.rows().map((r) => [r.name, r.you, r.joining, r.ping !== null])).toEqual([['Ann', true, false, false], ['Bob', false, false, true]]);
    expect(t.guest.rows()[0]!.color).toBe(t.host.rows()[0]!.color);
  });

  it('a resync rebuilds the guest’s views once the new state is in', async () => {
    const t = await joined();
    t.run(500, t.both);
    let gridSeen: unknown = null;
    t.guestSide.rebuild = function (this: FakeSession) {
      this.rebuilds++;
      gridSeen = this.game.station.grid;
      return Promise.resolve();
    };
    const before = t.guestSide.game.station.grid;
    t.guestSide.game.sim.rng.next(); // now it differs from the host's
    t.run(15_000, t.both);
    expect(t.guestSide.rebuilds).toBe(1);
    expect(gridSeen).not.toBe(before);
    expect(gridSeen).toBe(t.guestSide.game.station.grid);
    expect(t.guestNet.resyncing).toBe(false);
  });

  it('holds the guest’s game still when the host leaves, and offers to go on', async () => {
    const t = await joined();
    t.run(500, t.both);
    t.hostSide.driver.dispose!();
    t.run(500, [t.guestSide]);
    expect(t.closed).toEqual([{ why: 'Ann has left.', intact: true }]);
    expect(t.guestHud.disposed).toBe(true);
    expect(t.guest.ended).toBe(true);
    const { tick } = t.guestSide.game.sim;
    t.run(500, [t.guestSide]);
    expect(t.guestSide.game.sim.tick).toBe(tick);
  });

  it('a host alone again gets the pausing menu back; the kicked guest is told', async () => {
    const t = await joined();
    t.run(500, t.both);
    t.hostNet.kick(t.guestNet.playerId);
    t.run(300, t.both);
    expect(t.hostSide.menuPauses).toBe(true);
    expect(t.hostHud.messages).toContain('Bob left');
    expect(t.closed[0]!.why).toBe('Ann removed you from the game.');
  });

  it('leaving on purpose asks nothing', async () => {
    const t = await joined();
    t.guest.end();
    t.guestSide.driver.dispose!();
    t.run(300, [t.hostSide]);
    expect(t.closed).toEqual([]);
    expect(t.hostHud.names).toEqual(['Ann']);
  });
});

describe('a guest’s saves', () => {
  it('are games of their own and leave every existing slot alone', async () => {
    const db = new MemoryBackend();
    const saves = new SaveStore(db);
    const mine = await startNew(saves);
    cleanup.push(() => mine.game.dispose());
    await saves.autosave(mine.who, snapshotSim(mine.game.sim));
    await saves.saveNew(mine.who, 'Mine', snapshotSim(mine.game.sim));
    const before = new Map(db.snapshots);

    // The host's station, with a guest's beam held in it.
    const { game } = await startNew(saves);
    cleanup.push(() => game.dispose());
    const piece = game.salvage.field.spawn('rubble', game.coreX, game.coreZ + 15, 0, 0, 0, game.sim.tick, 0, 0, 0);
    game.sim.enqueue(makeCommand('beam.aim', { target: { x: 0, y: 0 }, entity: piece }, 'p2', game.sim.tick) as Command);
    game.sim.step();
    expect(game.beamHolders()).toEqual(['p2']);
    expect(game.coreEmitter()!.targets).toEqual([piece]);
    const who = guestIdentity('Ann');
    expect(who.name).toBe("Ann's station");
    const meta = await saveGuestCopy(saves, who, '', snapshotSim(game.sim));
    // Staying on after the host left: autosaves go to a slot of its own too.
    const auto = await saves.autosave(who, snapshotSim(game.sim));
    expect(new Set([mine.who.gameId, who.gameId]).size).toBe(2);
    for (const [slot, snap] of before) expect(db.snapshots.get(slot)).toBe(snap);
    expect(db.snapshots.size).toBe(before.size + 2);
    expect([...before.keys()]).not.toContain(auto.slot);

    const again = await startFromSlot(saves, meta.slot);
    cleanup.push(() => again.game.dispose());
    again.game.sim.step();
    // Nobody is left to let go of that beam.
    expect(again.game.beamHolders()).toEqual([]);
    expect(again.game.coreEmitter()!.targets).toEqual([]);
  });
});

describe('presence', () => {
  it('gives everyone the same distinct colours and keeps them', () => {
    const a = new PlayerColors();
    a.sync(['local', 'p2', 'p3']);
    const b = new PlayerColors();
    b.sync(['local', 'p3']);
    expect(a.of('p3')).toBe(b.of('p3'));
    const third = a.of('p3');
    a.sync(['local', 'p3', 'p8']);
    expect(a.of('p3')).toBe(third);
    expect(new Set(['local', 'p3', 'p8'].map((id) => a.of(id))).size).toBe(3);
    // p7 would start on the host's colour.
    a.sync(['local', `p${PLAYER_COLORS.length + 1}`]);
    expect(a.of(`p${PLAYER_COLORS.length + 1}`)).not.toBe(a.of('local'));
  });

  it('puts a cursor where the pointer is, at any camera rotation', () => {
    const W = 1280;
    const H = 720;
    const rig = new CameraRig();
    rig.camera.aspect = W / H;
    rig.camera.updateProjectionMatrix();
    for (const yaw of [0, 1, Math.PI / 2, 2.5, -2]) {
      rig.pose = { x: 5, z: -3, distance: 30, yaw };
      rig.update(0.016);
      rig.camera.updateMatrixWorld();
      const m = new THREE.Matrix4().multiplyMatrices(rig.camera.projectionMatrix, rig.camera.matrixWorldInverse).elements;
      const ground = new THREE.Vector3();
      expect(rig.screenToGround(900, 200, W, H, ground)).toBe(true);
      const p = groundToScreen(m, ground.x, ground.z, W, H)!;
      expect(p.x).toBeCloseTo(900, 1);
      expect(p.y).toBeCloseTo(200, 1);
      expect(groundToScreen(m, 5 + Math.sin(yaw) * 500, -3 + Math.cos(yaw) * 500, W, H)).toBeNull();
    }
  });

  it('glides between updates, jumps far ones and drops hidden cursors', () => {
    const s = new CursorSmoother();
    const at = (x: number | null) => [{ id: 'p2', name: 'Bob', cursor: x === null ? null : { x, z: 0 }, camera: { x: 0, z: 0 } }];
    expect(s.update(at(0), 0.016)[0]!.x).toBe(0);
    const x = s.update(at(4), 0.016)[0]!.x;
    expect(x).toBeGreaterThan(0);
    expect(x).toBeLessThan(4);
    expect(s.update(at(100), 0.016)[0]!.x).toBe(100);
    expect(s.update(at(null), 0.016)).toEqual([]);
  });

  it('words and names', () => {
    expect(troubleText({ stalled: true, resyncing: true }, 'Ann')).toBe('Catching up with Ann');
    expect(troubleText({ stalled: true, resyncing: false }, 'Ann')).toBe('Waiting for Ann');
    expect(troubleText({ stalled: false, resyncing: false }, 'Ann')).toBeNull();
    expect(closedText({ code: 'lost', detail: '' }, 'Ann')).toBe('Lost the connection to Ann.');
    const kept = new Map<string, string>();
    const store = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    new PlayerProfile(store).name = '  Zoë\u0000   the   longest-name-ever ';
    expect(new PlayerProfile(store).name).toBe('Zoë the longest-name');
    expect(new PlayerProfile(null).name).toBe('');
  });
});
