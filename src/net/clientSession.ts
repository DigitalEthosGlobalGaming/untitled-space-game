/**
 * The joining side of a co-op game. Downloads the host's state, then runs exactly the steps the
 * host confirms, at its own steady pace: a few steps are kept in hand against jitter, playback
 * speeds up a little when more pile up, and it stands still (alpha 1) when there are none.
 */
import type { GameOptions } from '../game/config';
import { Game } from '../game/game';
import { checkSnapshot, loadSnapshot, type SaveSnapshot } from '../save/serializer';
import { SIM_HZ } from '../sim/world';
import type { Command, CommandPayloads, CommandType } from './commands';
import {
  decodeHost,
  encodeClient,
  parseUntrusted,
  PROTOCOL_VERSION,
  type ClientMessage,
  type CloseCode,
  type HostMessage,
  type StepCommand,
} from './protocol';
import { CoopSession, type SessionOptions } from './session';
import { hashGame } from './stateHash';
import type { Transport } from './transport';

export interface ClientOptions extends SessionOptions {
  /** This build's content version (`registry.version`); must equal the host's. */
  contentVersion: string;
  /** Local-only game options, e.g. `now` for system timings. */
  gameOptions?: Pick<GameOptions, 'now'>;
}

/** Largest world a host may send (a sanity limit: the biggest stress station is 184 wide). */
const MAX_GRID = 512;
const MAX_ENTITIES = 200_000;
/** How long to wait before asking for a snapshot again. */
const RESYNC_RETRY_MS = 5000;

const STEP_MS = 1000 / SIM_HZ;

export class ClientSession extends CoopSession {
  readonly role = 'client';
  playerId = '';
  game: Game | null = null;
  /** Download progress of the join snapshot, 0..1. */
  progress = 0;
  /** No confirmed step from the host for a while: the game is standing still. */
  stalled = false;
  /** Round trip to the host in ms (0 until known). */
  rtt = 0;
  /** The game exists: build the renderer and UI for `session.game`. Called once. */
  onGame: ((game: Game) => void) | null = null;
  /**
   * The game's state was replaced by the host's, in place: same Game object, new world, grid and
   * tick. Views that cache anything must rebuild.
   */
  onResync: ((game: Game) => void) | null = null;

  private readonly link: Transport;
  private readonly localOptions: Pick<GameOptions, 'now'>;
  private options: Record<string, unknown> = {};
  /** Confirmed steps not run yet, in order. */
  private steps: StepCommand[][] = [];
  /** Last step run. */
  private done = 0;
  private download: { id: number; n: number; step: number; parts: string[]; chars: number } | null = null;
  private last: number;
  private readonly started: number;
  private target: number;
  /** How long playback has been dry (ms), and when it last was (or the reserve last shrank). */
  private dryFor = 0;
  private lastDry: number;
  private lastHeard: number;
  private lastPing: number;
  private lastPresence = 0;
  private lastResyncRequest = -Infinity;
  /** Asked for a snapshot that hasn't started to arrive. */
  private awaiting = false;

  /** `initRapier()` must have resolved. */
  constructor(link: Transport, opts: ClientOptions) {
    super(opts);
    this.link = link;
    this.localOptions = opts.gameOptions ?? {};
    this.target = this.tuning.bufferMinSteps;
    this.last = this.started = this.lastDry = this.lastHeard = this.lastPing = this.now();
    link.onClose = () => this.end('lost', '');
    link.onMessage = (text) => this.receive(text);
    if (!link.open) this.end('lost', '');
    this.say({ t: 'hello', v: PROTOCOL_VERSION, content: opts.contentVersion, build: this.build, name: opts.name });
  }

  /** The game is being replaced by a fresh copy of the host's. */
  get resyncing(): boolean {
    return this.game !== null && !this.closed && (this.awaiting || this.download !== null);
  }

  /** Steps confirmed by the host and not run yet. */
  get backlog(): number {
    return this.steps.length;
  }

  send<K extends CommandType>(type: K, data: CommandPayloads[K]): void {
    if (this.closed) this.sendAlone(type, data);
    else if (this.status === 'playing') this.say({ t: 'cmd', command: { type, data } as Pick<Command, 'type' | 'data'> });
  }

  close(): void {
    this.end('left', '');
  }

  update(): number {
    const now = this.now();
    const dt = Math.max(0, now - this.last);
    this.last = now;
    if (this.closed) return this.updateAlone(dt);
    const t = this.tuning;
    if (now - this.lastHeard > t.timeoutSeconds * 1000 || (!this.game && now - this.started > t.joinTimeoutSeconds * 1000)) {
      this.end('lost', '');
      return 0;
    }
    if (now - this.lastPing >= t.pingSeconds * 1000) {
      this.lastPing = now;
      this.say({ t: 'ping', n: now });
    }
    if (this.myPresence && this.status === 'playing' && now - this.lastPresence >= 1000 / t.presenceHz) {
      this.lastPresence = now;
      this.say({ t: 'pres', data: this.myPresence });
      this.myPresence = null;
    }
    return this.game ? this.play(this.game, dt, now) : 0;
  }

  // ------------------------------------------------------------------ playback

  private play(game: Game, dt: number, now: number): number {
    const t = this.tuning;
    const excess = this.steps.length - this.target;
    const speed = excess > 0 ? 1 + excess * 0.1 : Math.max(0.8, 1 + excess * 0.05);
    this.acc += (dt / STEP_MS) * speed;
    const run = Math.min(Math.floor(this.acc + 1e-9), this.steps.length, t.maxStepsPerUpdate);
    for (const commands of this.steps.splice(0, run)) {
      this.step(game, commands);
      this.done++;
      if (this.done % t.hashEverySteps === 0) this.say({ t: 'hash', s: this.done, h: hashGame(game) });
    }
    this.acc = Math.max(0, this.acc - run);
    if (this.acc >= 1) {
      this.acc = 1;
      if (this.steps.length === 0) {
        // Ran dry: hold the last state and keep more in hand from now on.
        if (this.dryFor === 0) this.target = Math.min(t.bufferMaxSteps, this.target + 1);
        this.dryFor += dt;
        this.lastDry = now;
      }
    } else {
      this.dryFor = 0;
      if (now - this.lastDry > 30_000 && this.target > t.bufferMinSteps) {
        this.target--;
        this.lastDry = now;
      }
    }
    this.stalled = this.dryFor > t.stallMs;
    this.alpha = this.acc;
    if (this.steps.length > t.maxBacklogSteps) this.askResync(now);
    return run;
  }

  private askResync(now: number): void {
    if (now - this.lastResyncRequest < RESYNC_RETRY_MS) return;
    this.lastResyncRequest = now;
    this.awaiting = true;
    this.say({ t: 'resync' });
  }

  private load(step: number, text: string): void {
    const joining = this.game === null;
    try {
      const snap = checkJoinSnapshot(parseUntrusted(text));
      const game = this.game ?? this.createGame(snap);
      this.game = game;
      const warnings = loadSnapshot(game.sim, snap, { allowVersionMismatch: false });
      if (warnings.length > 0) throw new Error(warnings.join('; '));
      this.useCoopThinking(game);
      this.done = step;
      this.steps = [];
      this.acc = 0;
      if (joining) {
        this.status = 'playing';
        this.say({ t: 'ready' });
        this.onGame?.(game);
        this.onChange?.();
      } else this.onResync?.(game);
    } catch (e) {
      if (joining) {
        this.game?.dispose();
        this.game = null;
      }
      this.end('joinFailed', e instanceof Error ? e.message : String(e));
    }
  }

  private createGame(snap: SaveSnapshot): Game {
    const options = this.options as Partial<GameOptions>;
    const gridSize = (snap.sections.station as { grid: { width: number } }).grid.width;
    const game = new Game({ ...options, ...this.localOptions, seed: 'join', config: { ...options.config, gridSize } });
    game.newGame();
    return game;
  }

  // ------------------------------------------------------------------ messages

  private say(m: ClientMessage): void {
    this.link.send(encodeClient(m));
  }

  private receive(text: string): void {
    if (this.closed) return;
    this.lastHeard = this.now();
    const m = text.length > this.tuning.maxSnapshotChars ? null : decodeHost(text);
    if (m) this.handle(m);
    else this.end('protocol', 'bad message from the host');
  }

  private handle(m: HostMessage): void {
    switch (m.t) {
      case 'welcome':
        if (this.status !== 'connecting') break;
        this.playerId = m.you;
        this.players = m.players;
        this.options = m.options;
        this.status = 'joining';
        this.onChange?.();
        break;
      case 'bye':
        this.end(m.code, m.detail);
        break;
      case 'snap':
        this.receiveChunk(m);
        break;
      case 'step':
        if (!this.game) break;
        // The channel is reliable and ordered, so a gap means something is badly wrong.
        if (m.s !== this.done + this.steps.length + 1) this.askResync(this.now());
        else if (this.steps.length < this.tuning.maxBacklogSteps * 4) this.steps.push(m.c);
        else this.end('slow', '');
        break;
      case 'players':
        this.players = m.players;
        for (const id of this.presenceById.keys()) if (!m.players.some((p) => p.id === id)) this.presenceById.delete(id);
        this.onChange?.();
        break;
      case 'pres':
        for (const e of m.list) if (this.players.some((p) => p.id === e.id)) this.presenceById.set(e.id, e.data);
        break;
      case 'ping':
        this.say({ t: 'pong', n: m.n });
        break;
      case 'pong': {
        const ms = this.now() - m.n;
        if (ms >= 0) this.rtt = this.rtt === 0 ? ms : this.rtt * 0.8 + ms * 0.2;
        break;
      }
    }
  }

  private receiveChunk(m: Extract<HostMessage, { t: 'snap' }>): void {
    if (this.status === 'connecting') return;
    if (m.i === 0) this.download = { id: m.id, n: m.n, step: m.s, parts: [], chars: 0 };
    const d = this.download;
    if (!d || d.id !== m.id || d.n !== m.n || d.parts.length !== m.i) return this.end('protocol', 'snapshot out of order');
    d.parts.push(m.text);
    d.chars += m.text.length;
    if (d.chars > this.tuning.maxSnapshotChars) return this.end('protocol', 'snapshot too large');
    if (!this.game) {
      this.progress = d.parts.length / d.n;
      this.onChange?.();
    }
    if (d.parts.length < d.n) return;
    this.download = null;
    this.awaiting = false;
    this.load(d.step, d.parts.join(''));
  }

  private end(code: CloseCode, detail: string): void {
    if (this.closed) return;
    for (const p of this.players) if (p.id !== this.playerId) this.sendAlone('player.left', { name: p.name }, p.id);
    this.finish(code, detail);
    this.steps = [];
    this.download = null;
    this.link.onMessage = null;
    this.link.close();
  }
}

const within = (v: unknown, max: number): boolean => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;

/** Shape and size check before anything is allocated from a host's numbers. */
function checkJoinSnapshot(value: unknown): SaveSnapshot {
  const snap = checkSnapshot(value);
  const { ecs, sections } = snap;
  const grid = (sections?.station as { grid?: { width?: unknown; height?: unknown } } | undefined)?.grid;
  if (!within(grid?.width, MAX_GRID) || grid!.width !== grid!.height) throw new Error('bad station size');
  if (!within(ecs.maxId, MAX_ENTITIES) || !within(ecs.aliveCount, ecs.maxId) || !Array.isArray(ecs.dense) || ecs.dense.length > MAX_ENTITIES)
    throw new Error('bad entity list');
  return snap;
}
