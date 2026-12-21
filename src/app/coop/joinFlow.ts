/**
 * Joining a game, step by step, without any UI. With a join code: connect, enter the password if
 * there is one, download the station. By hand: paste the invite, hand back the reply code, wait
 * for the host, download. Every step can be cancelled, and every failure lands back on the first
 * step with a reason.
 */
import type { ClientSession } from '../../net/clientSession';
import type { Transport } from '../../net/transport';
import { ManualJoinSignalling, type JoinSignalling } from '../net/signalling';
import { closedText, connectErrorText } from './text';

export type JoinState =
  | { step: 'start'; error: string | null }
  /** On the way to the lobby, or having the password checked. */
  | { step: 'connecting' }
  /** The lobby has a password: `password()` goes on. */
  | { step: 'password'; again: boolean; left: number }
  /** Reading the invite and making the reply. */
  | { step: 'preparing' }
  /** The reply code is with the player; waiting for the host to use it. */
  | { step: 'reply'; code: string }
  /** Connected. `progress` 0..1 of the station has arrived. */
  | { step: 'loading'; progress: number }
  /** `onReady` has the game. */
  | { step: 'ready' };

export interface JoinDeps {
  /** Into the lobby behind a join code. */
  lobby(code: string, askPassword: (q: { again: boolean; left: number }) => Promise<string>, signal: AbortSignal): Promise<Transport>;
  /** By hand, with long codes. */
  connect(signalling: JoinSignalling, signal: AbortSignal): Promise<Transport>;
  createSession(link: Transport): ClientSession;
  /** Call `tick` every so often until the returned function is called. */
  every(tick: () => void): () => void;
}

export class JoinFlow {
  state: JoinState = { step: 'start', error: null };
  onChange: (() => void) | null = null;
  /** The station is here: play it with this session. */
  onReady: ((session: ClientSession) => void) | null = null;
  private readonly deps: JoinDeps;
  private attempt: AbortController | null = null;
  private answer: ((password: string) => void) | null = null;

  constructor(deps: JoinDeps) {
    this.deps = deps;
  }

  get busy(): boolean {
    return this.attempt !== null;
  }

  /** With a join code (as `readCode` gives it). */
  join(code: string): Promise<void> {
    return this.run({ step: 'connecting' }, (signal) =>
      this.deps.lobby(
        code,
        (q) =>
          new Promise((resolve) => {
            if (signal.aborted) return;
            this.answer = resolve;
            this.set({ step: 'password', ...q });
          }),
        signal,
      ),
    );
  }

  password(text: string): void {
    if (this.state.step !== 'password') return;
    this.set({ step: 'connecting' });
    this.answer?.(text);
    this.answer = null;
  }

  /** By hand, with the host's long invite code. */
  start(invite: string): Promise<void> {
    return this.run({ step: 'preparing' }, (signal) => {
      const signalling = new ManualJoinSignalling(invite, (code) => {
        if (!signal.aborted) this.set({ step: 'reply', code });
      });
      return this.deps.connect(signalling, signal);
    });
  }

  private async run(first: JoinState, connect: (signal: AbortSignal) => Promise<Transport>): Promise<void> {
    if (this.attempt || this.state.step === 'ready') return;
    const attempt = (this.attempt = new AbortController());
    const { signal } = attempt;
    this.set(first);
    try {
      const link = await connect(signal);
      if (signal.aborted) return link.close();
      this.download(link, attempt);
    } catch (e) {
      if (!signal.aborted) this.fail(connectErrorText(e));
    }
  }

  /** Give up and go back to the first step. */
  cancel(): void {
    if (!this.attempt) return;
    this.attempt.abort();
    this.attempt = this.answer = null;
    this.set({ step: 'start', error: null });
  }

  private download(link: Transport, attempt: AbortController): void {
    const session = this.deps.createSession(link);
    const stop = this.deps.every(() => session.update());
    const over = (): void => {
      stop();
      session.onChange = session.onGame = null;
    };
    attempt.signal.addEventListener('abort', () => {
      over();
      session.close();
      session.game?.dispose();
    });
    const changed = (): void => {
      if (session.closed) {
        over();
        this.fail(closedText(session.closed, session.players[0]?.name ?? 'The host'));
      } else this.set({ step: 'loading', progress: session.progress });
    };
    session.onChange = changed;
    session.onGame = () => {
      over();
      this.attempt = null;
      this.set({ step: 'ready' });
      this.onReady?.(session);
    };
    changed();
  }

  /** Back to the first step with a reason. */
  fail(error: string): void {
    this.attempt = this.answer = null;
    this.set({ step: 'start', error });
  }

  private set(state: JoinState): void {
    this.state = state;
    this.onChange?.();
  }
}
