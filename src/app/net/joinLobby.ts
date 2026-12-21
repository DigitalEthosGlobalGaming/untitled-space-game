/** Getting into somebody's lobby with a join code: broker, direct connection, password. */
import type { DataConnection, Peer } from 'peerjs';
import type { LobbyTuning } from '../../game/config';
import type { Transport } from '../../net/transport';
import { peerIdOf } from './joinCode';
import { afterMs, enterLobby, type After, type EnterOptions } from './lobbyAuth';
import { LobbyError } from './lobbyError';
import { connectTo, detach, guestId, lobbyTuning, makePeer as realPeer, type MakePeer } from './peer';
import type { RtcTransport } from './webrtc';

export interface JoinLobbyOptions {
  askPassword: EnterOptions['askPassword'];
  /** Abort to give up: the promise rejects and everything is closed. */
  signal?: AbortSignal;
  tuning?: Partial<LobbyTuning>;
  makePeer?: MakePeer;
  after?: After;
  iterations?: number;
}

/** Resolves once the host let us in. Rejects with a LobbyError that says why not. */
export async function joinLobby(code: string, opts: JoinLobbyOptions): Promise<Transport> {
  const { signal, makePeer = realPeer, after = afterMs, askPassword, iterations } = opts;
  const tuning = lobbyTuning(opts.tuning);
  signal?.throwIfAborted();
  let peer: Peer | null = null;
  let link: RtcTransport | null = null;
  const stop = (): void => {
    peer?.destroy();
    link?.close();
  };
  signal?.addEventListener('abort', stop);
  try {
    try {
      peer = await makePeer(guestId(), { tuning });
    } catch {
      throw new LobbyError('noBroker');
    }
    if (signal?.aborted) stop();
    signal?.throwIfAborted();
    await reachBroker(peer, tuning, after);
    link = detach(await reachHost(peer, code, tuning, after));
    // The broker has done its part, and need not know how long we play.
    peer.destroy();
    if (!link.open) throw new LobbyError('lost');
    await enterLobby(link, { code, askPassword, iterations, after });
    return link;
  } catch (e) {
    stop();
    signal?.throwIfAborted();
    throw e;
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}

function reachBroker(peer: Peer, tuning: LobbyTuning, after: After): Promise<void> {
  return new Promise((resolve, reject) => {
    const fail = (): void => reject(new LobbyError('noBroker'));
    const cancel = after(tuning.brokerSeconds * 1000, fail);
    peer.on('open', () => {
      cancel();
      resolve();
    });
    peer.on('error', (e) => {
      cancel();
      if (e.type === 'browser-incompatible') reject(new LobbyError('unsupported'));
      else fail();
    });
    peer.on('close', () => {
      cancel();
      fail();
    });
  });
}

function reachHost(peer: Peer, code: string, tuning: LobbyTuning, after: After): Promise<DataConnection> {
  return new Promise((resolve, reject) => {
    const conn = connectTo(peer, peerIdOf(code));
    /** The host has answered: from here on it is between the two browsers. */
    const met = (): boolean => !!conn.peerConnection?.remoteDescription;
    const fail = (problem: 'noGame' | 'noBroker' | 'noPath' | 'timeout'): void => {
      cancel();
      reject(new LobbyError(problem));
    };
    const cancel = after(tuning.connectSeconds * 1000, () => fail(met() ? 'noPath' : 'timeout'));
    conn.on('open', () => {
      cancel();
      resolve(conn);
    });
    conn.on('error', () => fail('noPath'));
    conn.on('close', () => fail('noPath'));
    peer.on('error', (e) => {
      if (e.type === 'peer-unavailable' && !met()) fail('noGame');
      else if (e.type === 'webrtc') fail('noPath');
    });
    peer.on('disconnected', () => {
      if (!met()) fail('noBroker');
    });
  });
}
