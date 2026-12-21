/**
 * The one place that touches PeerJS. It is used only to introduce two browsers to each other:
 * once their data channel is open, `detach` takes the connection away from it, and neither
 * PeerJS nor the broker can close or read it any more.
 *
 * PeerJS would act on anything the broker relays from strangers: answer calls, parse the
 * serialization format the sender picked, and keep messages for unknown connections without
 * limit. `makePeer` lets through only what our own game sends.
 */
import type { DataConnection, Peer, PeerOptions } from 'peerjs';
import { LOBBY_TUNING, type LobbyTuning } from '../../game/config';
import { RtcTransport } from './webrtc';

/** Text goes over the data channel as it is; PeerJS adds no format of its own. */
const RAW = 'raw';
/** Addresses one connection may send us; browsers have a handful. */
const MAX_CANDIDATES = 64;

export interface PeerSetup {
  tuning: LobbyTuning;
  /** Host: may another stranger's connection start? */
  acceptOffer?(): boolean;
}

export type MakePeer = (id: string, setup: PeerSetup) => Promise<Peer>;

function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** An id for a joining player: used once, means nothing. */
export function guestId(): string {
  return `jev-guest-${randomHex(12)}`;
}

/** Load PeerJS and contact the broker. The caller waits for `open` or `error`. */
export const makePeer: MakePeer = async (id, { tuning, acceptOffer }) => {
  const { Peer: PeerClass } = await import('peerjs');
  const options: PeerOptions = { ...tuning.broker, debug: 0, token: randomHex(16) };
  // Left out, not undefined: PeerJS then uses its own list.
  if (tuning.iceServers) options.config = { iceServers: tuning.iceServers };
  const peer = new PeerClass(id, options);
  filter(peer, acceptOffer ?? (() => false));
  return peer;
};

export function connectTo(peer: Peer, id: string): DataConnection {
  return peer.connect(id, { serialization: RAW, reliable: true, label: 'game' });
}

/** Drops broker messages that our game has no use for, before PeerJS sees them. */
function filter(peer: Peer, acceptOffer: () => boolean): void {
  // Private in PeerJS, so its version is pinned in package.json (lobby.test.ts runs the real one).
  const inner = peer as unknown as { _handleMessage(m: unknown): void };
  if (typeof inner._handleMessage !== 'function') throw new Error('unknown PeerJS version');
  const handle = inner._handleMessage.bind(peer);
  const candidates = new WeakMap<object, number>();
  inner._handleMessage = (raw) => {
    const m = raw as { type?: unknown; src?: unknown; payload?: Record<string, unknown> | null } | null;
    const payload = m?.payload;
    const id = payload?.connectionId;
    switch (m?.type) {
      case 'OPEN':
      case 'ID-TAKEN':
      case 'INVALID-KEY':
      case 'EXPIRE':
        return handle(m);
      case 'ERROR':
        return handle({ type: 'ERROR', payload: { msg: 'broker error' } });
      case 'OFFER':
        if (typeof m.src !== 'string' || typeof id !== 'string' || payload?.type !== 'data' || payload.serialization !== RAW) return;
        if (!peer.getConnection(m.src, id) && acceptOffer()) handle(m);
        return;
      case 'ANSWER':
      case 'CANDIDATE': {
        const conn = typeof m.src === 'string' && typeof id === 'string' ? peer.getConnection(m.src, id) : null;
        if (!conn) return;
        const n = (candidates.get(conn) ?? 0) + 1;
        candidates.set(conn, n);
        if (n <= MAX_CANDIDATES) handle(m);
        return;
      }
      default:
      // LEAVE too: somebody losing the broker says nothing about our connection to them.
    }
  };
}

/** Take an open connection out of PeerJS's hands. */
export function detach(conn: DataConnection): RtcTransport {
  const { peerConnection: pc, dataChannel } = conn;
  const link = new RtcTransport(pc, dataChannel);
  conn.removeAllListeners();
  pc.onicecandidate = pc.oniceconnectionstatechange = pc.ondatachannel = pc.ontrack = null;
  // Without a peer connection to close, this only makes PeerJS forget about it.
  (conn as { peerConnection: RTCPeerConnection | null }).peerConnection = null;
  conn.close();
  return link;
}

export function lobbyTuning(over?: Partial<LobbyTuning>): LobbyTuning {
  return { ...LOBBY_TUNING, ...over };
}
