/**
 * The save list (T128), in two modes: 'load' picks a save to play, 'save' writes the running game
 * to a new or existing named save. Rename, delete, overwrite and going back to the running game's
 * own autosave confirm in place, in the row.
 */
import { cleanName, playSeconds, type SaveMeta, type SaveStore } from '../../save/store';
import { button, h } from '../menus/dom';
import type { Screen } from './menuShell';

export interface SavesHost {
  saves: SaveStore;
  /** After the rows were rebuilt: put the focus somewhere sensible. */
  refocus(): void;
  notice(text: string | null, bad?: boolean): void;
  /** Load mode: play this save. */
  load(meta: SaveMeta): void;
  /** Slot of the running game's autosave: loading it throws the present away, so it asks first. */
  ownSlot?: string;
  /** A save was renamed (it may be the running game's own). */
  renamed?(slot: string, name: string): void;
  /** Save mode: write the game to a new save (`name`) or over an existing one (`slot`). */
  save?(to: { name: string } | { slot: string }): Promise<void>;
  /** Save mode: only offer a new save; existing ones aren't shown (a co-op guest). */
  onlyNew?: boolean;
  /** Save mode: suggested name. */
  name?: string;
}

export function playTimeText(seconds: number): string {
  const m = Math.floor(seconds / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

export function saveDetails(m: SaveMeta): string {
  const when = new Date(m.savedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  return `Level ${m.level} · ${playTimeText(playSeconds(m))} · ${when}`;
}

type Pending = { slot: string; kind: 'delete' | 'overwrite' | 'load' | 'rename' };

export function savesScreen(mode: 'load' | 'save', host: SavesHost): Screen {
  const root = h('div', 'saves');
  const list = h('div', 'saves-list');
  let metas: SaveMeta[] = [];
  let pending: Pending | null = null;
  /** Row last asked about: gets the focus back. */
  let last = '';
  let gone = false;

  const fail = (what: string) => (e: unknown) => {
    console.warn(what, e);
    host.notice(what, true);
  };

  const refresh = async (): Promise<void> => {
    try {
      metas = await host.saves.list();
    } catch (e) {
      fail('Saves could not be read')(e);
    }
    if (!gone) render();
  };

  const act = (what: string, job: Promise<unknown>): void => {
    void job.catch(fail(what)).then(() => {
      pending = null;
      return refresh();
    });
  };

  const ask = (p: Pending | null): void => {
    pending = p;
    if (p) last = p.slot;
    render();
  };

  const nameInput = (value: string, onEnter: (name: string) => void): HTMLInputElement => {
    const input = h('input', 'holo-input');
    input.type = 'text';
    input.maxLength = 40;
    input.value = value;
    input.setAttribute('aria-label', 'Name');
    input.addEventListener('accept', () => onEnter(input.value));
    return input;
  };

  const confirmRow = (text: string, yes: string, onYes: () => void): HTMLElement[] => {
    const go = button(yes, onYes, 'holo-btn danger');
    const no = button('Cancel', () => ask(null));
    no.dataset.autofocus = '';
    return [h('span', 'save-ask', text), go, no];
  };

  const row = (m: SaveMeta): HTMLElement => {
    const el = h('div', 'save-row');
    if (pending?.slot === m.slot) {
      el.classList.add('asking');
      if (pending.kind === 'delete') el.append(...confirmRow(`Delete “${m.name}”?`, 'Delete', () => act('Could not delete the save', host.saves.delete(m.slot))));
      else if (pending.kind === 'load') el.append(...confirmRow('Go back to the last autosave? Newer progress is lost.', 'Go back', () => host.load(m)));
      else if (pending.kind === 'overwrite') el.append(...confirmRow(`Replace “${m.name}”?`, 'Replace', () => act('Could not save', host.save!({ slot: m.slot }))));
      else {
        const done = (name: string): void => act('Could not rename the save', host.saves.rename(m.slot, name).then(() => host.renamed?.(m.slot, cleanName(name, m.name))));
        const input = nameInput(m.name, done);
        input.dataset.autofocus = '';
        el.append(input, button('Rename', () => done(input.value)), button('Cancel', () => ask(null)));
      }
      return el;
    }
    const pick = button('', () => {
      if (mode === 'save') ask({ slot: m.slot, kind: 'overwrite' });
      else if (m.slot === host.ownSlot) ask({ slot: m.slot, kind: 'load' });
      else host.load(m);
    }, 'holo-btn save-pick');
    if (m.slot === last) pick.dataset.autofocus = '';
    const title = h('span', 'save-name', m.name);
    if (m.kind === 'auto') title.append(h('span', 'save-tag', 'autosave'));
    pick.append(title, h('span', 'save-info', saveDetails(m)));
    el.append(pick, button('Rename', () => ask({ slot: m.slot, kind: 'rename' }), 'holo-btn small'));
    if (mode === 'load') el.append(button('Export', () => act('Could not export the save', exportSave(host.saves, m.slot)), 'holo-btn small'));
    el.append(button('Delete', () => ask({ slot: m.slot, kind: 'delete' }), 'holo-btn small danger'));
    return el;
  };

  const create = (input: HTMLInputElement): void => act('Could not save', host.save!({ name: input.value }));
  const newName = mode === 'save' ? nameInput(host.name ?? '', () => create(newName!)) : null;

  function render(): void {
    const shown = metas.filter((m) => m.kind === 'manual' || (mode === 'load' && m.kind === 'auto'));
    list.replaceChildren(...shown.map(row));
    if (shown.length === 0 && mode === 'load') list.append(h('div', 'saves-none', 'No saves'));
    host.refocus();
  }

  if (newName) {
    const save = button('Save', () => create(newName), 'holo-btn primary');
    save.dataset.autofocus = '';
    const el = h('div', 'save-row save-new');
    el.append(newName, save);
    root.append(el);
  }
  if (!host.onlyNew) root.append(list);
  if (mode === 'load') {
    const file = h('input');
    file.type = 'file';
    file.accept = '.json,application/json';
    file.hidden = true;
    file.addEventListener('change', () => {
      const f = file.files?.[0];
      file.value = '';
      if (f) act(`“${f.name}” is not a save file`, f.text().then((t) => host.saves.importText(t)));
    });
    const foot = h('div', 'saves-foot');
    foot.append(button('Import file', () => file.click(), 'holo-btn small'), file);
    root.append(foot);
  }
  void refresh();

  return {
    title: mode === 'load' ? 'LOAD' : 'SAVE',
    el: root,
    back: () => {
      if (!pending) return false;
      ask(null);
      return true;
    },
    dispose: () => {
      gone = true;
    },
  };
}

async function exportSave(saves: SaveStore, slot: string): Promise<void> {
  const out = await saves.exportText(slot);
  if (!out) throw new Error('save not found');
  const url = URL.createObjectURL(new Blob([out.text], { type: 'application/json' }));
  const a = h('a');
  a.href = url;
  a.download = `${out.name.replace(/[^\w-]+/g, '_') || 'station'}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
