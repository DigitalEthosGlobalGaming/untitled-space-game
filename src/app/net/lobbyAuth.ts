/**
 * The door of an internet lobby. Every connection from the broker goes through here before the
 * co-op session hears of it; until it is let in, it learns only whether there is a password.
 *
 *   joiner: hi                       host: open                      (no password: in)
 *                                    host: lock { salt, nonce }
 *   joiner: proof { nonce, proof }   host: ok { proof }              (in)
 *                                    host: lock { ..., left }        (wrong, try again)
 *                                    host: bye { why }
 *
 * The password is stretched with PBKDF2 into a key that never leaves the browser. A proof is an
 * HMAC with that key over: whose proof it is, the join code, the salt, both fresh nonces, and the
 * fingerprints of this very connection.
 *
 * What this gives:
 * - The password is never sent. A recorded proof is worthless later or elsewhere: the nonces and
 *   the connection differ.
 * - The joiner knows the host has the password too, before saying anything more. Someone between
 *   the two (a dishonest broker) can't pass proofs along: each side sees other fingerprints.
 * - Guessing through the lobby is slow: a few tries per connection, and delays that grow.
 *
 * What it does not:
 * - Whoever runs a fake lobby under the code (the broker could), or connects to a joiner in the
 *   host's place, gets one proof, and can test passwords against it offline as fast as their
 *   hardware allows. PBKDF2 makes each guess expensive but does not save a short or common
 *   password. (Only a PAKE would, and browsers have none.)
 * - Without a password anyone who has or guesses the code gets in, and a joiner can't tell a
 *   fake lobby from the real one: both just say "open".
 * - Someone who keeps connecting can fill the waiting places or slow checks down, so that new
 *   players can't get in. Those already playing are not affected.
 */
import { LOBBY_TUNING, type LobbyTuning } from '../../game/config';
import { parseUntrusted } from '../../net/protocol';
import type { Transport } from '../../net/transport';
import { LobbyError, type LobbyProblem } from './lobbyError';

const VERSION = 1;
/** OWASP's recommendation for PBKDF2-HMAC-SHA256: a few tenths of a second, off the main thread. */
const ITERATIONS = 600_000;
const SALT_BYTES = 16;
const NONCE_BYTES = 32;
const PROOF_BYTES = 32;
/** Longest message either side takes at the door. */
const MAX_CHARS = 400;
export const MAX_PASSWORD = 64;

/** A link that may know the fingerprints of its connection (`RtcTransport.binding`). */
export type DoorLink = Transport & { readonly binding?: string };

/** WebCrypto is missing on plain-http pages (other than localhost). There is no weaker fallback. */
export function canUsePasswords(): boolean {
  return typeof crypto !== 'undefined' && !!(crypto as Partial<Crypto>).subtle;
}

/** The same password however it was typed: composed characters alike, no spaces around it. Empty: none. */
export function cleanPassword(text: string): string {
  return text.normalize('NFKC').trim().slice(0, MAX_PASSWORD);
}

// ------------------------------------------------------------------ proofs

export type Bytes = Uint8Array<ArrayBuffer>;

function randomBytes(n: number): Bytes {
  return crypto.getRandomValues(new Uint8Array(n));
}

function toText(bytes: Bytes): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

/** Null unless it is exactly `n` bytes. */
function fromText(v: unknown, n: number): Bytes | null {
  if (typeof v !== 'string' || v.length !== Math.ceil((n * 4) / 3) || !/^[\w-]+$/.test(v)) return null;
  return Uint8Array.from(atob(v.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
}

export async function deriveKey(password: string, salt: Bytes, iterations = ITERATIONS): Promise<CryptoKey> {
  if (!canUsePasswords()) throw new LobbyError('insecure');
  const { subtle } = crypto;
  const base = await subtle.importKey('raw', new TextEncoder().encode(cleanPassword(password)), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']);
}

export interface Transcript {
  code: string;
  salt: Bytes;
  hostNonce: Bytes;
  joinNonce: Bytes;
  binding: string;
}

export async function makeProof(key: CryptoKey, side: 'host' | 'join', t: Transcript): Promise<Bytes> {
  // JSON keeps the parts apart: no two different transcripts give the same text.
  const text = JSON.stringify(['jev-lobby', VERSION, side, t.code, toText(t.salt), toText(t.hostNonce), toText(t.joinNonce), t.binding]);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text)));
}

/** Takes the same time wherever the first difference is. */
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ (b[i] ?? 0);
  return diff === 0;
}

function read(text: string): Record<string, unknown> | null {
  const v = text.length > MAX_CHARS ? undefined : parseUntrusted(text);
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

// ------------------------------------------------------------------ host

const BYES = ['password', 'changed', 'busy', 'closed', 'version', 'timeout'] as const satisfies readonly LobbyProblem[];
type Bye = (typeof BYES)[number];

/** Cancels when called. */
export type After = (ms: number, fn: () => void) => () => void;
export const afterMs: After = (ms, fn) => {
  const t = setTimeout(fn, ms);
  return () => clearTimeout(t);
};

export interface DoorOptions {
  code(): string;
  /** Let in: from here on the link belongs to the co-op session. */
  admit(link: Transport): void;
  tuning?: Partial<LobbyTuning>;
  iterations?: number;
  after?: After;
  now?: () => number;
}

interface Lock {
  salt: Bytes;
  key: CryptoKey;
}

interface Visitor {
  link: DoorLink;
  /** `busy`: a message is being dealt with; the visitor has to wait for the answer. */
  stage: 'hello' | 'proof' | 'busy';
  lock: Lock | null;
  /** Used for one attempt only. */
  nonce: Bytes | null;
  tries: number;
  stopTimer: () => void;
}

export class LobbyDoor {
  private readonly opts: DoorOptions;
  private readonly tuning: LobbyTuning;
  private readonly after: After;
  private readonly now: () => number;
  private readonly visitors = new Set<Visitor>();
  /** The password check in force; a promise, so nobody slips in while a new key is being made. */
  private lock: Promise<Lock | null> = Promise.resolve(null);
  private failures = 0;
  private lastFailure = 0;
  /** Earliest time of the next password check. */
  private nextCheck = 0;
  /** Checks go one at a time, whatever connection they come from. */
  private turn: Promise<void> = Promise.resolve();

  constructor(opts: DoorOptions) {
    this.opts = opts;
    this.tuning = { ...LOBBY_TUNING, ...opts.tuning };
    this.after = opts.after ?? afterMs;
    this.now = opts.now ?? (() => performance.now());
  }

  /** Connections not let in yet. */
  get waiting(): number {
    return this.visitors.size;
  }

  /** For everyone who joins from now on; empty: no password. Throws where passwords can't be checked. */
  setPassword(password: string): void {
    const text = cleanPassword(password);
    if (text && !canUsePasswords()) throw new LobbyError('insecure');
    const make = async (): Promise<Lock> => {
      const salt = randomBytes(SALT_BYTES);
      return { salt, key: await deriveKey(text, salt, this.opts.iterations) };
    };
    this.lock = text ? make() : Promise.resolve(null);
    // Whoever awaits it handles a failure (by turning visitors away).
    this.lock.catch(() => undefined);
  }

  /** A new connection from the broker. */
  receive(link: DoorLink): void {
    if (this.visitors.size >= this.tuning.maxWaiting) return this.turnAway(link, 'busy');
    const v: Visitor = { link, stage: 'hello', lock: null, nonce: null, tries: 0, stopTimer: () => undefined };
    this.visitors.add(v);
    this.setTimer(v, this.tuning.helloSeconds);
    link.onClose = () => this.forget(v);
    link.onMessage = (text) => void this.hear(v, text).catch(() => this.bye(v, 'closed'));
  }

  /** Turn everyone away who isn't in yet. */
  close(): void {
    for (const v of this.visitors) this.bye(v, 'closed');
  }

  private async hear(v: Visitor, text: string): Promise<void> {
    const m = read(text);
    const { stage } = v;
    v.stage = 'busy';
    if (stage === 'hello' && m?.a === 'hi') {
      if (m.v !== VERSION) return this.bye(v, 'version');
      const lock = await this.lock;
      if (!this.visitors.has(v)) return;
      if (!lock) return this.letIn(v, { a: 'open' });
      v.lock = lock;
      this.setTimer(v, this.tuning.passwordSeconds);
      return this.challenge(v);
    }
    const nonce = fromText(m?.n, NONCE_BYTES);
    const proof = fromText(m?.p, PROOF_BYTES);
    // Anything out of turn or malformed isn't our game talking.
    if (stage !== 'proof' || m?.a !== 'proof' || !nonce || !proof) return this.bye(v, 'closed');
    await this.check(v, nonce, proof);
  }

  private challenge(v: Visitor): void {
    v.nonce = randomBytes(NONCE_BYTES);
    v.stage = 'proof';
    v.link.send(JSON.stringify({ a: 'lock', s: toText(v.lock!.salt), n: toText(v.nonce), left: this.tuning.triesPerLink - v.tries }));
  }

  private async check(v: Visitor, joinNonce: Bytes, proof: Bytes): Promise<void> {
    const t: Transcript = { code: this.opts.code(), salt: v.lock!.salt, hostNonce: v.nonce!, joinNonce, binding: v.link.binding ?? '' };
    v.nonce = null;
    // Everyone waits in one line, so connecting many times over doesn't get around the delay.
    // Those who left it cost the others nothing.
    this.turn = this.turn.then(async () => {
      const wait = this.nextCheck - this.now();
      if (wait > 0 && this.visitors.has(v)) await new Promise<void>((resolve) => this.after(wait, resolve));
    });
    await this.turn;
    if (!this.visitors.has(v)) return;
    const lock = await this.lock;
    const right = sameBytes(await makeProof(v.lock!.key, 'join', t), proof);
    const mine = right ? await makeProof(v.lock!.key, 'host', t) : null;
    if (!this.visitors.has(v)) return;
    if (lock !== v.lock) return this.bye(v, 'changed');
    if (mine) return this.letIn(v, { a: 'ok', p: toText(mine) });
    this.forgive();
    this.failures++;
    this.lastFailure = this.now();
    this.nextCheck = this.lastFailure + this.delay() * 1000;
    if (++v.tries >= this.tuning.triesPerLink) return this.bye(v, 'password');
    this.challenge(v);
  }

  private forgive(): void {
    const gone = Math.floor((this.now() - this.lastFailure) / (this.tuning.forgiveSeconds * 1000));
    this.failures = Math.max(0, this.failures - gone);
  }

  /** Wait between checks (s), after the failures so far. */
  private delay(): number {
    const t = this.tuning;
    this.forgive();
    const over = this.failures - t.freeFailures;
    return over < 0 ? 0 : Math.min(t.maxFailureDelaySeconds, t.failureDelaySeconds * 2 ** over);
  }

  private setTimer(v: Visitor, seconds: number): void {
    v.stopTimer();
    v.stopTimer = this.after(seconds * 1000, () => this.bye(v, 'timeout'));
  }

  private letIn(v: Visitor, m: Record<string, string>): void {
    this.forget(v);
    v.link.send(JSON.stringify(m));
    this.opts.admit(v.link);
  }

  private bye(v: Visitor, why: Bye): void {
    if (!this.visitors.has(v)) return;
    this.forget(v);
    this.turnAway(v.link, why);
  }

  private turnAway(link: Transport, why: Bye): void {
    link.send(JSON.stringify({ a: 'bye', why }));
    link.close();
  }

  private forget(v: Visitor): void {
    this.visitors.delete(v);
    v.stopTimer();
    v.link.onMessage = v.link.onClose = null;
  }
}

// ------------------------------------------------------------------ joiner

export interface EnterOptions {
  code: string;
  /** The lobby has a password. `left`: tries left; `again`: the last one was wrong. */
  askPassword(q: { again: boolean; left: number }): Promise<string>;
  iterations?: number;
  after?: After;
  /** How long the host may take to answer (s). Password checks can queue up when somebody is guessing. */
  answerSeconds?: number;
}

/** Resolves once the lobby let us in and, if it has a password, proved that it knows it too. */
export async function enterLobby(link: DoorLink, opts: EnterOptions): Promise<void> {
  const { code, askPassword, iterations, after = afterMs, answerSeconds = 60 } = opts;
  let inbox: string[] = [];
  let wake: () => void = () => undefined;
  let gone = false;
  let hang: () => void = () => undefined;
  // Turned away while the player is still typing: don't wait for them.
  const over = new Promise<never>((_, reject) => (hang = () => reject(new LobbyError(goodbye(inbox) ?? 'lost'))));
  over.catch(() => undefined);
  link.onMessage = (text) => {
    inbox.push(text);
    if (inbox.length > 4) link.close();
    wake();
  };
  link.onClose = () => {
    gone = true;
    wake();
    hang();
  };
  gone = !link.open;

  const next = async (): Promise<Record<string, unknown>> => {
    let late = false;
    const stop = after(answerSeconds * 1000, () => {
      late = true;
      wake();
    });
    try {
      while (inbox.length === 0) {
        if (gone) throw new LobbyError('lost');
        if (late) throw new LobbyError('timeout');
        await new Promise<void>((resolve) => (wake = resolve));
      }
    } finally {
      stop();
    }
    const m = read(inbox.shift()!);
    if (m?.a === 'bye') throw new LobbyError(byeProblem(m));
    if (!m) throw new LobbyError('lost');
    return m;
  };

  try {
    link.send(JSON.stringify({ a: 'hi', v: VERSION }));
    let m = await next();
    if (m.a !== 'open') {
      for (let again = false; ; again = true) {
        const salt = fromText(m.s, SALT_BYTES);
        const hostNonce = fromText(m.n, NONCE_BYTES);
        if (m.a !== 'lock' || !salt || !hostNonce) throw new LobbyError('lost');
        if (!canUsePasswords()) throw new LobbyError('insecure');
        const left = typeof m.left === 'number' && Number.isFinite(m.left) ? m.left : 1;
        const password = await Promise.race([askPassword({ again, left }), over]);
        const key = await deriveKey(password, salt, iterations);
        const t: Transcript = { code, salt, hostNonce, joinNonce: randomBytes(NONCE_BYTES), binding: link.binding ?? '' };
        link.send(JSON.stringify({ a: 'proof', n: toText(t.joinNonce), p: toText(await makeProof(key, 'join', t)) }));
        m = await next();
        if (m.a === 'lock') continue;
        // Also refuses an "open" here: a lobby that asked for the password has to prove it.
        const theirs = m.a === 'ok' ? fromText(m.p, PROOF_BYTES) : null;
        if (!theirs || !sameBytes(await makeProof(key, 'host', t), theirs)) throw new LobbyError('fake');
        break;
      }
    }
    if (gone) throw new LobbyError('lost');
    link.onMessage = link.onClose = null;
    inbox = [];
  } catch (e) {
    link.onMessage = link.onClose = null;
    link.close();
    throw e;
  }
}

function byeProblem(m: Record<string, unknown>): LobbyProblem {
  return BYES.find((b) => b === m.why) ?? 'lost';
}

function goodbye(inbox: readonly string[]): LobbyProblem | null {
  const m = inbox.map(read).find((x) => x?.a === 'bye');
  return m ? byeProblem(m) : null;
}
