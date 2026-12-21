/**
 * Test stand-ins for what PeerJS and the lobby need from a browser: a WebSocket that leads to an
 * in-memory PeerJS broker, WebRTC between fake browsers, and a clock moved by hand. The tests
 * run the real PeerJS on top of these.
 */
import type { After } from './lobbyAuth';

const soon = (fn: () => void): void => queueMicrotask(fn);

/** Let everything that is under way (promises, WebCrypto) settle. */
export async function until(done: () => boolean, what = 'condition'): Promise<void> {
  const end = performance.now() + 2000;
  while (!done()) {
    if (performance.now() > end) throw new Error(`timed out waiting for: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

export async function settle(): Promise<void> {
  for (let i = 0; i < 12; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

export class ManualClock {
  now = 0;
  private timers: { at: number; fn: () => void }[] = [];

  readonly after: After = (ms, fn) => {
    const t = { at: this.now + ms, fn };
    this.timers.push(t);
    return () => (this.timers = this.timers.filter((x) => x !== t));
  };

  advance(seconds: number): void {
    const end = this.now + seconds * 1000;
    for (;;) {
      const next = this.timers.filter((t) => t.at <= end).toSorted((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.now = next.at;
      this.timers = this.timers.filter((t) => t !== next);
      next.fn();
    }
    this.now = end;
  }
}

// ------------------------------------------------------------------ broker

interface BrokerMessage {
  type: string;
  src?: string;
  dst?: string;
  payload?: Record<string, unknown>;
}

export class FakeBroker {
  /** Not reachable at all. */
  down = false;
  /** Accepts connections and never says a word. */
  silent = false;
  readonly clients = new Map<string, { socket: FakeSocket; token: string }>();
  /** Everything it ever got to see. */
  readonly seen: string[] = [];
  connects = 0;

  readonly Socket: typeof FakeSocket;

  constructor() {
    // oxlint-disable-next-line typescript/no-this-alias
    const broker = this;
    this.Socket = class extends FakeSocket {
      constructor(url: string) {
        super(url, broker);
      }
    } as unknown as typeof FakeSocket;
  }

  arrive(socket: FakeSocket): void {
    if (socket.readyState === 3) return; // closed before it got here
    this.connects++;
    this.seen.push(socket.url);
    if (this.down) return socket.end();
    socket.readyState = 1;
    socket.onopen?.({});
    if (this.silent) return;
    const taken = this.clients.get(socket.id);
    if (taken && taken.token !== socket.token) return socket.tell({ type: 'ID-TAKEN', payload: { msg: 'ID is taken' } });
    this.clients.set(socket.id, { socket, token: socket.token });
    socket.tell({ type: 'OPEN' });
  }

  relay(from: FakeSocket, text: string): void {
    this.seen.push(text);
    const m = JSON.parse(text) as BrokerMessage;
    if (m.type === 'HEARTBEAT' || !m.dst) return;
    const to = this.clients.get(m.dst);
    if (to) to.socket.tell({ type: m.type, src: from.id, dst: m.dst, payload: m.payload });
    else from.tell({ type: 'EXPIRE', src: m.dst, dst: from.id });
  }

  /** Every link to the broker breaks. */
  drop(): void {
    const all = [...this.clients.values()];
    this.clients.clear();
    for (const { socket } of all) socket.end();
  }
}

export class FakeSocket {
  readyState = 0;
  onopen: ((e: object) => void) | null = null;
  onclose: ((e: object) => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  readonly id: string;
  readonly token: string;
  readonly url: string;
  private readonly broker: FakeBroker;

  constructor(url: string, broker: FakeBroker) {
    this.url = url;
    this.broker = broker;
    const q = new URL(url).searchParams;
    this.id = q.get('id') ?? '';
    this.token = q.get('token') ?? '';
    // Never before the code that made it has run on, as in a browser.
    setTimeout(() => broker.arrive(this), 0);
  }

  send(text: string): void {
    soon(() => this.broker.relay(this, text));
  }
  tell(m: unknown): void {
    soon(() => this.onmessage?.({ data: JSON.stringify(m) }));
  }
  end(): void {
    this.readyState = 3;
    this.onclose?.({});
  }
  close(): void {
    this.readyState = 3;
    if (this.broker.clients.get(this.id)?.socket === this) this.broker.clients.delete(this.id);
  }
}

// ------------------------------------------------------------------ WebRTC

/** Like the DOM's: `onfoo` and listeners both hear of it. */
class Target extends EventTarget {
  protected fire(type: string, extra: object = {}): void {
    const e = Object.assign(new Event(type), extra);
    (this as unknown as Record<string, ((e: Event) => void) | null | undefined>)[`on${type}`]?.(e);
    this.dispatchEvent(e);
  }
}

export class FakeChannel extends Target {
  readyState = 'connecting';
  bufferedAmount = 0;
  binaryType = 'blob';
  other: FakeChannel | null = null;
  readonly sent: unknown[] = [];

  open(): void {
    this.readyState = 'open';
    this.fire('open');
  }
  send(data: unknown): void {
    if (this.readyState !== 'open') throw new Error('not open');
    this.sent.push(data);
    const { other } = this;
    soon(() => {
      if (other && other.readyState !== 'closed') other.fire('message', { data });
    });
  }
  close(): void {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    const { other } = this;
    soon(() => this.fire('close'));
    // What was sent before still arrives.
    soon(() => soon(() => other?.close()));
  }
}

export class FakePeerConnection extends Target {
  /** No direct connection gets through. */
  static blocked = false;
  /** Somebody in the middle, who has to use a key of their own. */
  static tampered = false;
  static readonly all: FakePeerConnection[] = [];
  private static count = 0;

  signalingState = 'stable';
  iceConnectionState = 'new';
  connectionState = 'new';
  localDescription: { type: string; sdp: string } | null = null;
  remoteDescription: { type: string; sdp: string } | null = null;
  channel: FakeChannel | null = null;
  readonly candidates: unknown[] = [];
  readonly config: RTCConfiguration;
  private readonly key = `K${++FakePeerConnection.count}`;

  constructor(config: RTCConfiguration) {
    super();
    this.config = config;
    FakePeerConnection.all.push(this);
  }

  createDataChannel(): FakeChannel {
    return (this.channel = new FakeChannel());
  }
  createOffer(): Promise<object> {
    return Promise.resolve({ type: 'offer', sdp: `v=0\r\na=fingerprint:sha-256 ${this.key}\r\n` });
  }
  createAnswer(): Promise<object> {
    return Promise.resolve({ type: 'answer', sdp: `v=0\r\na=fingerprint:sha-256 ${this.key}\r\n` });
  }
  setLocalDescription(d: { type: string; sdp: string }): Promise<void> {
    this.localDescription = d;
    this.fire('icecandidate', { candidate: { candidate: `candidate:${this.key}` } });
    return Promise.resolve();
  }
  setRemoteDescription(d: { type: string; sdp: string }): Promise<void> {
    const key = /sha-256 (\S+)/.exec(d?.sdp ?? '')?.[1];
    const remote = FakePeerConnection.all.find((p) => p.key === key);
    if (!remote) return Promise.reject(new Error('bad SDP'));
    this.remoteDescription = FakePeerConnection.tampered ? { ...d, sdp: d.sdp.replace(key!, 'middle') } : { ...d };
    if (d.type === 'answer') setTimeout(() => this.meet(remote), 0);
    return Promise.resolve();
  }
  addIceCandidate(c: unknown): Promise<void> {
    this.candidates.push(c);
    return Promise.resolve();
  }
  close(): void {
    this.signalingState = 'closed';
    this.connectionState = 'closed';
    this.channel?.close();
  }

  private meet(remote: FakePeerConnection): void {
    if (FakePeerConnection.blocked) {
      for (const pc of [this, remote]) {
        pc.iceConnectionState = pc.connectionState = 'failed';
        pc.fire('iceconnectionstatechange');
      }
      return;
    }
    if (!this.channel || remote.signalingState === 'closed') return;
    const theirs = (remote.channel = new FakeChannel());
    theirs.other = this.channel;
    this.channel.other = theirs;
    remote.fire('datachannel', { channel: theirs });
    theirs.open();
    this.channel.open();
  }
}

/** Puts the fakes in place of the browser's; returns the way back. */
export function installFakeWeb(broker: () => FakeBroker): () => void {
  const g = globalThis as unknown as Record<string, unknown>;
  const names = ['WebSocket', 'RTCPeerConnection', 'RTCSessionDescription'];
  const before = names.map((n) => Object.getOwnPropertyDescriptor(g, n));
  const put = (name: string, value: unknown): void => void Object.defineProperty(g, name, { value, configurable: true, writable: true });
  put('RTCPeerConnection', FakePeerConnection);
  put('RTCSessionDescription', class {
    constructor(d: object) {
      Object.assign(this, d);
    }
  });
  put('WebSocket', function (this: unknown, url: string) {
    return new (broker().Socket as unknown as new (url: string) => FakeSocket)(url);
  });
  return () => names.forEach((n, i) => (before[i] ? Object.defineProperty(g, n, before[i]) : delete g[n]));
}
