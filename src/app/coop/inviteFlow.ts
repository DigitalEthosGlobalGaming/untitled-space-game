/**
 * Inviting one player, step by step, without any UI: make an invite, take their reply code,
 * connect. Lives with the running game, not with a menu, so the host can close the menu and play
 * on while the codes travel.
 */
import type { Transport } from '../../net/transport';
import { decodeSdp } from '../net/sdpCode';
import { ManualHostSignalling, type HostSignalling } from '../net/signalling';
import { connectErrorText } from './text';

export type InviteState =
  | { step: 'idle'; error: string | null }
  | { step: 'preparing' }
  /** The invite is with the player; waiting for the reply code. `error`: the last one pasted was no good. */
  | { step: 'invite'; code: string; error: string | null }
  | { step: 'connecting' };

export interface InviteDeps {
  connect(signalling: HostSignalling, signal: AbortSignal): Promise<Transport>;
  /** The player is connected. */
  accept(link: Transport): void;
  /** Throws a CodeError if this isn't a reply code. */
  check?(reply: string): void;
}

export class InviteFlow {
  state: InviteState = { step: 'idle', error: null };
  onChange: (() => void) | null = null;
  private readonly deps: InviteDeps;
  private attempt: { stop: AbortController; signalling: ManualHostSignalling } | null = null;

  constructor(deps: InviteDeps) {
    this.deps = deps;
  }

  async start(): Promise<void> {
    if (this.attempt) return;
    const stop = new AbortController();
    const { signal } = stop;
    const signalling = new ManualHostSignalling((code) => {
      if (!signal.aborted) this.set({ step: 'invite', code, error: null });
    });
    this.attempt = { stop, signalling };
    this.set({ step: 'preparing' });
    try {
      const link = await this.deps.connect(signalling, signal);
      if (signal.aborted) return link.close();
      this.attempt = null;
      this.deps.accept(link);
      this.set({ step: 'idle', error: null });
    } catch (e) {
      if (signal.aborted) return;
      this.attempt = null;
      this.set({ step: 'idle', error: connectErrorText(e) });
    }
  }

  /** The joining player's reply code. A bad one can be corrected: the invite stays good. */
  reply(code: string): void {
    if (this.state.step !== 'invite') return;
    try {
      (this.deps.check ?? ((c: string) => void decodeSdp(c, 'answer')))(code);
    } catch (e) {
      this.set({ ...this.state, error: connectErrorText(e) });
      return;
    }
    this.set({ step: 'connecting' });
    this.attempt?.signalling.reply(code);
  }

  cancel(): void {
    if (!this.attempt) return;
    this.attempt.stop.abort();
    this.attempt = null;
    this.set({ step: 'idle', error: null });
  }

  private set(state: InviteState): void {
    this.state = state;
    this.onChange?.();
  }
}
