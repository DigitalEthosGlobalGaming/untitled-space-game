/**
 * How two players' browsers find each other: the host's offer must reach the joiner and one
 * answer must come back. Here people paste the codes to each other, which needs no service at all.
 * Short join codes go through a PeerJS broker instead (hostLobby.ts, joinLobby.ts).
 */
export interface HostSignalling {
  /** Make `offer` available to one joiner and wait for their answer. */
  exchange(offer: string): Promise<string>;
}

export interface JoinSignalling {
  /** The host's offer. */
  offer(): Promise<string>;
  /** Return our answer to the host. */
  answer(code: string): Promise<void>;
}

/** Host by hand: show the invite, then `reply()` with what the joiner sends back. */
export class ManualHostSignalling implements HostSignalling {
  private resolve: ((code: string) => void) | null = null;
  private readonly onInvite: (code: string) => void;

  constructor(onInvite: (code: string) => void) {
    this.onInvite = onInvite;
  }

  exchange(offer: string): Promise<string> {
    return new Promise((resolve) => {
      this.resolve = resolve;
      this.onInvite(offer);
    });
  }

  /** Paste the joiner's reply code. Check it first with `decodeSdp(code, 'answer')` to report typos. */
  reply(code: string): void {
    this.resolve?.(code);
    this.resolve = null;
  }
}

/** Join by hand: given the pasted invite, `onReply` gets the code to send back to the host. */
export class ManualJoinSignalling implements JoinSignalling {
  private readonly invite: string;
  private readonly onReply: (code: string) => void;

  constructor(invite: string, onReply: (code: string) => void) {
    this.invite = invite;
    this.onReply = onReply;
  }

  offer(): Promise<string> {
    return Promise.resolve(this.invite);
  }

  answer(code: string): Promise<void> {
    this.onReply(code);
    return Promise.resolve();
  }
}
