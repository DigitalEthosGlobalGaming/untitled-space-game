/**
 * Research tree screen (R / gamepad Back / the Research toolbar button): a full-screen holo
 * overlay. Time keeps running (pause with Space as usual).
 *
 * The root node sits in the centre and labelled branches radiate outward (layout: treeLayout.ts).
 * Only visible nodes render (all prerequisites unlocked); an unlocked node with hidden children
 * shows a faint dangling stub so the player knows there is more.
 *
 * Mouse: click a node to select it and show its details; the details panel's Research button
 * queues it (or starts it when nothing is being researched). Ctrl-click queues directly.
 * Drag to pan, wheel to zoom. Keyboard / controller: arrow keys move between connected nodes,
 * Enter does what the Research button does, Ctrl+Enter (or Q) queues it, Delete removes it from the queue,
 * Esc / R closes. The Codex button (or C / gamepad Y) swaps the tree for the item codex
 * (codexPanel.ts). Every action is a command (`research.start` / `research.queue` /
 * `research.dequeue`); the screen only reads sim state.
 */
import { isResearchAvailable, isResearchRevealed } from '../../content/research';
import type { ResearchDef } from '../../content/types';
import type { Game } from '../../game/game';
import type { CommandPayloads, CommandType } from '../../net/commands';
import { button, costChip, h, icon } from '../menus/dom';
import { itemName } from '../menus/inspect';
import { CodexPanel } from './codexPanel';
import { describeEffects } from './describe';
import { branchAngle, layoutResearch, RING_PX, type NodeLayout } from './treeLayout';

type Send = <K extends CommandType>(type: K, data: CommandPayloads[K]) => void;
type Status = 'unlocked' | 'active' | 'queued' | 'available';

const MIN_ZOOM = 0.35;
const MAX_ZOOM = 1.8;
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

export class ResearchScreen {
  readonly root: HTMLElement;
  private readonly game: Game;
  private readonly send: Send;
  private readonly viewport: HTMLElement;
  private readonly world: HTMLElement;
  private readonly edges: SVGSVGElement;
  private readonly nodesLayer: HTMLElement;
  private readonly detail: HTMLElement;
  private readonly queueList: HTMLElement;
  private readonly side: HTMLElement;
  private readonly hint: HTMLElement;
  private readonly codex: CodexPanel;
  private readonly codexBtn: HTMLButtonElement;
  private codexOpen = false;
  private readonly layout: Map<string, NodeLayout>;
  private readonly nodeEls = new Map<string, HTMLButtonElement>();
  /** Nodes the player has already seen revealed (new ones animate in). */
  private readonly seen = new Set<string>();
  /**
   * Nodes hinted at since the tree was last open (T100: a new item, a test's revealed research):
   * they glow until the player has had the tree open.
   */
  private readonly hinted = new Set<string>();
  private _open = false;
  private selected: string | null = null;
  private panX = 0;
  private panY = 0;
  private zoom = 0.85;
  private sig = '';
  private detailSig = '';
  private t = 0;
  private drag: { id: number; x: number; y: number; moved: boolean } | null = null;
  private suppressClick = false;
  private readonly listeners = new AbortController();

  constructor(parent: HTMLElement, game: Game, send: Send) {
    this.game = game;
    this.send = send;
    this.layout = layoutResearch(game.sim.registry.research.all());
    for (const d of this.visibleDefs()) this.seen.add(d.id);

    this.root = h('div', 'research-screen');
    this.root.style.display = 'none';
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-label', 'Research');
    this.root.addEventListener('pointerdown', (e) => e.stopPropagation());

    const header = h('div', 'rs-header');
    const close = button('×', () => this.onClose?.(), 'holo-btn menu-close');
    close.title = 'Close (Esc)';
    this.hint = h('span', 'holo-hint', 'click: details · ctrl-click: queue · drag: pan · wheel: zoom · arrows + Enter · Esc closes');
    this.codexBtn = button('Codex', () => this.toggleCodex(), 'holo-btn small rs-codex-btn');
    this.codexBtn.title = 'Every item the station has found';
    header.append(h('span', 'rs-title', 'RESEARCH'), this.codexBtn, this.hint, close);

    this.viewport = h('div', 'rs-viewport');
    this.world = h('div', 'rs-world');
    this.edges = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.edges.setAttribute('class', 'rs-edges');
    this.nodesLayer = h('div', 'rs-nodes');
    this.world.append(this.edges, this.nodesLayer);
    this.viewport.append(this.world);

    const side = h('div', 'holo-panel rs-side');
    this.detail = h('div', 'rs-detail');
    const qhead = h('div', 'menu-heading', 'Queue');
    this.queueList = h('div', 'rs-queue');
    side.append(this.detail, h('div', 'menu-section'), qhead, this.queueList);

    this.side = side;
    this.codex = new CodexPanel(game);
    this.root.append(this.viewport, this.codex.root, header, side);
    parent.append(this.root);
    this.bindPointer();
    window.addEventListener('keydown', (e) => this.onKey(e), { signal: this.listeners.signal });
  }

  dispose(): void {
    this.listeners.abort();
  }

  /** Called by the close button (the controller decides how closing works). */
  onClose: (() => void) | null = null;

  get isOpen(): boolean {
    return this._open;
  }

  /** Light up nodes (they glow next time the tree is open). */
  glow(ids: readonly string[]): void {
    for (const id of ids) if (this.game.sim.registry.research.tryGet(id)) this.hinted.add(id);
    this.sig = '';
  }

  /** Whether any node is waiting to be seen (the toolbar button pulses meanwhile). */
  get hasHints(): boolean {
    return this.hinted.size > 0;
  }

  setOpen(open: boolean): void {
    if (open === this._open) return;
    this._open = open;
    this.root.style.display = open ? '' : 'none';
    if (!open) {
      this.setCodex(false);
      // Seen: the glow ends once the tree has been open.
      this.hinted.clear();
      if (this.root.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
      return;
    }
    this.sig = '';
    this.detailSig = '';
    const r = this.game.sim.research;
    if (!this.selected || !this.isVisible(this.selected)) this.selected = r.active ?? this.rootId();
    this.render();
    this.centerOn(this.selected, false);
    this.focusSelected();
  }

  toggle(): void {
    this.setOpen(!this._open);
  }

  /** Swap between the tree and the item codex. */
  toggleCodex(): void {
    this.setCodex(!this.codexOpen);
  }

  /** One step back (from the codex to the tree). False if there is nowhere to go back to. */
  back(): boolean {
    if (!this.codexOpen) return false;
    this.setCodex(false);
    return true;
  }

  private setCodex(open: boolean): void {
    if (open === this.codexOpen) return;
    this.codexOpen = open;
    this.viewport.style.display = this.side.style.display = this.hint.style.display = open ? 'none' : '';
    this.codexBtn.classList.toggle('selected', open);
    this.codex.setOpen(open);
    if (!open && this._open) {
      this.render();
      this.focusSelected();
    }
  }

  update(dt: number): void {
    if (!this._open) return;
    this.t -= dt;
    if (this.t > 0) return;
    this.t = 0.2;
    if (this.codexOpen) this.codex.update();
    else this.render();
  }

  // ------------------------------------------------------------------ state helpers

  private defs(): readonly ResearchDef[] {
    return this.game.sim.registry.research.all();
  }

  private visibleDefs(): ResearchDef[] {
    const r = this.game.sim.research;
    return this.defs().filter((d) => isResearchRevealed(d, r));
  }

  private isVisible(id: string): boolean {
    const d = this.game.sim.registry.research.tryGet(id);
    return !!d && isResearchRevealed(d, this.game.sim.research);
  }

  private rootId(): string | null {
    return this.defs().find((d) => d.prerequisites.length === 0)?.id ?? null;
  }

  private status(id: string): Status {
    const r = this.game.sim.research;
    if (r.isUnlocked(id)) return 'unlocked';
    if (r.active === id) return 'active';
    if (r.queue.includes(id)) return 'queued';
    return 'available';
  }

  // ------------------------------------------------------------------ actions

  private start(id: string): void {
    const def = this.game.sim.registry.research.tryGet(id);
    if (!def || !isResearchAvailable(def, this.game.sim.research) || this.game.sim.research.active === id) return;
    this.send('research.start', { node: id });
    this.t = 0;
  }

  private enqueue(id: string): void {
    const def = this.game.sim.registry.research.tryGet(id);
    if (!def || !isResearchAvailable(def, this.game.sim.research)) return;
    this.send('research.queue', { node: id });
    this.t = 0;
  }

  /** The Research button / Enter: start when nothing is active, otherwise add to the queue. */
  private research(id: string): void {
    const r = this.game.sim.research;
    if (r.active === null) this.start(id);
    else if (r.active !== id && !r.queue.includes(id)) this.enqueue(id);
  }

  private dequeue(id: string): void {
    this.send('research.dequeue', { node: id });
    this.t = 0;
  }

  private select(id: string, focus = true): void {
    this.selected = id;
    for (const [k, el] of this.nodeEls) el.classList.toggle('selected', k === id);
    this.detailSig = '';
    this.renderDetail();
    if (focus) this.focusSelected();
  }

  private focusSelected(): void {
    if (this.selected) this.nodeEls.get(this.selected)?.focus({ preventScroll: true });
  }

  // ------------------------------------------------------------------ rendering

  private render(): void {
    const r = this.game.sim.research;
    const visible = this.visibleDefs();
    const sig = [
      visible.map((d) => d.id).join(','),
      [...r.unlocked].join(','),
      r.active ?? '',
      r.queue.join(','),
      JSON.stringify(r.delivered),
      this.game.sim.paused,
    ].join('|');
    if (sig !== this.sig) {
      this.sig = sig;
      const hadFocus = this.root.contains(document.activeElement) && document.activeElement?.classList.contains('rs-node');
      this.renderTree(visible);
      this.renderQueue();
      if (hadFocus) this.focusSelected();
    }
    this.renderDetail();
    this.applyTransform();
  }

  private renderTree(visible: ResearchDef[]): void {
    const reg = this.game.sim.registry;
    const r = this.game.sim.research;
    const vis = new Set(visible.map((d) => d.id));
    // Edges (prerequisite -> node) between visible nodes, plus stubs toward hidden children.
    const lines: string[] = [];
    for (const d of visible) {
      const b = this.layout.get(d.id)!;
      for (const p of d.prerequisites) {
        if (!vis.has(p)) continue;
        const a = this.layout.get(p)!;
        const cls = r.isUnlocked(d.id) ? 'done' : r.active === d.id ? 'active' : 'open';
        lines.push(`<line class="rs-edge ${cls}" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"/>`);
      }
      if (!r.isUnlocked(d.id)) continue;
      for (const c of reg.research.all()) {
        if (vis.has(c.id) || !c.prerequisites.includes(d.id)) continue;
        const cl = this.layout.get(c.id)!;
        const dx = cl.x - b.x;
        const dy = cl.y - b.y;
        const len = Math.hypot(dx, dy) || 1;
        const s = Math.min(70, len * 0.4);
        lines.push(`<line class="rs-edge stub" x1="${b.x}" y1="${b.y}" x2="${Math.round(b.x + (dx / len) * s)}" y2="${Math.round(b.y + (dy / len) * s)}"/>`);
      }
    }
    // Branch labels, just beyond the branch's first ring.
    const branches = new Map<string, number>();
    for (const d of visible) if (d.prerequisites.length > 0) branches.set(d.branch, Math.max(branches.get(d.branch) ?? 0, 1));
    const labels: string[] = [];
    for (const name of branches.keys()) {
      const a = branchAngle(name);
      const rad = RING_PX * 0.52;
      labels.push(
        `<text class="rs-branch" x="${Math.round(Math.cos(a) * rad)}" y="${Math.round(Math.sin(a) * rad)}" text-anchor="middle" dominant-baseline="middle">${name.toUpperCase()}</text>`,
      );
    }
    this.edges.innerHTML = lines.join('') + labels.join('');

    this.nodesLayer.replaceChildren();
    this.nodeEls.clear();
    for (const d of visible) {
      const el = this.nodeEl(d);
      if (!this.seen.has(d.id)) {
        this.seen.add(d.id);
        el.classList.add('reveal');
      }
      this.nodeEls.set(d.id, el);
      this.nodesLayer.append(el);
    }
    if (this.selected && !vis.has(this.selected)) this.selected = r.active ?? this.rootId();
    if (this.selected) this.nodeEls.get(this.selected)?.classList.add('selected');
  }

  private nodeEl(d: ResearchDef): HTMLButtonElement {
    const st = this.status(d.id);
    const l = this.layout.get(d.id)!;
    const el = h('button', `rs-node ${st}${d.prerequisites.length === 0 ? ' root' : ''}${this.hinted.has(d.id) && st !== 'unlocked' ? ' glow' : ''}`);
    el.type = 'button';
    el.style.left = `${l.x}px`;
    el.style.top = `${l.y}px`;
    el.dataset.id = d.id;
    el.addEventListener('mousedown', (e) => e.preventDefault());
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.suppressClick) return;
      this.select(d.id, e.detail === 0);
      if (e.ctrlKey || e.metaKey) this.enqueue(d.id);
    });
    el.append(h('div', 'rs-node-name', d.name));
    const r = this.game.sim.research;
    if (st === 'unlocked') el.append(h('div', 'rs-node-state', '✓ researched'));
    else {
      const prog = this.game.research.progressOf(d.id);
      const costs = h('div', 'rs-node-costs');
      for (const c of prog.items) costs.append(costChip(c.item, st === 'active' ? `${c.delivered}/${c.required}` : c.required));
      el.append(costs);
      if (st === 'active') {
        const bar = h('div', 'rs-bar');
        const fill = h('div', 'rs-bar-fill');
        fill.style.width = `${Math.round(prog.fraction * 100)}%`;
        bar.append(fill);
        el.append(bar);
      }
      if (st === 'queued') el.append(h('span', 'rs-badge', String(r.queue.indexOf(d.id) + 1)));
    }
    el.title = d.description ?? d.name;
    return el;
  }

  private renderDetail(): void {
    const id = this.selected;
    const r = this.game.sim.research;
    const sig = `${id}|${this.sig}`;
    if (sig === this.detailSig) return;
    this.detailSig = sig;
    const def = id ? this.game.sim.registry.research.tryGet(id) : undefined;
    if (!def || !this.isVisible(def.id)) {
      this.detail.replaceChildren(h('div', 'holo-line dim', 'select a node'));
      return;
    }
    const reg = this.game.sim.registry;
    const st = this.status(def.id);
    const out: HTMLElement[] = [h('div', 'holo-title', def.name.toUpperCase())];
    out.push(h('div', 'rs-branch-tag', def.branch));
    if (def.description) out.push(h('div', 'rs-desc', def.description));

    const status = h('div', 'menu-section');
    const statusText: Record<Status, string> = {
      unlocked: 'researched',
      active: this.game.sim.paused ? 'researching (paused)' : 'researching: drones deliver the cost to the Core',
      queued: `queued #${r.queue.indexOf(def.id) + 1}`,
      available: 'available',
    };
    const kv = h('div', `menu-kv tone-${st === 'unlocked' || st === 'active' ? 'good' : st === 'queued' ? 'warn' : 'info'}`);
    kv.append(h('span', 'menu-k', 'status'), h('span', 'menu-v', statusText[st]));
    status.append(h('div', 'menu-heading', 'Status'), kv);
    out.push(status);

    const cost = h('div', 'menu-section');
    const rows = h('div', 'menu-rows');
    const prog = this.game.research.progressOf(def.id);
    for (const c of prog.items) {
      const row = h('div', 'holo-row item-row');
      row.classList.toggle('full', c.delivered >= c.required && st !== 'available' && st !== 'queued');
      const stock = this.game.stockCount(c.item);
      row.append(icon(c.item, ''), h('span', 'holo-name', itemName(this.game, c.item)), h('span', 'holo-count', `${c.delivered} / ${c.required}`));
      if (st === 'available' || st === 'queued' || (st === 'active' && c.delivered < c.required)) {
        const net = h('span', `rs-stock${stock < c.required - c.delivered ? ' short' : ''}`, `net ${stock}`);
        row.append(net);
      }
      rows.append(row);
    }
    cost.append(h('div', 'menu-heading', 'Cost (delivered / required)'), rows);
    out.push(cost);

    const eff = describeEffects(reg, def);
    if (eff.length) {
      const sec = h('div', 'menu-section');
      const er = h('div', 'menu-rows');
      for (const e of eff) er.append(h('div', 'holo-line', e));
      sec.append(h('div', 'menu-heading', 'Unlocks'), er);
      out.push(sec);
    }

    const ctl = h('div', 'menu-row wrap rs-actions');
    if (st === 'available') {
      const b = button('Research', () => this.research(def.id), 'holo-btn primary');
      b.title = r.active === null ? 'Start researching (Enter)' : 'Add to the queue (Enter)';
      ctl.append(b);
      if (r.active !== null) ctl.append(button('Start now', () => this.start(def.id)));
    }
    if (st === 'queued') ctl.append(button('Start now', () => this.start(def.id), 'holo-btn primary'));
    if (st === 'queued') ctl.append(button('Remove from queue', () => this.dequeue(def.id), 'holo-btn danger'));
    if (st === 'active') ctl.append(button('Cancel (refund)', () => this.dequeue(def.id), 'holo-btn danger'));
    if (ctl.childElementCount) out.push(ctl);
    this.detail.replaceChildren(...out);
  }

  private renderQueue(): void {
    const r = this.game.sim.research;
    const reg = this.game.sim.registry;
    const ids = [...(r.active ? [r.active] : []), ...r.queue];
    this.queueList.replaceChildren();
    if (ids.length === 0) {
      this.queueList.append(h('div', 'holo-line dim', 'nothing queued · ctrl-click a node'));
      return;
    }
    ids.forEach((id, i) => {
      const row = h('div', 'rs-queue-row');
      const active = id === r.active;
      const name = button('', () => {
        this.select(id);
        this.centerOn(id, true);
      }, 'holo-btn small rs-queue-name');
      name.append(h('b', undefined, active ? '▶' : String(i)), h('span', undefined, reg.research.tryGet(id)?.name ?? id));
      if (active) name.append(h('span', 'rs-queue-pct', `${Math.round(this.game.research.progressOf(id).fraction * 100)}%`));
      const rm = button('×', () => this.dequeue(id), 'holo-btn small danger');
      rm.title = active ? 'Cancel (refunds delivered items)' : 'Remove from queue';
      row.append(name, rm);
      this.queueList.append(row);
    });
  }

  // ------------------------------------------------------------------ view (pan / zoom / keys)

  private applyTransform(): void {
    this.world.style.transform = `translate(${this.panX}px, ${this.panY}px) scale(${this.zoom})`;
  }

  /** Pan so a node is in view (centred if `onlyIfHidden` is false). */
  private centerOn(id: string | null, onlyIfHidden: boolean): void {
    const l = id ? this.layout.get(id) : undefined;
    if (!l) return;
    const vw = this.viewport.clientWidth || window.innerWidth;
    const vh = this.viewport.clientHeight || window.innerHeight;
    const sx = vw / 2 + this.panX + l.x * this.zoom;
    const sy = vh / 2 + this.panY + l.y * this.zoom;
    const m = 120;
    if (onlyIfHidden && sx > m && sx < vw - m - 300 && sy > m && sy < vh - m) return;
    this.panX = -l.x * this.zoom - 150 * (vw > 900 ? 1 : 0);
    this.panY = -l.y * this.zoom;
    this.applyTransform();
  }

  private bindPointer(): void {
    const vp = this.viewport;
    vp.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.button !== 1) return;
      this.drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
      this.suppressClick = false;
    });
    window.addEventListener('pointermove', (e) => {
      const d = this.drag;
      if (!d || d.id !== e.pointerId) return;
      const dx = e.clientX - d.x;
      const dy = e.clientY - d.y;
      if (!d.moved && Math.hypot(dx, dy) < 5) return;
      if (!d.moved) {
        d.moved = true;
        vp.setPointerCapture?.(e.pointerId);
        vp.classList.add('dragging');
      }
      d.x = e.clientX;
      d.y = e.clientY;
      this.panX += dx;
      this.panY += dy;
      this.applyTransform();
    }, { signal: this.listeners.signal });
    const end = (e: PointerEvent) => {
      const d = this.drag;
      if (!d || d.id !== e.pointerId) return;
      this.drag = null;
      vp.classList.remove('dragging');
      if (d.moved) {
        // The click that ends a drag must not select (or ctrl-queue) a node.
        this.suppressClick = true;
        setTimeout(() => (this.suppressClick = false), 0);
      }
    };
    window.addEventListener('pointerup', end, { signal: this.listeners.signal });
    window.addEventListener('pointercancel', end, { signal: this.listeners.signal });
    vp.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const z0 = this.zoom;
        const z1 = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z0 * Math.exp(-Math.sign(e.deltaY) * 0.12)));
        if (z1 === z0) return;
        const rect = vp.getBoundingClientRect();
        // Keep the point under the cursor fixed.
        const cx = e.clientX - rect.left - rect.width / 2;
        const cy = e.clientY - rect.top - rect.height / 2;
        this.panX = cx - ((cx - this.panX) * z1) / z0;
        this.panY = cy - ((cy - this.panY) * z1) / z0;
        this.zoom = z1;
        this.applyTransform();
      },
      { passive: false },
    );
  }

  private onKey(e: KeyboardEvent): void {
    if (!this._open) return;
    if (this.codexOpen) return this.codex.onKey(e);
    const t = e.target as HTMLElement | null;
    if (t && t.tagName === 'INPUT') return;
    // Buttons inside the side panel keep normal focus behaviour for Enter.
    const onNode = !t || t === document.body || t.classList?.contains('rs-node');
    const dir = ARROWS[e.key];
    if (dir) {
      e.preventDefault();
      this.move(dir[0], dir[1]);
      return;
    }
    if (!onNode || !this.selected) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) this.enqueue(this.selected);
      else this.research(this.selected);
    } else if (e.code === 'KeyQ') {
      e.preventDefault();
      this.enqueue(this.selected);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      const r = this.game.sim.research;
      if (r.active === this.selected || r.queue.includes(this.selected)) this.dequeue(this.selected);
    }
  }

  /** Move the selection to the best visible node in a direction: connected nodes first. */
  private move(dx: number, dy: number): void {
    const reg = this.game.sim.registry;
    const cur = this.selected ?? this.rootId();
    if (!cur) return;
    const here = this.layout.get(cur)!;
    const def = reg.research.tryGet(cur);
    const visible = this.visibleDefs().map((d) => d.id);
    const connected = new Set<string>([
      ...(def?.prerequisites ?? []),
      ...reg.research
        .all()
        .filter((d) => d.prerequisites.includes(cur))
        .map((d) => d.id),
    ]);
    const pick = (pool: string[]): string | null => {
      let best: string | null = null;
      let bestScore = -Infinity;
      for (const id of pool) {
        if (id === cur) continue;
        const l = this.layout.get(id)!;
        const vx = l.x - here.x;
        const vy = l.y - here.y;
        const len = Math.hypot(vx, vy) || 1;
        const dot = (vx * dx + vy * dy) / len;
        if (dot < 0.35) continue;
        const score = dot * 2 - len / RING_PX;
        if (score > bestScore) {
          bestScore = score;
          best = id;
        }
      }
      return best;
    };
    const next = pick(visible.filter((id) => connected.has(id))) ?? pick(visible);
    if (!next) return;
    this.select(next);
    this.centerOn(next, true);
  }
}
