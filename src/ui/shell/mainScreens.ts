/** The first screens of the main menu (T127) and the pause menu (T131). */
import type { SaveMeta } from '../../save/store';
import { button, h } from '../menus/dom';
import type { Screen } from './menuShell';
import { saveDetails } from './savesScreen';

function item(label: string, onClick: () => void, detail = ''): HTMLButtonElement {
  const b = button('', onClick, 'holo-btn shell-item');
  b.append(h('span', 'shell-label', label));
  if (detail) b.append(h('span', 'shell-detail', detail));
  return b;
}

export interface MainActions {
  multiplayer(): void;
  resume(meta: SaveMeta): void;
  newGame(): void;
  load(): void;
  settings(): void;
}

/** `find` gives the save Continue would load; asked again when the player comes back here. */
export function mainScreen(first: SaveMeta | null, act: MainActions, find: () => Promise<SaveMeta | null>): Screen {
  const el = h('div', 'shell-list');
  const resume = h('div', 'shell-resume');
  const showLatest = (latest: SaveMeta | null): void => {
    resume.replaceChildren();
    if (!latest) return;
    const go = item('Continue', () => act.resume(latest), `${latest.name} · ${saveDetails(latest)}`);
    go.classList.add('primary');
    resume.append(go);
  };
  showLatest(first);
  const load = item('Load', act.load);
  el.append(resume, item('New game', act.newGame), load, item('Multiplayer', act.multiplayer), item('Settings', act.settings));
  return { title: 'JEV', el, resumed: () => void find().then(showLatest) };
}

export interface PauseActions {
  /** The world stands still behind the menu. */
  pauses: boolean;
  resume(): void;
  /** Null when saves can't be kept. */
  save: (() => void) | null;
  /** A co-op guest saves a copy of the host's station. */
  guest: boolean;
  players(): void;
  /** Who is here, in a few words. */
  playersDetail: string;
  load(): void;
  settings(): void;
  mainMenu(): void;
}

export function pauseScreen(act: PauseActions): Screen {
  const el = h('div', 'shell-list');
  el.append(item('Resume', act.resume));
  if (act.save) el.append(item(act.guest ? 'Save a copy' : 'Save', act.save));
  el.append(item('Players', act.players, act.playersDetail), item('Load', act.load), item('Settings', act.settings), item('Main menu', act.mainMenu));
  return { title: act.pauses ? 'PAUSED' : 'MENU', el };
}
