/**
 * Co-op screens: Multiplayer (host or join) in the main menu, Players (who is here, join code,
 * password, kick) in the pause menu, and what a guest sees when the host is gone. Names from other players only
 * ever go through textContent.
 */
import type { InviteFlow } from '../../app/coop/inviteFlow';
import type { JoinFlow } from '../../app/coop/joinFlow';
import type { PlayerProfile } from '../../app/coop/profile';
import { lobbyText } from '../../app/coop/text';
import type { HostLobby } from '../../app/net/hostLobby';
import { joinLink, readCode, showCode } from '../../app/net/joinCode';
import { canUsePasswords, cleanPassword, MAX_PASSWORD } from '../../app/net/lobbyAuth';
import { MAX_NAME_LENGTH } from '../../net/protocol';
import { button, h } from '../menus/dom';
import { copyFrom, pasteInto } from './clipboard';
import type { Screen } from './menuShell';

/** Longest invite or reply code a field takes (they are a few hundred characters). */
const MAX_CODE = 1200;
/** The join code field also takes a whole link. */
const MAX_LINK = 300;
const SAME_NETWORK = 'All players must be on the same network.';
/** How often pings are refreshed (ms). */
const PING_MS = 500;

export interface MenuHost {
  refocus(): void;
  notice(text: string | null, bad?: boolean): void;
}

function field(label: string, value: string, maxLength: number): HTMLInputElement {
  const input = h('input', 'holo-input');
  input.type = 'text';
  input.maxLength = maxLength;
  input.value = value;
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.setAttribute('aria-label', label);
  return input;
}

function row(...els: (HTMLElement | string)[]): HTMLElement {
  const el = h('div', 'mp-row');
  el.append(...els);
  return el;
}

function nameRow(profile: PlayerProfile): HTMLElement {
  const input = field('Your name', profile.name, MAX_NAME_LENGTH);
  input.placeholder = 'Player';
  input.addEventListener('input', () => (profile.name = input.value));
  return row(h('span', 'mp-label', 'Your name'), input);
}

/** A code to hand over: the field is read-only and has a Copy button. */
function codeOut(label: string, code: string, menu: MenuHost): HTMLElement {
  const out = field(label, code, MAX_CODE);
  out.classList.add('mp-code');
  out.readOnly = true;
  out.addEventListener('focus', () => out.select());
  const copy = button('Copy', () => void copyFrom(out).then((ok) => menu.notice(ok ? 'Copied' : 'Press Ctrl+C to copy')), 'holo-btn primary');
  copy.dataset.autofocus = '';
  return row(out, copy);
}

/** A field for a code from the other player, with a Paste button that also submits. */
function codeIn(label: string, go: string, menu: MenuHost, submit: (code: string) => void): HTMLElement {
  const input = field(label, '', MAX_CODE);
  input.classList.add('mp-code');
  input.placeholder = label;
  const send = (): void => {
    if (input.value.trim()) submit(input.value);
  };
  input.addEventListener('accept', send);
  const paste = button('Paste', () =>
    void pasteInto(input).then((ok) => {
      if (ok) send();
      else menu.notice('Press Ctrl+V to paste');
    }),
  );
  return row(input, paste, button(go, send));
}

/** A password field that can be looked at. `onInput` hears every change. */
function passwordRow(label: string, value: string, onInput: (text: string) => void, ...more: HTMLElement[]): { el: HTMLElement; input: HTMLInputElement } {
  const input = field(label, value, MAX_PASSWORD);
  input.type = 'password';
  // Keeps password managers from offering the player's own.
  input.autocomplete = 'new-password';
  input.addEventListener('input', () => onInput(input.value));
  const show = button('Show', () => {
    const hidden = input.type === 'password';
    input.type = hidden ? 'text' : 'password';
    show.textContent = hidden ? 'Hide' : 'Show';
  });
  return { el: row(h('span', 'mp-label', 'Password'), input, show, ...more), input };
}

/** The host's password while opening a game, or why there can't be one here. */
function newPassword(value: string, onInput: (text: string) => void): HTMLElement {
  if (!canUsePasswords()) return h('div', 'mp-hint', NO_PASSWORDS);
  const { el, input } = passwordRow('Password for others to join', value, onInput);
  input.placeholder = 'Optional';
  return el;
}

const NO_PASSWORDS = 'A password needs a secure page: open the game through https.';
const DIRECT = 'Players connect directly and can see each other’s IP address. A public service introduces them.';
const BY_HAND = 'Connect without the lobby service';

function directHint(): HTMLElement {
  return h('div', 'mp-hint', DIRECT);
}

// ------------------------------------------------------------------ main menu

export function multiplayerScreen(act: { host(): void; join(): void }): Screen {
  const el = h('div', 'shell-list');
  for (const [label, go] of [['Host a game', act.host], ['Join a game', act.join]] as const) {
    const b = button('', go, 'holo-btn shell-item');
    b.append(h('span', 'shell-label', label));
    el.append(b);
  }
  return { title: 'MULTIPLAYER', el };
}

/** Which game to open to others, and with which password. */
export function hostScreen(act: { profile: PlayerProfile; newGame(password: string): void; load(password: string): void }): Screen {
  const el = h('div', 'mp');
  let password = '';
  const fresh = button('New game', () => act.newGame(password), 'holo-btn primary');
  fresh.dataset.autofocus = '';
  el.append(
    nameRow(act.profile),
    newPassword('', (t) => (password = t)),
    row(fresh, button('Saved game', () => act.load(password))),
    directHint(),
  );
  return { title: 'HOST', el };
}

export interface JoinHost extends MenuHost {
  profile: PlayerProfile;
  /** From a link: filled in, not used until the player says so. */
  code: string;
  /** Connecting by hand reaches only players on the same network. */
  localOnly: boolean;
}

export function joinScreen(flow: JoinFlow, host: JoinHost): Screen {
  const el = h('div', 'mp');
  let code = host.code;
  let byHand = false;
  let shown = '';
  let bar: HTMLElement | null = null;
  const cancel = (): HTMLElement => button('Cancel', () => flow.cancel());

  const start = (): HTMLElement[] => {
    if (byHand) {
      const out = [nameRow(host.profile), codeIn('Invite code', 'Join', host, (c) => void flow.start(c))];
      if (host.localOnly) out.push(h('div', 'mp-hint', SAME_NETWORK));
      return out;
    }
    const input = field('Join code', code, MAX_LINK);
    input.classList.add('mp-codein');
    input.placeholder = 'ABC-DEF';
    input.addEventListener('input', () => (code = input.value));
    const go = button('Join', () => {
      const read = readCode(code);
      if (read) void flow.join(read);
      else host.notice(code.trim() ? 'A join code has six letters and digits.' : 'Enter the join code.', true);
    }, 'holo-btn primary');
    input.addEventListener('accept', () => go.click());
    (code ? go : input).dataset.autofocus = '';
    const foot = h('div', 'mp-foot');
    foot.append(
      button(BY_HAND, () => {
        byHand = true;
        render();
      }, 'holo-btn small'),
    );
    return [nameRow(host.profile), row(h('span', 'mp-label', 'Join code'), input, go), directHint(), foot];
  };

  const password = (again: boolean, left: number): HTMLElement[] => {
    let text = '';
    const send = (): void => {
      if (text) flow.password(text);
    };
    const { el: line, input } = passwordRow('Password', '', (t) => (text = t));
    input.dataset.autofocus = '';
    input.addEventListener('accept', send);
    host.notice(again ? `Wrong password. ${left === 1 ? 'One try' : `${left} tries`} left.` : null, true);
    return [h('div', 'mp-hint', 'This game has a password.'), line, row(button('Join', send, 'holo-btn primary'), cancel())];
  };

  function render(): void {
    const s = flow.state;
    if (s.step === 'loading' && shown === 'loading') {
      if (bar) bar.style.width = `${Math.round(s.progress * 100)}%`;
      return;
    }
    shown = s.step;
    bar = null;
    host.notice(s.step === 'start' ? s.error : null, true);
    if (s.step === 'start') el.replaceChildren(...start());
    else if (s.step === 'password') el.replaceChildren(...password(s.again, s.left));
    else if (s.step === 'reply') el.replaceChildren(h('div', 'mp-hint', 'Send this reply code to the host.'), codeOut('Reply code', s.code, host), row(h('span', undefined, 'Waiting for the host'), cancel()));
    else if (s.step === 'loading' || s.step === 'ready') {
      const track = h('div', 'mp-bar');
      bar = h('i');
      bar.style.width = '0%';
      track.append(bar);
      el.replaceChildren(row(h('span', undefined, 'Connected. Loading the station')), track, row(cancel()));
    } else el.replaceChildren(row(h('span', undefined, s.step === 'preparing' ? 'Reading the invite' : 'Connecting')), row(cancel()));
    host.refocus();
  }
  flow.onChange = render;
  render();
  return {
    title: 'JOIN',
    el,
    back: () => {
      if (flow.busy) flow.cancel();
      else if (byHand) {
        byHand = false;
        render();
      } else return false;
      return true;
    },
    dispose: () => {
      flow.onChange = null;
      flow.cancel();
    },
  };
}

// ------------------------------------------------------------------ pause menu

export interface PlayerRow {
  id: string;
  name: string;
  color: string;
  /** Round trip in ms; null for this player, or when unknown. */
  ping: number | null;
  joining: boolean;
  you: boolean;
}

export interface PlayersHost extends MenuHost {
  profile: PlayerProfile;
  localOnly: boolean;
  /** Everyone, host first; empty while the game isn't open to others. */
  players(): PlayerRow[];
  /** Host only (null for a guest). Opens the game to others if it isn't yet. */
  open: (() => { lobby: HostLobby; invites: InviteFlow }) | null;
  /** Is there a game open to others already? */
  isOpen(): boolean;
  hasRoom(): boolean;
  kick(id: string): void;
}

export function playersScreen(host: PlayersHost): Screen {
  const el = h('div', 'mp');
  const list = h('div', 'mp');
  const invite = h('div', 'mp');
  const hand = h('div', 'mp mp-foot');
  el.append(list, invite);
  if (host.open) el.append(hand);
  const pings = new Map<string, HTMLElement>();
  let asking: string | null = null;
  let sig = '';
  let lobbySig = '';
  let handSig = '';
  let flow: InviteFlow | null = null;
  let lobby: HostLobby | null = null;
  /** What stands in the password field. */
  let draft = '';
  let byHand = false;

  const pingText = (p: PlayerRow): string => (p.you ? 'you' : p.joining ? 'joining' : p.ping === null ? '' : `${Math.round(p.ping)} ms`);

  const renderPlayers = (): void => {
    const players = host.players();
    if (asking !== null && !players.some((p) => p.id === asking)) asking = null;
    const next = JSON.stringify([asking, players.map((p) => [p.id, p.name, p.color])]);
    if (next !== sig) {
      sig = next;
      pings.clear();
      list.replaceChildren(
        ...players.map((p) => {
          if (p.id === asking) {
            const no = button('Cancel', () => ask(null));
            no.dataset.autofocus = '';
            return row(h('span', 'save-ask', `Remove ${p.name}?`), button('Remove', () => host.kick(p.id), 'holo-btn danger'), no);
          }
          const dot = h('i', 'coop-dot');
          dot.style.background = p.color;
          const ping = h('span', 'mp-ping');
          pings.set(p.id, ping);
          const r = row(dot, h('span', 'coop-name', p.name), ping);
          if (host.open && !p.you) r.append(button('Remove', () => ask(p.id), 'holo-btn small danger'));
          return r;
        }),
      );
      host.refocus();
    }
    for (const p of players) {
      const t = pings.get(p.id);
      if (t && t.textContent !== pingText(p)) t.textContent = pingText(p);
    }
  };
  function ask(id: string | null): void {
    asking = id;
    renderPlayers();
  }

  /** The way in with a join code. */
  const renderLobby = (): void => {
    if (!host.open) return;
    const s = lobby?.state ?? { step: 'closed' as const, problem: null };
    const room = !host.isOpen() || host.hasRoom();
    const next = JSON.stringify([s, room, lobby?.password]);
    if (next === lobbySig) return;
    lobbySig = next;
    const out: HTMLElement[] = [];
    if (s.step === 'closed') {
      if (s.problem) out.push(h('div', 'mp-error', lobbyText(s.problem)));
      const go = button('Open to other players', () => {
        const l = begin().lobby;
        l.setPassword(draft);
        l.open();
      }, 'holo-btn primary');
      go.dataset.autofocus = '';
      // The name goes out with the first player and stays.
      if (!host.isOpen()) out.push(nameRow(host.profile));
      out.push(newPassword(draft, (t) => (draft = t)), row(go), directHint());
    } else if (s.step === 'opening') out.push(row(h('span', undefined, 'Getting a join code'), button('Cancel', () => lobby?.close())));
    else {
      const copy = (label: string, text: string): HTMLButtonElement => button(label, () => void copyText(text));
      const code = showCode(s.code);
      const first = copy('Copy', code);
      first.classList.add('primary');
      first.dataset.autofocus = '';
      out.push(row(h('span', 'mp-join', code), first, copy('Copy link', joinLink(s.code, location))));
      if (!s.online) out.push(h('div', 'mp-error', 'New players can’t join right now. Reconnecting.'));
      else if (!room) out.push(h('div', 'mp-hint', 'The game is full.'));
      out.push(openPassword(), row(button('Close to new players', () => lobby?.close())), directHint());
    }
    invite.replaceChildren(...out);
    host.refocus();
  };

  /** The password of an open lobby: for whoever joins next. */
  const openPassword = (): HTMLElement => {
    if (!canUsePasswords()) return h('div', 'mp-hint', NO_PASSWORDS);
    const now = lobby!.password;
    const label = (): string => (!cleanPassword(draft) && now ? 'Remove' : 'Set');
    const same = (): boolean => cleanPassword(draft) === now;
    const apply = (): void => {
      if (same() || !lobby?.setPassword(draft)) return;
      host.notice(lobby.password ? 'Password set for new players' : 'Password removed');
    };
    const set = button(label(), apply);
    set.disabled = same();
    const { el: line, input } = passwordRow('Password for new players', draft, (t) => {
      draft = t;
      set.disabled = same();
      set.textContent = label();
    }, set);
    input.placeholder = 'None';
    input.addEventListener('accept', apply);
    return line;
  };

  const copyText = async (text: string): Promise<void> => {
    // Outside the panel's rows, but in the page: copying by hand needs a field to select.
    const out = field('Copy', text, MAX_LINK);
    out.classList.add('mp-code');
    out.readOnly = true;
    if (await copyFrom(out, () => invite.append(out))) {
      out.remove();
      host.notice('Copied');
    } else host.notice('Press Ctrl+C to copy');
  };

  /** One player at a time, with codes they send each other. */
  const renderHand = (): void => {
    if (!host.open) return;
    const s = flow?.state ?? { step: 'idle' as const, error: null };
    const room = !host.isOpen() || host.hasRoom();
    const next = JSON.stringify([s, room, byHand]);
    if (next === handSig) return;
    handSig = next;
    const cancel = (): HTMLElement => button('Cancel', () => flow?.cancel());
    const out: HTMLElement[] = [];
    if (s.step === 'idle') {
      if (s.error) out.push(h('div', 'mp-error', s.error));
      if (!byHand && !s.error)
        out.push(row(button(BY_HAND, () => {
          byHand = true;
          update();
        }, 'holo-btn small')));
      else if (room) {
        const go = button('Invite a player', () => void begin().invites.start());
        out.push(row(go));
        if (host.localOnly) out.push(h('div', 'mp-hint', SAME_NETWORK));
      } else out.push(h('div', 'mp-hint', 'The game is full.'));
    } else if (s.step === 'invite') {
      out.push(h('div', 'mp-hint', '1. Send this invite to one player.'), codeOut('Invite code', s.code, host));
      out.push(h('div', 'mp-hint', '2. Paste the reply code they send back.'), codeIn('Reply code', 'Connect', host, (code) => flow?.reply(code)));
      if (s.error) out.push(h('div', 'mp-error', s.error));
      out.push(row(cancel()));
    } else out.push(row(h('span', undefined, s.step === 'preparing' ? 'Making an invite' : 'Connecting'), cancel()));
    hand.replaceChildren(...out);
    host.refocus();
  };
  const update = (): void => {
    renderPlayers();
    renderLobby();
    renderHand();
  };
  /** Open the game to others (if it isn't yet) and follow both ways in. */
  const begin = (): { lobby: HostLobby; invites: InviteFlow } => {
    const ways = host.open!();
    ({ lobby, invites: flow } = ways);
    lobby.onChange = flow.onChange = update;
    return ways;
  };
  // Whatever was under way when the menu closed still is.
  if (host.open && host.isOpen()) draft = begin().lobby.password;
  update();
  const timer = setInterval(update, PING_MS);
  return {
    title: 'PLAYERS',
    el,
    back: () => {
      if (asking === null) return false;
      ask(null);
      return true;
    },
    dispose: () => {
      clearInterval(timer);
      if (flow) flow.onChange = null;
      if (lobby) lobby.onChange = null;
    },
  };
}

/** The host is gone: keep the station as one's own, or leave. */
export function hostGoneScreen(why: string, act: { stay: (() => void) | null; leave(): void }): Screen {
  const el = h('div', 'shell-list');
  el.append(h('div', 'mp-hint', why));
  if (act.stay) {
    const stay = button('Keep playing alone', act.stay, 'holo-btn shell-item primary');
    stay.append(h('span', 'shell-detail', 'as a game of your own'));
    stay.dataset.autofocus = '';
    el.append(stay);
  }
  el.append(button('Main menu', act.leave, 'holo-btn shell-item'));
  return { title: 'DISCONNECTED', el };
}
