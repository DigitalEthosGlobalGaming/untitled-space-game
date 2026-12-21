/**
 * Browser-to-browser links: one RTCPeerConnection with one reliable, ordered data channel per
 * joining player. Nothing here talks to a server, except STUN servers if any are configured.
 */
import { NET_TUNING } from '../../game/config';
import type { Transport } from '../../net/transport';
import { decodeSdp, encodeSdp } from './sdpCode';
import type { HostSignalling, JoinSignalling } from './signalling';

export interface RtcOptions {
  stunServers?: readonly string[];
  /** Abort to give up (the player pressed Cancel): the promise rejects and everything is closed. */
  signal?: AbortSignal;
}

/** Longest wait for the browser to list its addresses; whatever it has by then is used. */
const GATHER_MS = 3000;
/** Time to get through once the host has the reply. */
const CONNECT_MS = 20_000;
/**
 * A joiner offers the host's addresses to its browser again this often until connected. Browsers
 * stop trying an address after a while, and the host may take minutes to paste the reply.
 */
const RETRY_MS = 5000;
/** Messages kept for a transport nobody listens to yet; more is not a player. */
const MAX_EARLY = 64;
/** Grace for the last messages to leave before the connection is torn down. */
const LINGER_MS = 2000;

export class RtcTransport implements Transport {
  onClose: (() => void) | null = null;
  private receiver: ((text: string) => void) | null = null;
  private readonly early: string[] = [];
  private readonly pc: RTCPeerConnection;
  private readonly channel: RTCDataChannel;
  private closed = false;

  constructor(pc: RTCPeerConnection, channel: RTCDataChannel) {
    this.pc = pc;
    this.channel = channel;
    channel.addEventListener('message', (e: MessageEvent<unknown>) => {
      if (typeof e.data !== 'string') return this.close();
      if (this.receiver) this.receiver(e.data);
      else if (this.early.push(e.data) > MAX_EARLY) this.close();
    });
    channel.addEventListener('close', () => this.ended());
    pc.addEventListener('connectionstatechange', () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this.ended();
    });
  }

  get onMessage(): ((text: string) => void) | null {
    return this.receiver;
  }
  set onMessage(fn: ((text: string) => void) | null) {
    this.receiver = fn;
    if (fn) for (const t of this.early.splice(0)) fn(t);
  }

  /**
   * Names this very connection: the fingerprints of both ends' encryption keys. Both players see
   * the same value unless somebody sits between them.
   */
  get binding(): string {
    const prints = [this.pc.localDescription, this.pc.remoteDescription].map((d) => [...new Set([...(d?.sdp ?? '').matchAll(/^a=fingerprint:(\S+ \S+)/gm)].map((m) => m[1]!.toLowerCase()))].toSorted().join(','));
    return prints.toSorted().join('|');
  }

  get open(): boolean {
    return !this.closed && this.channel.readyState === 'open';
  }
  get unsent(): number {
    return this.channel.bufferedAmount;
  }

  send(text: string): void {
    if (!this.open) return;
    try {
      this.channel.send(text);
    } catch {
      this.close(); // the browser's send buffer is full
    }
  }

  close(): void {
    if (this.closed) return;
    // Closing the channel still delivers what was sent; closing the connection would cut it off.
    this.channel.close();
    this.ended();
  }

  /** The connection is gone, whoever noticed. */
  ended(): void {
    if (this.closed) return;
    this.closed = true;
    setTimeout(() => this.pc.close(), LINGER_MS);
    this.onClose?.();
  }
}

/** Host: invite one player. Resolves once they are connected; hand the result to `HostSession.accept`. */
export async function hostPeer(signalling: HostSignalling, opts: RtcOptions = {}): Promise<Transport> {
  return connect(opts, async (pc) => {
    const channel = pc.createDataChannel('game');
    await pc.setLocalDescription(await pc.createOffer());
    await gathered(pc);
    const answer = await signalling.exchange(encodeSdp(pc.localDescription!.sdp, 'offer'));
    await pc.setRemoteDescription({ type: 'answer', sdp: decodeSdp(answer, 'answer') });
    await within(opened(channel), CONNECT_MS);
    return new RtcTransport(pc, channel);
  });
}

/** Joiner: answer an invite. Resolves once connected; create a `ClientSession` with the result. */
export async function joinPeer(signalling: JoinSignalling, opts: RtcOptions = {}): Promise<Transport> {
  return connect(opts, async (pc) => {
    const offer = await signalling.offer();
    const link = new Promise<Transport>((resolve, reject) => {
      pc.addEventListener('datachannel', (e) => {
        // Wrapped at once, so no message can arrive unheard while the channel opens.
        const t = new RtcTransport(pc, e.channel);
        opened(e.channel).then(() => resolve(t), reject);
      });
    });
    await pc.setRemoteDescription({ type: 'offer', sdp: decodeSdp(offer, 'offer') });
    await pc.setLocalDescription(await pc.createAnswer());
    await gathered(pc);
    await signalling.answer(encodeSdp(pc.localDescription!.sdp, 'answer'));
    // No time limit: the host may take minutes to paste the reply.
    const addresses = pc.remoteDescription!.sdp.split(/\r?\n/).flatMap((l) => (l.startsWith('a=candidate:') ? [l.slice(2)] : []));
    const retry = setInterval(() => {
      if (pc.signalingState === 'closed') return clearInterval(retry);
      for (const candidate of addresses) pc.addIceCandidate({ candidate, sdpMLineIndex: 0 }).catch(() => undefined);
    }, RETRY_MS);
    return link.finally(() => clearInterval(retry));
  });
}

// ------------------------------------------------------------------ helpers

async function connect(opts: RtcOptions, run: (pc: RTCPeerConnection) => Promise<Transport>): Promise<Transport> {
  const urls = [...(opts.stunServers ?? NET_TUNING.stunServers)];
  const { signal } = opts;
  signal?.throwIfAborted();
  const pc = new RTCPeerConnection({ iceServers: urls.length > 0 ? [{ urls }] : [] });
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal!.reason as Error);
    signal?.addEventListener('abort', onAbort);
  });
  try {
    return await Promise.race([run(pc), aborted]);
  } catch (e) {
    pc.close();
    throw e;
  } finally {
    signal?.removeEventListener('abort', onAbort!);
  }
}

function gathered(pc: RTCPeerConnection): Promise<void> {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete') return resolve();
    const timer = setTimeout(resolve, GATHER_MS);
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState !== 'complete') return;
      clearTimeout(timer);
      resolve();
    });
  });
}

function opened(channel: RTCDataChannel): Promise<void> {
  return new Promise((resolve, reject) => {
    if (channel.readyState === 'open') return resolve();
    channel.addEventListener('open', () => resolve());
    channel.addEventListener('close', () => reject(new Error('The connection was closed.')));
  });
}

function within<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Could not reach the other player.')), ms);
    p.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}
