/**
 * A game's lobby on the internet: holds a join code at the broker, lets connections through the
 * door (lobbyAuth.ts) and hands those who got in to the co-op session. Losing the broker only
 * keeps new players out for a while: the lobby goes back with the same code, and everyone
 * already in the game has a connection of their own.
 */
import type { DataConnection, Peer } from 'peerjs';
import type { LobbyTuning } from '../../game/config';
import type { Transport } from '../../net/transport';
import { peerIdOf, randomCode } from './joinCode';
import { afterMs, canUsePasswords, cleanPassword, LobbyDoor, type After } from './lobbyAuth';
import type { LobbyProblem } from './lobbyError';
import { detach, lobbyTuning, makePeer, type MakePeer } from './peer';

export type LobbyState =
  /** `problem`: why the last try to open failed. */
  | { step: 'closed'; problem: LobbyProblem | null }
  | { step: 'opening' }
  /** `online` false: the broker is out of reach, so nobody new can join right now. */
  | { step: 'open'; code: string; online: boolean };

export interface HostLobbyOptions {
  /** Somebody is in: `HostSession.accept`. */
  admit(link: Transport): void;
  tuning?: Partial<LobbyTuning>;
  makePeer?: MakePeer;
  makeCode?: () => string;
  after?: After;
  now?: () => number;
  iterations?: number;
}

/** A taken code is one in a billion; this many in a row means something else is wrong. */
const CODE_TRIES = 5;
/** A broker that kept us for this long is fine again: the next loss starts with a short wait (ms). */
const STEADY_MS = 60_000;

export class HostLobby {
  state: LobbyState = { step: 'closed', problem: null };
  onChange: (() => void) | null = null;
  private readonly opts: HostLobbyOptions;
  private readonly tuning: LobbyTuning;
  private readonly after: After;
  private readonly now: () => number;
  private readonly door: LobbyDoor;
  /** In memory only, so the host can look it up to tell a friend. */
  private secret = '';
  private code = '';
  private codeTries = 0;
  private peer: Peer | null = null;
  /** Counts openings: whatever an earlier one still had under way is void. */
  private round = 0;
  private retries = 0;
  private onlineSince = 0;
  private stopTimer: () => void = () => undefined;
  private readonly connecting = new Set<DataConnection>();

  constructor(opts: HostLobbyOptions) {
    this.opts = opts;
    this.tuning = lobbyTuning(opts.tuning);
    this.after = opts.after ?? afterMs;
    this.now = opts.now ?? (() => performance.now());
    this.door = new LobbyDoor({ ...opts, code: () => this.code });
  }

  get password(): string {
    return this.secret;
  }

  /** For everyone who joins from now on; empty: none. False if this page can't check passwords. */
  setPassword(password: string): boolean {
    const text = cleanPassword(password);
    if (text && !canUsePasswords()) return false;
    if (text !== this.secret) this.door.setPassword(text);
    this.secret = text;
    this.onChange?.();
    return true;
  }

  /** Get a code and let players in. */
  open(): void {
    if (this.state.step !== 'closed') return;
    this.round++;
    this.retries = 0;
    this.codeTries = 1;
    this.code = (this.opts.makeCode ?? randomCode)();
    this.set({ step: 'opening' });
    void this.connect();
  }

  /** No new players. Nobody already in the game notices. The next opening gets a new code. */
  close(problem: LobbyProblem | null = null): void {
    if (this.state.step === 'closed') return;
    this.round++;
    this.stopTimer();
    this.dropPeer();
    this.door.close();
    this.set({ step: 'closed', problem });
  }

  // ------------------------------------------------------------------ broker

  private async connect(): Promise<void> {
    const { round } = this;
    this.limit();
    let peer: Peer;
    try {
      const acceptOffer = (): boolean => this.connecting.size + this.door.waiting < this.tuning.maxWaiting;
      peer = await (this.opts.makePeer ?? makePeer)(peerIdOf(this.code), { tuning: this.tuning, acceptOffer });
    } catch {
      if (round === this.round) this.lost('noBroker');
      return;
    }
    if (round !== this.round || this.peer) return peer.destroy();
    this.peer = peer;
    const mine = (fn: () => void) => (): void => {
      if (this.peer === peer) fn();
    };
    let taken = false;
    let problem: LobbyProblem = 'noBroker';
    peer.on('open', mine(() => this.online()));
    peer.on('error', (e) => {
      // Told apart here; what follows from it is decided when the link to the broker is down.
      if (e.type === 'unavailable-id') taken = true;
      else if (e.type === 'browser-incompatible') problem = 'unsupported';
    });
    const down = mine(() => {
      if (taken && this.state.step === 'opening' && this.codeTries < CODE_TRIES) {
        this.codeTries++;
        this.code = (this.opts.makeCode ?? randomCode)();
        this.dropPeer();
        void this.connect();
      } else this.lost(problem);
    });
    peer.on('disconnected', down);
    peer.on('close', down);
    peer.on('connection', (conn) => this.meet(conn));
  }

  private online(): void {
    this.stopTimer();
    this.onlineSince = this.now();
    this.set({ step: 'open', code: this.code, online: true });
  }

  /** The broker is gone, or never answered. */
  private lost(problem: LobbyProblem): void {
    if (this.state.step === 'opening') return this.close(problem);
    if (this.state.step !== 'open') return;
    if (this.state.online) {
      if (this.now() - this.onlineSince > STEADY_MS) this.retries = 0;
      this.set({ ...this.state, online: false });
    }
    const waits = this.tuning.retrySeconds;
    const wait = waits[Math.min(this.retries++, waits.length - 1)]!;
    this.setTimer(wait, () => {
      const { peer } = this;
      if (peer?.disconnected && !peer.destroyed) {
        this.limit();
        peer.reconnect(); // same id, same token: the broker knows it is us
      } else {
        this.dropPeer();
        void this.connect();
      }
    });
  }

  /** Give the broker only so long to answer. */
  private limit(): void {
    this.setTimer(this.tuning.brokerSeconds, () => {
      if (this.state.step === 'open' && this.peer && !this.peer.disconnected) this.peer.disconnect(); // and on to the next try
      else this.lost('noBroker');
    });
  }

  private setTimer(seconds: number, fn: () => void): void {
    this.stopTimer();
    this.stopTimer = this.after(seconds * 1000, fn);
  }

  private dropPeer(): void {
    const { peer } = this;
    this.peer = null;
    for (const conn of this.connecting) conn.close();
    this.connecting.clear();
    peer?.destroy();
  }

  // ------------------------------------------------------------------ players

  /** Someone with the code is connecting. */
  private meet(conn: DataConnection): void {
    if (this.state.step !== 'open') return conn.close();
    this.connecting.add(conn);
    const giveUp = (): void => {
      stop();
      if (this.connecting.delete(conn)) conn.close();
    };
    const stop = this.after(this.tuning.connectSeconds * 1000, giveUp);
    conn.on('error', giveUp);
    conn.on('close', giveUp);
    conn.on('open', () => {
      stop();
      if (!this.connecting.delete(conn)) return;
      const link = detach(conn);
      if (link.open) this.door.receive(link);
      else link.close();
    });
  }

  private set(state: LobbyState): void {
    this.state = state;
    this.onChange?.();
  }
}
