/**
 * The hosting side of a co-op game. Runs the sim at 20 Hz as in single player and never waits for
 * anyone: each step's commands (its own and the clients') go to every client, which replays them.
 * A client that joins, falls out of step or reports a different state hash gets a snapshot.
 */
import type { Game } from '../game/game';
import type { GameOptions } from '../game/config';
import { serializeSnapshot, snapshotSim } from '../save/serializer';
import type { CommandPayloads, CommandType } from './commands';
import {
  decodeClient,
  encodeHost,
  HOST_PLAYER_ID,
  PROTOCOL_VERSION,
  cleanName,
  type ClientMessage,
  type CloseCode,
  type HostMessage,
  type StepCommand,
} from './protocol';
import { CoopSession, RateLimit, type SessionOptions } from './session';
import { hashGame } from './stateHash';
import type { Transport } from './transport';

interface Peer {
  link: Transport;
  /** Empty until its hello is accepted. */
  id: string;
  name: string;
  stage: 'hello' | 'loading' | 'playing';
  since: number;
  lastHeard: number;
  lastPing: number;
  rtt: number;
  /** Step of the last snapshot sent; hashes up to it are stale. */
  snapshotStep: number;
  resyncs: number;
  lastResync: number;
  commands: RateLimit;
  messages: RateLimit;
}

/** Own hashes kept to compare with clients' reports, which arrive late. */
const HASHES_KEPT = 32;

export class HostSession extends CoopSession {
  readonly role = 'host';
  readonly playerId = HOST_PLAYER_ID;
  readonly game: Game;
  /** Snapshots sent because a client's state differed or it fell too far behind. */
  resyncCount = 0;
  /** Client commands refused: over the rate limit, unknown, or malformed. */
  refusedCommands = 0;
  /** A client was found out of step (it is being sent a snapshot, unless it had one just now). */
  onDesync: ((playerId: string, step: number) => void) | null = null;

  /** What clients need to build the same game. */
  private readonly options: Record<string, unknown>;
  private readonly peers = new Set<Peer>();
  /** Commands for the next step. */
  private queue: StepCommand[] = [];
  /** Steps run since the session began. */
  private stepCount = 0;
  private last: number;
  private nextPlayer = 2;
  private nextSnapshot = 1;
  private snapshotCache: { step: number; text: string } | null = null;
  private readonly hashes = new Map<number, number>();
  private lastPresence = 0;
  private readonly dirtyPresence = new Set<string>();

  constructor(game: Game, opts: SessionOptions) {
    super(opts);
    this.game = game;
    this.last = this.now();
    this.players = [{ id: HOST_PLAYER_ID, name: cleanName(opts.name) || 'Player 1' }];
    const options: Partial<GameOptions> = { ...game.options };
    for (const k of ['seed', 'think', 'now'] as const) delete options[k];
    this.options = JSON.parse(JSON.stringify(options)) as Record<string, unknown>;
    this.useCoopThinking(game);
    this.status = 'playing';
    // A save from an earlier co-op game may still have beams of players who aren't here.
    for (const id of game.beamHolders()) if (id !== HOST_PLAYER_ID) this.queue.push({ playerId: id, type: 'player.left', data: { name: '' } });
  }

  /** Room for another player? (Also counts those still connecting.) */
  get hasRoom(): boolean {
    return !this.closed && this.peers.size + 1 < this.tuning.maxPlayers;
  }

  /** Is this player still downloading the station? */
  joining(playerId: string): boolean {
    for (const p of this.peers) if (p.id === playerId) return p.stage !== 'playing';
    return false;
  }

  /** Round trip to a player in ms (0 until known). */
  ping(playerId: string): number {
    for (const p of this.peers) if (p.id === playerId) return p.rtt;
    return 0;
  }

  /** Take over a new link to a client. */
  accept(link: Transport): void {
    const now = this.now();
    const t = this.tuning;
    const peer: Peer = {
      link,
      id: '',
      name: '',
      stage: 'hello',
      since: now,
      lastHeard: now,
      lastPing: now,
      rtt: 0,
      snapshotStep: 0,
      resyncs: 0,
      lastResync: -Infinity,
      commands: new RateLimit(t.commandsPerSecond, t.commandBurst, now),
      messages: new RateLimit(t.messagesPerSecond, t.messageBurst, now),
    };
    if (!this.hasRoom || !link.open) {
      this.say(peer, { t: 'bye', code: this.closed ? 'hostLeft' : 'full', detail: '' });
      link.close();
      return;
    }
    this.peers.add(peer);
    link.onClose = () => this.remove(peer);
    link.onMessage = (text) => this.receive(peer, text);
  }

  send<K extends CommandType>(type: K, data: CommandPayloads[K]): void {
    if (this.closed) return this.sendAlone(type, data);
    // Copied, so our sim gets exactly what the clients get.
    this.queue.push({ playerId: HOST_PLAYER_ID, type, data: JSON.parse(JSON.stringify(data)) } as StepCommand);
  }

  /** Remove a player from the game. */
  kick(playerId: string): void {
    for (const p of this.peers) if (p.id === playerId) this.drop(p, 'left', 'removed by the host');
  }

  update(): number {
    const now = this.now();
    const dt = Math.max(0, now - this.last);
    this.last = now;
    if (this.closed) return this.updateAlone(dt);
    const due = this.runSteady(dt, () => this.runOne());
    this.sendPresence(now);
    this.checkPeers(now);
    return due;
  }

  close(): void {
    if (this.closed) return;
    for (const p of this.peers) this.drop(p, 'hostLeft', '');
    // Includes everyone leaving (which lets go of their beams).
    for (const c of this.queue) this.sendAlone(c.type, c.data, c.playerId);
    this.queue = [];
    this.finish('left', '');
  }

  // ------------------------------------------------------------------ steps

  private runOne(): void {
    const commands = this.queue;
    this.queue = [];
    const s = ++this.stepCount;
    let text: string | null = null;
    for (const p of this.peers) if (p.stage !== 'hello') p.link.send((text ??= encodeHost({ t: 'step', s, c: commands })));
    this.step(this.game, commands);
    if (s % this.tuning.hashEverySteps === 0 && text !== null) {
      this.hashes.set(s, hashGame(this.game));
      for (const old of this.hashes.keys()) {
        if (this.hashes.size <= HASHES_KEPT) break;
        this.hashes.delete(old);
      }
    }
  }

  private sendSnapshot(peer: Peer): void {
    if (this.snapshotCache?.step !== this.stepCount) {
      this.snapshotCache = { step: this.stepCount, text: serializeSnapshot(snapshotSim(this.game.sim)) };
    }
    const { step, text } = this.snapshotCache;
    const size = this.tuning.snapshotChunkChars;
    const id = this.nextSnapshot++;
    const n = Math.ceil(text.length / size);
    for (let i = 0; i < n; i++) this.say(peer, { t: 'snap', id, i, n, s: step, text: text.slice(i * size, (i + 1) * size) });
    peer.snapshotStep = step;
  }

  /** Send a fresh snapshot, unless this client had one too recently. */
  private resync(peer: Peer, now: number): void {
    const t = this.tuning;
    const since = (now - peer.lastResync) / 1000;
    if (since < t.resyncMinSeconds * 2 ** Math.max(0, peer.resyncs - 1)) return;
    if (Number.isFinite(since)) peer.resyncs = Math.max(0, peer.resyncs - Math.floor(since / t.resyncForgiveSeconds));
    if (peer.resyncs >= t.resyncLimit) {
      this.drop(peer, 'desync', '');
      return;
    }
    peer.resyncs++;
    peer.lastResync = now;
    this.resyncCount++;
    this.sendSnapshot(peer);
  }

  // ------------------------------------------------------------------ messages

  private say(peer: Peer, m: HostMessage): void {
    peer.link.send(encodeHost(m));
  }

  private broadcast(m: HostMessage): void {
    const text = encodeHost(m);
    for (const p of this.peers) if (p.stage !== 'hello') p.link.send(text);
  }

  private receive(peer: Peer, text: string): void {
    if (!this.peers.has(peer)) return;
    const now = this.now();
    peer.lastHeard = now;
    if (text.length > this.tuning.maxMessageChars || !peer.messages.take(now)) return this.drop(peer, 'protocol', 'too many or too large messages');
    const m = decodeClient(text);
    if (!m || (m.t === 'hello') !== (peer.stage === 'hello')) return this.drop(peer, 'protocol', 'bad message');
    this.handle(peer, m, now);
  }

  private handle(peer: Peer, m: ClientMessage, now: number): void {
    switch (m.t) {
      case 'hello':
        this.welcome(peer, m);
        break;
      case 'ready':
        if (peer.stage !== 'loading') break;
        peer.stage = 'playing';
        this.queue.push({ playerId: peer.id, type: 'player.joined', data: { name: peer.name } });
        // The debug switches aren't in the snapshot.
        if (this.game.construction.free) this.queue.push({ playerId: HOST_PLAYER_ID, type: 'debug.freeBuild', data: { on: true } });
        if (this.game.research.free) this.queue.push({ playerId: HOST_PLAYER_ID, type: 'debug.freeResearch', data: { on: true } });
        break;
      case 'cmd':
        if (peer.stage === 'playing' && m.command && peer.commands.take(now)) this.queue.push({ playerId: peer.id, ...m.command } as StepCommand);
        else this.refusedCommands++;
        break;
      case 'hash': {
        const mine = this.hashes.get(m.s);
        if (mine === undefined || m.s <= peer.snapshotStep || mine === m.h) break;
        this.onDesync?.(peer.id, m.s);
        this.resync(peer, now);
        break;
      }
      case 'resync':
        this.resync(peer, now);
        break;
      case 'pres':
        this.presenceById.set(peer.id, m.data);
        this.dirtyPresence.add(peer.id);
        break;
      case 'ping':
        this.say(peer, { t: 'pong', n: m.n });
        break;
      case 'pong':
        if (m.n <= now) peer.rtt = peer.rtt === 0 ? now - m.n : peer.rtt * 0.8 + (now - m.n) * 0.2;
        break;
    }
  }

  private welcome(peer: Peer, m: Extract<ClientMessage, { t: 'hello' }>): void {
    const content = this.game.sim.registry.version;
    if (m.v !== PROTOCOL_VERSION || m.build !== this.build) {
      const mine = `${PROTOCOL_VERSION} ${this.build}`.trim();
      return this.drop(peer, 'version', `host has version ${mine}, joining player has ${`${m.v} ${m.build}`.trim()}`);
    }
    if (m.content !== content) return this.drop(peer, 'content', `host has content ${content}, joining player has ${m.content}`);
    peer.id = `p${this.nextPlayer++}`;
    peer.name = m.name || `Player ${peer.id.slice(1)}`;
    peer.stage = 'loading';
    this.players = [...this.players, { id: peer.id, name: peer.name }];
    this.say(peer, { t: 'welcome', you: peer.id, players: this.players, options: this.options });
    this.sendSnapshot(peer);
    this.broadcast({ t: 'players', players: this.players });
    for (const id of this.presenceById.keys()) this.dirtyPresence.add(id);
    this.onChange?.();
  }

  private drop(peer: Peer, code: CloseCode, detail: string): void {
    this.say(peer, { t: 'bye', code, detail });
    this.remove(peer);
    peer.link.close();
  }

  private remove(peer: Peer): void {
    if (!this.peers.delete(peer)) return;
    peer.link.onMessage = null;
    if (!peer.id) return;
    this.players = this.players.filter((p) => p.id !== peer.id);
    this.presenceById.delete(peer.id);
    if (peer.stage === 'playing') this.queue.push({ playerId: peer.id, type: 'player.left', data: { name: peer.name } });
    this.broadcast({ t: 'players', players: this.players });
    this.onChange?.();
  }

  private checkPeers(now: number): void {
    const t = this.tuning;
    for (const p of this.peers) {
      if (p.link.unsent > t.maxUnsentChars) this.drop(p, 'slow', '');
      else if (now - p.lastHeard > t.timeoutSeconds * 1000 && p.stage === 'playing') this.drop(p, 'lost', '');
      else if (now - p.since > t.joinTimeoutSeconds * 1000 && p.stage !== 'playing') this.drop(p, 'lost', '');
      else if (now - p.lastPing >= t.pingSeconds * 1000) {
        p.lastPing = now;
        if (p.stage !== 'hello') this.say(p, { t: 'ping', n: now });
      }
    }
  }

  private sendPresence(now: number): void {
    if (now - this.lastPresence < 1000 / this.tuning.presenceHz) return;
    this.lastPresence = now;
    if (this.myPresence) {
      this.presenceById.set(HOST_PLAYER_ID, this.myPresence);
      this.dirtyPresence.add(HOST_PLAYER_ID);
      this.myPresence = null;
    }
    if (this.dirtyPresence.size === 0) return;
    const list = [...this.dirtyPresence].flatMap((id) => {
      const data = this.presenceById.get(id);
      return data ? [{ id, data }] : [];
    });
    this.dirtyPresence.clear();
    if (list.length > 0) this.broadcast({ t: 'pres', list });
  }
}
