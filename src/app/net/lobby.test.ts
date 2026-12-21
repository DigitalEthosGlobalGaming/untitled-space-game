import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LoopbackNetwork, type Transport } from '../../net/transport';
import { FakeBroker, FakePeerConnection, installFakeWeb, ManualClock, settle, until } from './fakeWeb';
import { HostLobby, type HostLobbyOptions } from './hostLobby';
import { CODE_ALPHABET, codeFromHash, joinLink, peerIdOf, randomCode, readCode, showCode } from './joinCode';
import { joinLobby, type JoinLobbyOptions } from './joinLobby';
import { canUsePasswords, cleanPassword, deriveKey, enterLobby, LobbyDoor, makeProof, sameBytes, type DoorLink, type Transcript } from './lobbyAuth';
import { LobbyError } from './lobbyError';

/** Real iterations are for real attackers. */
const iterations = 2;
const PASSWORD = 'hunter2 correct horse';

const problem = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return 'none';
  } catch (e) {
    return e instanceof LobbyError ? e.problem : String(e);
  }
};

describe('join codes', () => {
  it('are six unambiguous characters, all equally likely', () => {
    expect(new Set(CODE_ALPHABET).size).toBe(32);
    for (const c of '01OI') expect(CODE_ALPHABET).not.toContain(c);
    const counts = new Map<string, number>();
    for (let b = 0; b < 256; b++) {
      const code = randomCode((bytes) => bytes.fill(b));
      counts.set(code, (counts.get(code) ?? 0) + 1);
    }
    expect([...counts.values()]).toEqual(Array(32).fill(8));
    expect(readCode(randomCode())).toHaveLength(6);
    expect(randomCode()).not.toBe(randomCode());
  });

  it('are read however they were typed', () => {
    expect(showCode('ABC234')).toBe('ABC-234');
    for (const text of ['ABC-234', 'abc234', ' a b c 2-3-4 ', 'ABC\u2013234', 'https://x.test/game/#join=abc-234']) expect(readCode(text)).toBe('ABC234');
    for (const text of ['', 'ABC-23', 'ABC-2345', 'ABC-230', 'ABC-23I', '<b>234']) expect(readCode(text)).toBeNull();
    // Valid as a PeerJS id.
    expect(peerIdOf('ABC234')).toMatch(/^[A-Za-z0-9]+(?:[ _-][A-Za-z0-9]+)*$/);
  });

  it('travel in the fragment of a link', () => {
    const link = new URL(joinLink('ABC234', { origin: 'https://x.test', pathname: '/game/' }));
    expect(link.href).toBe('https://x.test/game/#join=ABC-234');
    expect(codeFromHash(link.hash)).toBe('ABC234');
    expect(codeFromHash('#join=nonsense')).toBe('');
    expect(codeFromHash('#other')).toBeNull();
    expect(codeFromHash('')).toBeNull();
  });
});

describe('password proofs', () => {
  const salt = new Uint8Array(16).fill(1);
  const base: Transcript = { code: 'ABC234', salt, hostNonce: new Uint8Array(32).fill(2), joinNonce: new Uint8Array(32).fill(3), binding: 'k1|k2' };

  it('depend on the password and on every part of the exchange', async () => {
    const key = await deriveKey(PASSWORD, salt, iterations);
    const proof = await makeProof(key, 'join', base);
    expect(sameBytes(proof, await makeProof(await deriveKey(` ${PASSWORD} `, salt, iterations), 'join', base))).toBe(true);
    const others = [
      makeProof(await deriveKey('hunter3', salt, iterations), 'join', base),
      makeProof(key, 'host', base), // sending the joiner's proof back proves nothing
      makeProof(key, 'join', { ...base, code: 'ABC235' }),
      makeProof(key, 'join', { ...base, salt: new Uint8Array(16) }),
      makeProof(key, 'join', { ...base, hostNonce: new Uint8Array(32) }),
      makeProof(key, 'join', { ...base, joinNonce: new Uint8Array(32) }),
      makeProof(key, 'join', { ...base, binding: 'k1|k3' }),
    ];
    for (const p of await Promise.all(others)) expect(sameBytes(proof, p)).toBe(false);
    expect(key.extractable).toBe(false);
  });

  it('compare whole and treat passwords alike however they are composed', () => {
    expect(sameBytes(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(true);
    expect(sameBytes(new Uint8Array([1, 2]), new Uint8Array([1, 2, 0]))).toBe(false);
    expect(sameBytes(new Uint8Array([1, 2, 0]), new Uint8Array([1, 2]))).toBe(false);
    expect(cleanPassword(' e\u0301 ')).toBe('\u00e9');
  });
});

describe('the door', () => {
  function door(tuning = {}) {
    const net = new LoopbackNetwork();
    const clock = new ManualClock();
    const admitted: Transport[] = [];
    const d = new LobbyDoor({ code: () => 'ABC234', admit: (l) => admitted.push(l), iterations, after: clock.after, now: () => clock.now, tuning });
    /** A connection to it, spoken by hand. */
    const visit = (): { end: Transport; said: Record<string, unknown>[]; say(m: unknown): Promise<void>; hear(n: number): Promise<Record<string, unknown>> } => {
      const [host, end] = net.link();
      const said: Record<string, unknown>[] = [];
      end.onMessage = (t) => said.push(JSON.parse(t) as Record<string, unknown>);
      d.receive(host);
      const pump = async (): Promise<void> => {
        net.advance(1);
        await settle();
        net.advance(1);
      };
      return {
        end,
        said,
        say: async (m) => {
          end.send(typeof m === 'string' ? m : JSON.stringify(m));
          await pump();
        },
        hear: async (n) => {
          await until(() => (net.advance(1), said.length >= n), `message ${n}`);
          return said[n - 1]!;
        },
      };
    };
    return { net, clock, admitted, d, visit };
  }
  const wrong = { a: 'proof', n: 'A'.repeat(43), p: 'A'.repeat(43) };

  it('says nothing but "there is a password" to anyone without it', async () => {
    const t = door();
    t.d.setPassword(PASSWORD);
    const v = t.visit();
    await v.say({ a: 'hi', v: 1 });
    expect(Object.keys(await v.hear(1)).toSorted()).toEqual(['a', 'left', 'n', 's']);
    // Trying to talk to the game right away gets the door shut.
    await v.say({ t: 'hello', v: 1, content: '', build: '', name: 'Eve' });
    expect(v.said.slice(1)).toEqual([{ a: 'bye', why: 'closed' }]);
    expect(v.end.open).toBe(false);
    expect(t.admitted).toEqual([]);
  });

  it('shuts on garbage, oversized messages and other versions', async () => {
    const t = door();
    for (const m of ['x', '[]', 'null', '"hi"', '{"__proto__":{"a":"hi"},"v":1}', JSON.stringify({ a: 'hi', v: 1, x: 'y'.repeat(500) })]) {
      const v = t.visit();
      await v.say(m);
      expect(v.said).toEqual([{ a: 'bye', why: 'closed' }]);
    }
    const old = t.visit();
    await old.say({ a: 'hi', v: 0 });
    expect(old.said).toEqual([{ a: 'bye', why: 'version' }]);
    expect(t.admitted).toEqual([]);
    expect(t.d.waiting).toBe(0);
  });

  it('takes each proof once, on the connection it was made for', async () => {
    const t = door();
    t.d.setPassword(PASSWORD);
    const v = t.visit();
    await v.say({ a: 'hi', v: 1 });
    const lock = await v.hear(1);
    // A proper joiner on another connection; its proof is recorded.
    const [host, end] = t.net.link();
    const recorded: string[] = [];
    const send = end.send.bind(end);
    end.send = (text) => {
      recorded.push(text);
      send(text);
    };
    t.d.receive(host);
    const entering = enterLobby(end, { code: 'ABC234', askPassword: () => Promise.resolve(PASSWORD), iterations, after: t.clock.after });
    let entered = false;
    void entering.then(() => (entered = true));
    await until(() => (t.net.advance(1), entered), 'entering');
    expect(t.admitted).toHaveLength(1);
    expect(recorded.join()).not.toContain('hunter2');
    await v.say(recorded[1]!);
    const again = await v.hear(2);
    expect(again).toMatchObject({ a: 'lock', left: 2 });
    expect(again.n).not.toBe(lock.n);
    expect(t.admitted).toHaveLength(1);
  });

  it('closes a connection after a few wrong passwords and slows down whoever guesses', async () => {
    const t = door();
    t.d.setPassword(PASSWORD);
    const first = t.visit();
    await first.say({ a: 'hi', v: 1 });
    await first.hear(1);
    await first.say(wrong);
    await first.hear(2);
    await first.say(wrong);
    expect(await first.hear(3)).toMatchObject({ a: 'lock', left: 1 });
    await first.say(wrong);
    expect(await first.hear(4)).toEqual({ a: 'bye', why: 'password' });
    // Another connection is no way around the delay, which doubles.
    const next = t.visit();
    await next.say({ a: 'hi', v: 1 });
    await next.hear(1);
    for (const [i, wait] of [0.25, 0.5].entries()) {
      await next.say(wrong);
      await settle();
      expect(next.said).toHaveLength(i + 1);
      t.clock.advance(wait - 0.01);
      await settle();
      t.net.advance(1);
      expect(next.said).toHaveLength(i + 1);
      t.clock.advance(0.02);
      await next.hear(i + 2);
    }
    // In time it is forgiven.
    t.clock.advance(119);
    t.d.setPassword(PASSWORD);
    const later = t.visit();
    await later.say({ a: 'hi', v: 1 });
    await later.hear(1);
    t.clock.advance(119);
    await later.say(wrong);
    expect(await later.hear(2)).toMatchObject({ a: 'lock' });
  });

  it('limits how many may wait, and for how long', async () => {
    const t = door({ maxWaiting: 2 });
    t.d.setPassword(PASSWORD);
    const quiet = t.visit();
    const slow = t.visit();
    await slow.say({ a: 'hi', v: 1 });
    await slow.hear(1);
    const third = t.visit();
    expect(await third.hear(1)).toEqual({ a: 'bye', why: 'busy' });
    t.clock.advance(11);
    expect(await quiet.hear(1)).toEqual({ a: 'bye', why: 'timeout' });
    expect(t.d.waiting).toBe(1);
    t.clock.advance(120);
    expect(await slow.hear(2)).toEqual({ a: 'bye', why: 'timeout' });
    expect(t.d.waiting).toBe(0);
    // Someone who leaves makes room.
    const gone = t.visit();
    gone.end.close();
    t.net.advance(1);
    expect(t.d.waiting).toBe(0);
  });

  it('a changed password counts for those still at the door', async () => {
    const t = door();
    t.d.setPassword('old');
    const [host, end] = t.net.link();
    t.d.receive(host);
    const entering = problem(
      enterLobby(end, {
        code: 'ABC234',
        askPassword: () => {
          t.d.setPassword('new');
          return Promise.resolve('old');
        },
        iterations,
        after: t.clock.after,
      }),
    );
    let done = '';
    void entering.then((p) => (done = p));
    await until(() => (t.net.advance(1), done !== ''), 'refusal');
    expect(done).toBe('changed');
    expect(t.admitted).toEqual([]);
  });

  it('a joiner is not fooled by a lobby that does not know the password', async () => {
    const lock = { a: 'lock', s: 'A'.repeat(22), n: 'A'.repeat(43), left: 3 };
    for (const answer of [{ a: 'ok', p: 'A'.repeat(43) }, { a: 'ok' }, { a: 'open' }]) {
      const net = new LoopbackNetwork();
      const [fake, end] = net.link();
      let n = 0;
      const heard: string[] = [];
      fake.onMessage = (text) => {
        heard.push(text);
        fake.send(JSON.stringify(n++ === 0 ? lock : answer));
      };
      let done = '';
      void problem(enterLobby(end, { code: 'ABC234', askPassword: () => Promise.resolve(PASSWORD), iterations })).then((p) => (done = p));
      await until(() => (net.advance(1), done !== ''), 'refusal');
      expect(done).toBe('fake');
      expect(end.open).toBe(false);
      expect(heard.join()).not.toContain(PASSWORD);
    }
  });

  it('refuses to do passwords without WebCrypto rather than doing something weaker', async () => {
    const real = Object.getOwnPropertyDescriptor(crypto, 'subtle');
    Object.defineProperty(crypto, 'subtle', { value: undefined, configurable: true });
    try {
      expect(canUsePasswords()).toBe(false);
      const t = door();
      expect(() => t.d.setPassword(PASSWORD)).toThrow('insecure');
      expect(await problem(deriveKey(PASSWORD, new Uint8Array(16)))).toBe('insecure');
    } finally {
      if (real) Object.defineProperty(crypto, 'subtle', real);
      else delete (crypto as unknown as Record<string, unknown>).subtle;
    }
    expect(canUsePasswords()).toBe(true);
  });
});

describe('the lobby, through the real PeerJS', () => {
  let broker = new FakeBroker();
  let restore: () => void;
  let clock = new ManualClock();
  const lobbies: HostLobby[] = [];
  beforeAll(() => (restore = installFakeWeb(() => broker)));
  afterAll(() => restore());
  beforeEach(() => {
    broker = new FakeBroker();
    clock = new ManualClock();
    FakePeerConnection.all.length = 0;
    FakePeerConnection.blocked = FakePeerConnection.tampered = false;
  });
  afterEach(() => {
    for (const l of lobbies.splice(0)) l.close();
  });

  function host(opts: Partial<HostLobbyOptions> = {}) {
    const admitted: Transport[] = [];
    const lobby = new HostLobby({ admit: (l) => admitted.push(l), iterations, after: clock.after, now: () => clock.now, ...opts });
    lobbies.push(lobby);
    const steps: string[] = [];
    lobby.onChange = () => {
      const s = lobby.state;
      steps.push(s.step === 'open' ? (s.online ? 'online' : 'offline') : s.step);
    };
    return { lobby, admitted, steps };
  }
  async function openHost(password = '', opts: Partial<HostLobbyOptions> = {}) {
    const t = host(opts);
    t.lobby.setPassword(password);
    t.lobby.open();
    await until(() => t.lobby.state.step === 'open', 'lobby');
    return { ...t, code: (t.lobby.state as { code: string }).code };
  }
  const join = (code: string, opts: Partial<JoinLobbyOptions> = {}): Promise<Transport> =>
    joinLobby(code, { askPassword: () => Promise.reject(new Error('asked for a password')), iterations, after: clock.after, ...opts });

  it('contacts nobody until it is opened', async () => {
    host();
    await settle();
    expect(broker.connects).toBe(0);
  });

  it('one code brings in several players, over plain text channels', async () => {
    const t = await openHost();
    const a = await join(t.code);
    const b = await join(t.code);
    await until(() => t.admitted.length === 2);
    const heard: string[] = [];
    t.admitted[0]!.onMessage = (m) => heard.push(m);
    const big = `S1|${'ab"\u00e9'.repeat(15_000)}`;
    for (const m of ['one', big, 'two']) a.send(m);
    await until(() => heard.length === 3);
    expect(heard).toEqual(['one', big, 'two']);
    t.admitted[1]!.send('hello');
    const back: string[] = [];
    b.onMessage = (m) => back.push(m);
    await until(() => back.length === 1);
    // Exactly what we sent: PeerJS adds nothing.
    expect(FakePeerConnection.all.flatMap((p) => p.channel?.sent ?? [])).toContain(big);
    // Joiners are done with the broker.
    expect([...broker.clients.keys()]).toEqual([peerIdOf(t.code)]);
  });

  it('uses the ICE servers PeerJS ships with unless told otherwise', async () => {
    await openHost().then((t) => join(t.code));
    const urls = (pc: FakePeerConnection): unknown => pc.config.iceServers!.flatMap((s) => s.urls);
    expect(urls(FakePeerConnection.all[0]!)).toEqual(['stun:stun.l.google.com:19302', 'turn:eu-0.turn.peerjs.com:3478', 'turn:us-0.turn.peerjs.com:3478']);
    FakePeerConnection.all.length = 0;
    const tuning = { iceServers: [{ urls: 'turn:turn.example.org', username: 'u', credential: 'c' }], broker: { host: 'broker.example.org', port: 9000, path: '/p', key: 'k', secure: false } };
    const own = await openHost('', { tuning });
    await join(own.code, { tuning });
    expect(FakePeerConnection.all.map(urls)).toEqual([['turn:turn.example.org'], ['turn:turn.example.org']]);
    expect(broker.seen.at(-1)).toBeDefined();
    expect(broker.seen.some((s) => s.startsWith('ws://broker.example.org:9000/p/peerjs?key=k&'))).toBe(true);
  });

  it('lets in with the password, and the broker never sees it', async () => {
    const t = await openHost(PASSWORD);
    const asked: unknown[] = [];
    const link = await join(t.code, {
      askPassword: (q) => {
        asked.push(q);
        return Promise.resolve(asked.length === 1 ? 'wrong' : PASSWORD);
      },
    });
    expect(asked).toEqual([
      { again: false, left: 3 },
      { again: true, left: 2 },
    ]);
    expect(link.open).toBe(true);
    await until(() => t.admitted.length === 1);
    const everything = JSON.stringify([broker.seen, FakePeerConnection.all.map((p) => p.channel?.sent)]);
    for (const secret of [PASSWORD, encodeURIComponent(PASSWORD), btoa(PASSWORD)]) expect(everything).not.toContain(secret);
    // Changed for later joiners; whoever is in stays.
    t.lobby.setPassword('');
    await join(t.code);
    expect(link.open).toBe(true);
  });

  it('three wrong passwords end it', async () => {
    const t = await openHost(PASSWORD);
    expect(await problem(join(t.code, { askPassword: () => Promise.resolve('nope') }))).toBe('password');
    expect(t.admitted).toEqual([]);
  });

  it('a broker sitting in the middle cannot pass proofs along', async () => {
    const t = await openHost(PASSWORD);
    FakePeerConnection.tampered = true;
    expect(await problem(join(t.code, { askPassword: () => Promise.resolve(PASSWORD) }))).toBe('password');
    expect(t.admitted).toEqual([]);
  });

  it('says why joining failed', async () => {
    const t = await openHost();
    expect(await problem(join('ZZZ999'))).toBe('noGame');
    FakePeerConnection.blocked = true;
    expect(await problem(join(t.code))).toBe('noPath');
    FakePeerConnection.blocked = false;
    broker.down = true;
    expect(await problem(join(t.code))).toBe('noBroker');
    broker.down = false;
    broker.silent = true;
    const waiting = problem(join(t.code));
    await settle();
    clock.advance(16);
    expect(await waiting).toBe('noBroker');
    broker.silent = false;
    // The broker takes the offer, and nobody ever answers.
    const relay = broker.relay.bind(broker);
    broker.relay = () => undefined;
    const unanswered = problem(join(t.code));
    await settle();
    clock.advance(26);
    expect(await unanswered).toBe('timeout');
    broker.relay = relay;
    t.lobby.close();
    expect(await problem(join(t.code))).toBe('noGame');
  });

  it('can be cancelled at any time', async () => {
    const t = await openHost(PASSWORD);
    const stop = new AbortController();
    let asked = false;
    const joining = problem(
      join(t.code, {
        signal: stop.signal,
        askPassword: () => {
          asked = true;
          return new Promise(() => undefined);
        },
      }),
    );
    await until(() => asked);
    stop.abort();
    expect(await joining).toContain('AbortError');
    const early = new AbortController();
    const second = problem(join(t.code, { signal: early.signal }));
    early.abort();
    expect(await second).toContain('AbortError');
    await settle();
    expect([...broker.clients.keys()]).toEqual([peerIdOf(t.code)]);
  });

  it('picks another code when one is taken', async () => {
    const codes = ['AAAAAA', 'AAAAAA', 'BBBBBB'];
    const makeCode = (): string => codes.shift()!;
    await openHost('', { makeCode });
    const second = await openHost('', { makeCode });
    expect(second.code).toBe('BBBBBB');
    // Never one free: give up instead of trying forever.
    const third = host({ makeCode: () => 'AAAAAA' });
    third.lobby.open();
    await until(() => third.lobby.state.step === 'closed');
    expect(third.lobby.state).toEqual({ step: 'closed', problem: 'noBroker' });
  });

  it('survives losing the broker: players stay, and the same code comes back', async () => {
    const t = await openHost();
    const link = await join(t.code);
    await until(() => t.admitted.length === 1);
    broker.down = true;
    broker.drop();
    expect(t.lobby.state).toEqual({ step: 'open', code: t.code, online: false });
    const before = broker.connects;
    // 1 + 2 + 5 + 10 + 20 s of growing waits.
    for (const wait of [1, 2, 5, 10, 20]) {
      clock.advance(wait - 0.1);
      await settle();
      const tries = broker.connects;
      clock.advance(0.2);
      await settle();
      expect(broker.connects).toBe(tries + 1);
    }
    expect(broker.connects).toBe(before + 5);
    // A stranger grabbed the code meanwhile: keep trying for it.
    broker.down = false;
    broker.clients.set(peerIdOf(t.code), { token: 'other', socket: null as never });
    clock.advance(30);
    await settle();
    expect(t.lobby.state).toMatchObject({ step: 'open', online: false });
    broker.clients.clear();
    clock.advance(61);
    await until(() => t.lobby.state.step === 'open' && t.lobby.state.online);
    expect(t.lobby.state).toEqual({ step: 'open', code: t.code, online: true });
    const heard: string[] = [];
    t.admitted[0]!.onMessage = (m) => heard.push(m);
    link.send('still here');
    await until(() => heard.length === 1);
    await join(t.code);
    await until(() => t.admitted.length === 2);
    expect(new Set(t.steps)).toEqual(new Set(['closed', 'opening', 'online', 'offline']));
  });

  it('tries again when the broker stops answering', async () => {
    const t = await openHost();
    broker.silent = true;
    broker.drop();
    clock.advance(1.1);
    await settle();
    broker.silent = false;
    clock.advance(15); // the silent try is given up
    clock.advance(2.1);
    await until(() => t.lobby.state.step === 'open' && t.lobby.state.online);
    expect(t.lobby.state).toEqual({ step: 'open', code: t.code, online: true });
  });

  it('says why it could not open, and can try again', async () => {
    broker.down = true;
    const t = host();
    t.lobby.open();
    await until(() => t.lobby.state.step === 'closed');
    expect(t.lobby.state).toEqual({ step: 'closed', problem: 'noBroker' });
    broker.down = false;
    t.lobby.open();
    await until(() => t.lobby.state.step === 'open');
    expect(t.steps).toEqual(['opening', 'closed', 'opening', 'online']);
  });

  it('closing turns away those at the door and leaves the players alone', async () => {
    const t = await openHost(PASSWORD);
    const link = await join(t.code, { askPassword: () => Promise.resolve(PASSWORD) });
    let asked = false;
    const waiting = problem(
      join(t.code, {
        askPassword: () => {
          asked = true;
          return new Promise(() => undefined);
        },
      }),
    );
    await until(() => asked);
    t.lobby.close();
    expect(await waiting).toBe('closed');
    await settle();
    expect(broker.clients.size).toBe(0);
    expect(link.open).toBe(true);
    // Open again: a new code, the same password.
    t.lobby.open();
    await until(() => t.lobby.state.step === 'open');
    expect((t.lobby.state as { code: string }).code).not.toBe(t.code);
    expect(t.lobby.password).toBe(PASSWORD);
  });

  it('ignores whatever else the broker relays', async () => {
    const t = await openHost();
    const link = await join(t.code);
    await until(() => t.admitted.length === 1);
    const { socket } = broker.clients.get(peerIdOf(t.code))!;
    const pcs = FakePeerConnection.all.length;
    const sdp = { type: 'offer', sdp: 'x' };
    const offer = { sdp, type: 'data', connectionId: 'c', serialization: 'raw', label: 'l', reliable: true };
    const junk: unknown[] = [
      null,
      5,
      { type: 'OFFER' },
      { type: 'OFFER', src: 'eve', payload: null },
      { type: 'OFFER', src: 'eve', payload: { ...offer, type: 'media' } },
      { type: 'OFFER', src: 'eve', payload: { ...offer, serialization: 'binary' } },
      { type: 'OFFER', src: 'eve', payload: { ...offer, serialization: 'constructor' } },
      { type: 'CANDIDATE', src: 'eve', payload: { connectionId: 'nobody', candidate: {} } },
      { type: 'LEAVE', src: 'eve' },
      { type: 'WHAT' },
    ];
    for (const m of junk) socket.tell(m);
    await settle();
    expect(FakePeerConnection.all).toHaveLength(pcs);
    expect(link.open).toBe(true);
    expect(t.lobby.state).toMatchObject({ online: true });
    // A flood of offers makes only so many connections, and they don't last.
    for (let i = 0; i < 50; i++) socket.tell({ type: 'OFFER', src: `eve${i}`, payload: { ...offer, connectionId: `c${i}` } });
    await settle();
    expect(FakePeerConnection.all).toHaveLength(pcs + 8);
    clock.advance(26);
    await join(t.code);
    await until(() => t.admitted.length === 2);
  });

  it('names a connection the same on both ends', async () => {
    const t = await openHost();
    const link: DoorLink = await join(t.code);
    await until(() => t.admitted.length === 1);
    expect(link.binding).toMatch(/^sha-256 k\d+\|sha-256 k\d+$/);
    expect((t.admitted[0] as DoorLink).binding).toBe(link.binding);
  });
});
