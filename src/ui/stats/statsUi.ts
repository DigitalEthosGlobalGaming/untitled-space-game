/**
 * Station statistics UI, read-only over `game.stats`:
 * - Production panel (G): every item found with units gained and spent per minute; the picked
 *   one's last 5 minutes as mirrored bars (gained up, spent down). Refreshed once a second.
 * - Log panel (L): the station log, newest first, with play-time stamps. An entry that happened
 *   somewhere is a button that moves the camera there.
 * - Feed: the newest entries fade in at the bottom right for a few seconds, and out again.
 * One panel is open at a time.
 */
import type { Game } from '../../game/game';
import type { LogEntry } from '../../sim/stats/stationLog';
import { arrowNav, button, h, icon } from '../menus/dom';
import { BASE_ITEMS, itemName } from '../menus/inspect';
import { logText, logTone, type LogNames } from './logText';
import { flowBars, niceMax, playTime, rateNumber, type FlowBar } from './statModel';

export type StatsPanel = 'production' | 'log';

/** Seconds between refreshes of the open panel. */
const REFRESH = 1;
/** Entries the feed shows at once, and seconds each stays (fades included, see .log-toast). */
const FEED_MAX = 2;
const FEED_SECONDS = 7;
/** Graph size (CSS px). */
const GRAPH_W = 300;
const GRAPH_H = 118;
/** Bar colours, checked for contrast on the panel and for colour-blind separation. */
const GAINED = '#1fa9c9';
const SPENT = '#d9822b';
const INK = 'rgba(201, 246, 255, 0.7)';
const GRID = 'rgba(110, 230, 255, 0.18)';

export class StatsUi {
  /** Move the camera to a world position. */
  onGoTo: ((x: number, z: number) => void) | null = null;
  private readonly production: ProductionPanel;
  private readonly log: LogPanel;
  private readonly feed: LogFeed;
  private open_: StatsPanel | null = null;
  private t = 0;

  constructor(parent: HTMLElement, game: Game) {
    const names: LogNames = {
      item: (id) => itemName(game, id),
      building: (id) => game.sim.registry.buildings.tryGet(id)?.name.toLowerCase() ?? id,
      research: (id) => game.sim.registry.research.tryGet(id)?.name ?? id,
    };
    const close = () => this.close();
    this.production = new ProductionPanel(game, close);
    this.log = new LogPanel(game, names, close, (x, z) => this.onGoTo?.(x, z));
    this.feed = new LogFeed(game, names);
    // First in the layer, so popups and full-screen views cover them.
    parent.prepend(this.feed.root, this.production.root, this.log.root);
  }

  get open(): StatsPanel | null {
    return this.open_;
  }

  toggle(p: StatsPanel): void {
    this.setOpen(this.open_ === p ? null : p);
  }

  close(): void {
    this.setOpen(null);
  }

  private setOpen(p: StatsPanel | null): void {
    this.open_ = p;
    this.production.root.style.display = p === 'production' ? '' : 'none';
    this.log.root.style.display = p === 'log' ? '' : 'none';
    this.t = 0;
    this.update(0);
  }

  update(dt: number): void {
    this.feed.update(dt, this.open_ === 'log');
    if (!this.open_) return;
    this.t -= dt;
    if (this.t > 0) return;
    this.t = REFRESH;
    if (this.open_ === 'production') this.production.refresh();
    else this.log.refresh();
  }

  /** Screen-edge HUD elements (edge-scroll dead zones). */
  hudElements(): HTMLElement[] {
    return [this.production.root, this.log.root];
  }
}

function panel(cls: string, title: string, close: () => void): HTMLElement {
  const root = h('div', `holo-panel stats-panel ${cls}`);
  root.style.display = 'none';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-label', title);
  root.addEventListener('pointerdown', (e) => e.stopPropagation());
  const x = button('×', close, 'holo-btn menu-close');
  x.title = 'Close (Esc)';
  root.append(x, h('div', 'holo-title', title.toUpperCase()));
  arrowNav(root);
  return root;
}

// ------------------------------------------------------------------ production

interface FlowRow {
  el: HTMLButtonElement;
  gained: HTMLElement;
  spent: HTMLElement;
}

class ProductionPanel {
  readonly root: HTMLElement;
  private readonly game: Game;
  private readonly canvas: HTMLCanvasElement;
  private readonly readout: HTMLElement;
  private readonly name: HTMLElement;
  private readonly list: HTMLElement;
  private readonly rows = new Map<string, FlowRow>();
  private order = '';
  private item: string | null = null;
  private bars: FlowBar[] = [];
  private hover = -1;

  constructor(game: Game, close: () => void) {
    this.game = game;
    this.root = panel('production-panel', 'Production', close);
    const head = h('div', 'flow-head');
    this.name = h('span', 'flow-item');
    head.append(this.name, legend('gained', GAINED), legend('spent', SPENT));
    this.canvas = h('canvas', 'flow-graph');
    this.canvas.style.width = `${GRAPH_W}px`;
    this.canvas.style.height = `${GRAPH_H}px`;
    this.canvas.addEventListener('pointermove', (e) => {
      const i = Math.floor((e.offsetX / GRAPH_W) * this.bars.length);
      this.setHover(Math.max(0, Math.min(this.bars.length - 1, i)));
    });
    this.canvas.addEventListener('pointerleave', () => this.setHover(-1));
    this.readout = h('div', 'flow-readout');
    const cols = h('div', 'flow-row flow-cols');
    cols.append(h('span', 'flow-name', 'per minute'), h('span', 'flow-num', 'gained'), h('span', 'flow-num', 'spent'));
    this.list = h('div', 'flow-list');
    this.root.append(head, this.canvas, this.readout, cols, this.list);
  }

  refresh(): void {
    const g = this.game;
    const flows = g.stats.flows;
    const base = (i: string) => (BASE_ITEMS.includes(i) ? BASE_ITEMS.indexOf(i) : 99);
    const ids = new Set(flows.activeItems());
    for (const d of g.sim.registry.items.all()) if (base(d.id) < 99 || g.sim.research.isItemDiscovered(d.id)) ids.add(d.id);
    const items = [...ids].sort((a, b) => base(a) - base(b) || itemName(g, a).localeCompare(itemName(g, b)));
    const order = items.join();
    if (order !== this.order) {
      this.order = order;
      this.list.replaceChildren(...items.map((i) => this.row(i).el));
    }
    // Open on the busiest item.
    const busy = (i: string) => flows.rate(i).gained + flows.rate(i).spent;
    if (this.item === null) this.item = items.reduce<string | null>((m, i) => (m === null || busy(i) > busy(m) ? i : m), null);
    for (const i of items) {
      const row = this.row(i);
      const r = flows.rate(i);
      setText(row.gained, r.gained > 0 ? `+${rateNumber(r.gained)}` : '·');
      setText(row.spent, r.spent > 0 ? `−${rateNumber(r.spent)}` : '·');
      row.el.classList.toggle('selected', i === this.item);
      row.el.setAttribute('aria-pressed', String(i === this.item));
    }
    if (this.item === null) return;
    setText(this.name, itemName(g, this.item));
    this.bars = flowBars(flows, this.item);
    this.draw();
  }

  private row(item: string): FlowRow {
    let r = this.rows.get(item);
    if (r) return r;
    const el = button('', () => {
      this.item = item;
      this.refresh();
    }, 'holo-btn flow-row');
    const gained = h('span', 'flow-num');
    const spent = h('span', 'flow-num');
    el.append(icon(item), h('span', 'flow-name', itemName(this.game, item)), gained, spent);
    r = { el, gained, spent };
    this.rows.set(item, r);
    return r;
  }

  private setHover(i: number): void {
    if (i === this.hover) return;
    this.hover = i;
    this.draw();
  }

  private draw(): void {
    const bars = this.bars;
    const hov = bars[this.hover];
    const total = (k: 'gained' | 'spent') => bars.reduce((n, b) => n + b[k], 0);
    setText(
      this.readout,
      hov
        ? `${hov.to > 0 ? `${playTime(hov.from * 20)} to ${playTime(hov.to * 20)} ago` : 'just now'}: +${hov.gained} −${hov.spent}`
        : `5 min total: +${total('gained')} −${total('spent')}`,
    );
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const c = this.canvas;
    const w = Math.round(GRAPH_W * dpr);
    const hh = Math.round(GRAPH_H * dpr);
    if (c.width !== w || c.height !== hh) {
      c.width = w;
      c.height = hh;
    }
    const x = c.getContext('2d');
    if (!x) return;
    x.setTransform(dpr, 0, 0, dpr, 0, 0);
    x.clearRect(0, 0, GRAPH_W, GRAPH_H);
    const max = niceMax(Math.max(...bars.map((b) => Math.max(b.gained, b.spent)), 0));
    const plotH = GRAPH_H - 14; // time labels below
    const mid = Math.round(plotH / 2);
    const scale = (mid - 4) / max;
    x.fillStyle = GRID;
    for (const y of [4, mid, plotH - 4]) x.fillRect(0, y, GRAPH_W, 1);
    const step = GRAPH_W / Math.max(1, bars.length);
    bars.forEach((b, i) => {
      if (i === this.hover) {
        x.fillStyle = 'rgba(110, 230, 255, 0.12)';
        x.fillRect(i * step, 0, step, plotH);
      }
      const bar = (v: number, up: boolean, color: string) => {
        if (v <= 0) return;
        const len = Math.max(2, v * scale);
        const r = Math.min(3, len);
        x.fillStyle = color;
        x.beginPath();
        x.roundRect(i * step + 1, up ? mid - len : mid + 1, step - 2, len, up ? [r, r, 0, 0] : [0, 0, r, r]);
        x.fill();
      };
      bar(b.gained, true, GAINED);
      bar(b.spent, false, SPENT);
    });
    x.fillStyle = INK;
    x.font = '10px ui-monospace, Menlo, Consolas, monospace';
    x.textBaseline = 'top';
    x.fillText(`${max} per 15 s`, 2, 6);
    x.textBaseline = 'bottom';
    x.fillText('5 min ago', 0, GRAPH_H);
    x.textAlign = 'right';
    x.fillText('now', GRAPH_W, GRAPH_H);
    x.textAlign = 'left';
  }
}

function legend(label: string, color: string): HTMLElement {
  const el = h('span', 'flow-key');
  const sw = h('i');
  sw.style.background = color;
  el.append(sw, label);
  return el;
}

function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

// ------------------------------------------------------------------ log

class LogPanel {
  readonly root: HTMLElement;
  private readonly game: Game;
  private readonly names: LogNames;
  private readonly list: HTMLElement;
  private readonly goTo: (x: number, z: number) => void;
  private version = -1;

  constructor(game: Game, names: LogNames, close: () => void, goTo: (x: number, z: number) => void) {
    this.game = game;
    this.names = names;
    this.goTo = goTo;
    this.root = panel('log-panel', 'Station log', close);
    this.list = h('div', 'log-list');
    this.root.append(this.list);
  }

  refresh(): void {
    const log = this.game.stats.log;
    if (log.version === this.version) return;
    this.version = log.version;
    const focused = this.list.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.id : undefined;
    const rows = log
      .entries()
      .map((e) => this.row(e))
      .reverse();
    this.list.replaceChildren(...(rows.length ? rows : [h('div', 'holo-line dim', 'no entries')]));
    if (focused !== undefined) rows.find((r) => r.dataset.id === focused)?.focus();
  }

  private row(e: LogEntry): HTMLElement {
    const at = e.at;
    const el = at ? button('', () => this.goTo(at.x, at.z), 'holo-btn log-row') : h('div', 'log-row');
    if (at) el.title = 'Show where';
    el.dataset.id = String(e.id);
    el.append(h('span', 'log-time', playTime(e.tick)), line(e, this.names));
    if (at) el.append(h('span', 'log-go', '⌖'));
    return el;
  }
}

function line(e: LogEntry, names: LogNames): HTMLElement {
  return h('span', `log-text log-${logTone(e.kind)}`, `${logText(e, names)}${e.n > 1 ? ` ×${e.n}` : ''}`);
}

class LogFeed {
  readonly root: HTMLElement;
  private readonly game: Game;
  private readonly names: LogNames;
  /** Next entry id to show; entries already there when the UI starts are not news. */
  private next: number;
  private readonly shown: { el: HTMLElement; left: number }[] = [];

  constructor(game: Game, names: LogNames) {
    this.game = game;
    this.names = names;
    this.next = game.stats.log.next;
    this.root = h('div', 'log-feed');
    this.root.setAttribute('role', 'status');
  }

  update(dt: number, quiet: boolean): void {
    for (let i = this.shown.length - 1; i >= 0; i--) {
      const s = this.shown[i]!;
      s.left -= dt;
      if (s.left <= 0) this.drop(i);
    }
    const log = this.game.stats.log;
    if (log.next < this.next) this.next = log.next; // another run was loaded
    if (log.next === this.next) return;
    const fresh = log.entries().filter((e) => e.id >= this.next);
    this.next = log.next;
    // The open log panel already shows them.
    if (quiet) return;
    for (const e of fresh.slice(-FEED_MAX)) {
      while (this.shown.length >= FEED_MAX) this.drop(0);
      const el = h('div', 'log-toast');
      el.style.animationDuration = `${FEED_SECONDS}s`;
      el.append(line(e, this.names));
      this.root.append(el);
      this.shown.push({ el, left: FEED_SECONDS });
    }
  }

  private drop(i: number): void {
    this.shown[i]!.el.remove();
    this.shown.splice(i, 1);
  }
}
