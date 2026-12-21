/**
 * Item codex (T126): a page of the research screen. A grid of every item (undiscovered ones are
 * dark silhouettes without a name) and, for the selected one, its uses, products and sources
 * (codexModel.ts). Arrow keys move in the grid.
 */
import type { Game } from '../../game/game';
import { button, h, icon } from '../menus/dom';
import { codexEntry, codexItems, type CodexLine } from './codexModel';

const KIND_LABEL: Record<string, string> = {
  build: 'build',
  craft: 'craft',
  research: 'research',
  fuel: 'fuel',
  smelt: 'smelt',
  recycle: 'recycle',
  salvage: 'salvage',
};

export class CodexPanel {
  readonly root: HTMLElement;
  private readonly game: Game;
  private readonly count: HTMLElement;
  private readonly grid: HTMLElement;
  private readonly detail: HTMLElement;
  private readonly cells = new Map<string, HTMLButtonElement>();
  private selected: string | null = null;
  private sig = '';

  constructor(game: Game) {
    this.game = game;
    this.root = h('div', 'codex');
    const left = h('div', 'holo-panel codex-list');
    this.count = h('div', 'menu-heading');
    this.grid = h('div', 'codex-grid');
    left.append(this.count, this.grid);
    this.detail = h('div', 'holo-panel codex-detail');
    this.root.append(left, this.detail);
    this.root.style.display = 'none';
  }

  setOpen(open: boolean): void {
    this.root.style.display = open ? '' : 'none';
    if (!open) return;
    this.sig = '';
    this.update();
    if (this.selected) this.cells.get(this.selected)?.focus({ preventScroll: true });
  }

  /** Redraw if anything it shows changed. */
  update(): void {
    const r = this.game.sim.research;
    const sig = `${r.discoveredItems.size}|${r.unlocked.size}|${r.passedTests.size}|${this.selected}`;
    if (sig === this.sig) return;
    this.sig = sig;
    const items = codexItems(this.game);
    const found = items.filter((i) => i.found);
    this.selected ??= found[0]?.id ?? items[0]?.id ?? null;
    this.sig = `${r.discoveredItems.size}|${r.unlocked.size}|${r.passedTests.size}|${this.selected}`;
    this.count.textContent = `Items ${found.length} / ${items.length}`;
    for (const i of items) this.cell(i.id, i.found);
    this.renderDetail();
  }

  private cell(id: string, found: boolean): void {
    let el = this.cells.get(id);
    if (el && el.classList.contains('found') === found) {
      el.classList.toggle('selected', id === this.selected);
      return;
    }
    const next = button('', () => this.select(id), `holo-btn codex-cell${found ? ' found' : ''}`);
    const name = found ? this.game.sim.registry.items.get(id).name : '';
    next.setAttribute('aria-label', name || 'Undiscovered item');
    next.append(icon(id, 'codex-icon', false), h('span', 'codex-name', name || '—'));
    next.classList.toggle('selected', id === this.selected);
    if (el) el.replaceWith(next);
    else this.grid.append(next);
    el = next;
    this.cells.set(id, el);
  }

  private select(id: string): void {
    this.selected = id;
    this.update();
  }

  private renderDetail(): void {
    const id = this.selected;
    if (!id || !this.game.sim.research.isItemDiscovered(id)) {
      const ghost = h('div', 'codex-head unknown');
      if (id) ghost.append(icon(id, 'codex-big', false));
      this.detail.replaceChildren(ghost, h('div', 'holo-line dim', 'not found yet'));
      return;
    }
    const e = codexEntry(this.game, id);
    const head = h('div', 'codex-head');
    const text = h('div');
    text.append(h('div', 'holo-title', e.name.toUpperCase()), h('div', 'rs-desc', e.description));
    head.append(icon(id, 'codex-big', false), text);
    this.detail.replaceChildren(head, this.section('Used in', e.usedIn), this.section('Turns into', e.becomes), this.section('Comes from', e.sources));
  }

  private section(title: string, lines: readonly CodexLine[]): HTMLElement {
    const sec = h('div', 'menu-section');
    if (lines.length === 0) return sec;
    const rows = h('div', 'menu-rows');
    for (const l of lines.filter((x) => x.known)) {
      const row = h('div', 'codex-row');
      row.append(h('span', 'codex-kind', KIND_LABEL[l.kind] ?? l.kind));
      if (l.item) row.append(icon(l.item, 'holo-icon', false));
      row.append(h('span', undefined, l.name));
      if (l.note) row.append(h('span', 'codex-note', l.note));
      rows.append(row);
    }
    const hidden = lines.filter((x) => !x.known).length;
    if (hidden > 0) rows.append(h('div', 'codex-row dim', `+ ${hidden} unknown`));
    sec.append(h('div', 'menu-heading', title), rows);
    return sec;
  }

  /** Arrow keys (forwarded by the research screen). */
  onKey(e: KeyboardEvent): void {
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -this.columns(), ArrowDown: this.columns() };
    const d = step[e.key];
    if (d === undefined) return;
    e.preventDefault();
    const ids = [...this.cells.keys()];
    const next = ids[ids.indexOf(this.selected ?? '') + d];
    if (!next) return;
    this.select(next);
    this.cells.get(next)!.focus();
  }

  /** Cells per grid row as laid out now. */
  private columns(): number {
    const kids = [...this.grid.children] as HTMLElement[];
    const n = kids.findIndex((k) => k.offsetTop !== kids[0]!.offsetTop);
    return n > 0 ? n : Math.max(1, kids.length);
  }
}
