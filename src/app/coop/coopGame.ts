/**
 * Co-op around one running game, on either side: connects the CoopSession to the GameSession
 * (what drives it, when a menu may pause it, rebuilding after a resync) and to the co-op HUD.
 * Has no DOM of its own, so tests run it with stand-ins.
 */
import type { ClientSession } from '../../net/clientSession';
import type { HostSession } from '../../net/hostSession';
import type { PlayerInfo } from '../../net/protocol';
import type { CoopHud } from '../../ui/coop/coopHud';
import type { PlayerRow } from '../../ui/shell/multiplayerScreens';
import type { GameSession } from '../session';
import { coopDriver, FROZEN_DRIVER } from './driver';
import type { HostLobby } from '../net/hostLobby';
import type { InviteFlow } from './inviteFlow';
import { closedText, troubleText } from './text';

const POLL_MS = 250;

export type CoopHost = Pick<GameSession, 'game' | 'onFrame' | 'setDriver' | 'setCoop' | 'setMenuPauses' | 'rebuild' | 'rebuilding'>;
export type CoopHudLike = Pick<CoopHud, 'colors' | 'setPlayers' | 'message' | 'setTrouble' | 'drawCursors' | 'dispose'>;

export interface CoopGameOptions {
  session: CoopHost;
  net: HostSession | ClientSession;
  hud: CoopHudLike;
  /** Host: the way in with a join code. */
  lobby?: HostLobby;
  /** Host: the invite by hand in progress. */
  invites?: InviteFlow;
  /** A guest's co-op game has ended. The game stands still. `intact`: it can be played on alone. */
  onClosed?(why: string, intact: boolean): void;
  /** The views could not be rebuilt: nothing can be shown any more. */
  onBroken?(e: unknown): void;
}

export class CoopGame {
  readonly net: HostSession | ClientSession;
  readonly lobby: HostLobby | null;
  readonly invites: InviteFlow | null;
  private readonly opts: CoopGameOptions;
  private readonly offs: (() => void)[] = [];
  private over = false;

  constructor(opts: CoopGameOptions) {
    const { session, net, hud } = opts;
    this.opts = opts;
    this.net = net;
    this.lobby = opts.lobby ?? null;
    this.invites = opts.invites ?? null;
    session.setDriver(coopDriver(net));
    session.setCoop(net.role);
    const ev = session.game.sim.events;
    const say = (e: { playerId: string; name?: string }, what: string): void => {
      const name = e.name ?? this.nameOf(e.playerId);
      if (name && e.playerId !== net.playerId) hud.message(`${name} ${what}`);
    };
    this.offs.push(
      ev.on('player.joined', (e) => say(e, 'joined')),
      ev.on('player.left', (e) => say(e, 'left')),
      ev.on('game.paused', (e) => say(e, 'paused the game')),
      ev.on('game.resumed', (e) => say(e, 'resumed the game')),
    );
    session.onFrame = (view, controller, dtMs) => {
      const { x, z } = view.rig.pose;
      net.setPresence({ cursor: controller.cursor, camera: { x, z } });
      hud.drawCursors(net.others(), view.rig.camera, dtMs / 1000);
    };
    if (net.role === 'client')
      net.onResync = () => {
        this.poll();
        // Everything on screen was built from the old state (see GameSession.rebuild).
        session.rebuild().catch((e: unknown) => this.opts.onBroken?.(e));
      };
    net.onChange = () => this.sync();
    const timer = setInterval(() => this.poll(), POLL_MS);
    this.offs.push(() => clearInterval(timer));
    this.sync();
  }

  /** Co-op is over; the game may go on. */
  get ended(): boolean {
    return this.over;
  }

  get hostName(): string {
    return this.net.players[0]?.name ?? 'The host';
  }

  /** For the Players screen. */
  rows(): PlayerRow[] {
    const { net } = this;
    return net.players.map((p, i) => {
      const you = p.id === net.playerId;
      const ms = net.role === 'host' ? net.ping(p.id) : i === 0 ? net.rtt : 0;
      return { ...p, you, color: this.opts.hud.colors.of(p.id), ping: you || ms === 0 ? null : ms, joining: net.role === 'host' && net.joining(p.id) };
    });
  }

  /** Stop watching (co-op is over, or the game is). Closing the connection is the driver's job. */
  end(): void {
    this.over = true;
    this.net.onChange = null;
    if (this.net.role === 'client') this.net.onResync = null;
    this.opts.session.onFrame = null;
    this.invites?.cancel();
    this.lobby?.close();
    for (const off of this.offs.splice(0)) off();
    this.opts.hud.dispose();
  }

  private nameOf(id: string): string {
    return this.net.players.find((p: PlayerInfo) => p.id === id)?.name ?? '';
  }

  private sync(): void {
    if (this.over) return;
    const { net } = this;
    const { session, hud } = this.opts;
    if (net.closed && net.role === 'client') {
      const why = closedText(net.closed, this.hostName);
      // A resync that failed half way leaves nothing to play on with.
      const intact = net.closed.code !== 'joinFailed';
      this.end();
      session.setDriver(FROZEN_DRIVER);
      this.opts.onClosed?.(why, intact);
      return;
    }
    hud.setPlayers(net.players, net.playerId);
    // The world is everyone's: an open menu pauses it only while nobody else is here.
    session.setMenuPauses(net.role === 'host' && net.players.length === 1);
    this.poll();
  }

  private poll(): void {
    if (this.over) return;
    const { net } = this;
    if (typeof document !== 'undefined' && document.hidden) net.setPresence({ cursor: null, camera: { x: 0, z: 0 } });
    if (net.role !== 'client') return;
    this.opts.hud.setTrouble(troubleText({ stalled: net.stalled, resyncing: net.resyncing || this.opts.session.rebuilding }, this.hostName));
  }
}
