/**
 * One reliable, ordered, two-way link between two peers, carrying text messages. The browser's
 * WebRTC implementation is in src/app/net; `LoopbackNetwork` is an in-memory one for tests.
 */
export interface Transport {
  readonly open: boolean;
  /** Characters accepted by `send` but not yet on the wire (0 if unknown). */
  readonly unsent: number;
  /** Ignored once closed. */
  send(text: string): void;
  /** Close both ends. Messages already sent are still delivered. Safe to call twice. */
  close(): void;
  /** One receiver each; assigning again replaces it. Messages that arrive before one is set are kept. */
  onMessage: ((text: string) => void) | null;
  /** Called once, when the link ends for any reason. */
  onClose: (() => void) | null;
}

export interface LoopbackOptions {
  /** One-way delay (ms). */
  latencyMs?: number;
  /** Extra random delay up to this (ms). Order is kept, as on a reliable channel. */
  jitterMs?: number;
  /** Chance that a message is lost and sent again: it, and all behind it, wait `retransmitMs` longer. */
  drop?: number;
  retransmitMs?: number;
  /** Uniform random numbers in [0, 1). Default: no jitter or drops. */
  random?: () => number;
}

interface Packet {
  at: number;
  text: string | null; // null: close
}

class LoopbackEnd implements Transport {
  open = true;
  unsent = 0;
  peer!: LoopbackEnd;
  onClose: (() => void) | null = null;
  private receiver: ((text: string) => void) | null = null;
  private readonly early: string[] = [];
  private readonly inbox: Packet[] = [];
  private readonly net: LoopbackNetwork;

  constructor(net: LoopbackNetwork) {
    this.net = net;
  }

  get onMessage(): ((text: string) => void) | null {
    return this.receiver;
  }
  set onMessage(fn: ((text: string) => void) | null) {
    this.receiver = fn;
    if (fn) for (const t of this.early.splice(0)) fn(t);
  }

  send(text: string): void {
    if (this.open) this.peer.arrive(text);
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    this.peer.arrive(null);
    this.onClose?.();
  }

  private arrive(text: string | null): void {
    const last = this.inbox[this.inbox.length - 1]?.at ?? 0;
    this.inbox.push({ at: Math.max(last, this.net.now + this.net.delay()), text });
  }

  deliver(now: number): void {
    while (this.inbox.length > 0 && this.inbox[0]!.at <= now) {
      const { text } = this.inbox.shift()!;
      if (!this.open) continue;
      if (text === null) {
        this.open = false;
        this.onClose?.();
      } else if (this.receiver) this.receiver(text);
      else this.early.push(text);
    }
  }
}

/** Links between in-process peers on a simulated clock: nothing arrives until `advance`. */
export class LoopbackNetwork {
  now = 0;
  options: LoopbackOptions;
  private readonly ends: LoopbackEnd[] = [];

  constructor(options: LoopbackOptions = {}) {
    this.options = options;
  }

  /** A new link: hand one end to each peer. */
  link(): [Transport, Transport] {
    const a = new LoopbackEnd(this);
    const b = new LoopbackEnd(this);
    a.peer = b;
    b.peer = a;
    this.ends.push(a, b);
    return [a, b];
  }

  advance(ms: number): void {
    this.now += ms;
    for (const e of this.ends) e.deliver(this.now);
  }

  /** Delay for the next message. */
  delay(): number {
    const { latencyMs = 0, jitterMs = 0, drop = 0, retransmitMs = 200, random } = this.options;
    if (!random) return latencyMs;
    return latencyMs + random() * jitterMs + (random() < drop ? retransmitMs : 0);
  }
}
