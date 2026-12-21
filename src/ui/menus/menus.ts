/**
 * Holo menus over the 3D view:
 * - HoverPanel: a tiny tag by the cursor: name + one status icon, nothing more (the world
 *   outline shows what is pointed at).
 * - SelectionMenu: opened by clicking. A hierarchical panel: title, then sections (Status,
 *   Stores/Output, Input, Storage, Controls) with indented rows; items show as icon + count / cap
 *   in the style of the old holo inventory. Core = build drone (cost, greyed if unaffordable);
 *   crate = priority 0-10 and item filter; blueprint = pause / resume, cancel, and crate settings
 *   for storage blueprints (applied when built); buildings = deconstruct. Every
 *   button sends a command.
 */
import type { Game } from '../../game/game';
import type { CommandPayloads, CommandType } from '../../net/commands';
import { Building } from '../../sim/ecs/components';
import { store } from '../../sim/ecs/world';
import { getBox, MAX_STORAGE_PRIORITY, MIN_STORAGE_PRIORITY, STORAGE_FILTER_NONE } from '../../sim/inventory/inventory';
import { arrowNav, button, costChip, h, icon, svgIcon } from './dom';
import { itemName, pickDetails, pickStatus, pickTitle, pickValid, type DetailSection, type Pick } from './inspect';

/** Items a crate filter can pick (the base salvage tier). */
const FILTER_ITEMS = ['scrap_plate', 'wire', 'gear', 'circuit', 'data_core'];

type Send = <K extends CommandType>(type: K, data: CommandPayloads[K]) => void;

const TITLE_CASE = (t: string) => t.charAt(0) + t.slice(1).toLowerCase();

export class HoverPanel {
  private readonly root: HTMLElement;
  private readonly game: Game;
  private key = '';
  private t = 0;

  constructor(parent: HTMLElement, game: Game) {
    this.game = game;
    this.root = h('div', 'holo-panel hover-tag');
    this.root.style.display = 'none';
    parent.append(this.root);
  }

  update(p: Pick | null, x: number, y: number, dt: number): void {
    if (!p || !pickValid(this.game, p)) {
      this.root.style.display = 'none';
      this.key = '';
      return;
    }
    this.root.style.display = '';
    this.root.style.transform = `translate(${Math.round(x + 16)}px, ${Math.round(y + 12)}px)`;
    this.t -= dt;
    if (this.t > 0 && this.key.startsWith(`${p.kind}:${p.eid}|`)) return;
    this.t = 0.2;
    const title = pickTitle(this.game, p);
    const st = pickStatus(this.game, p);
    const iconKey = typeof st.icon === 'string' ? st.icon : `item:${st.icon.item}`;
    const key = `${p.kind}:${p.eid}|${title}|${iconKey}|${st.tone}`;
    if (key === this.key) return;
    this.key = key;
    const ic = typeof st.icon === 'string' ? svgIcon(st.icon, `status-icon tone-${st.tone}`) : icon(st.icon.item, 'holo-icon');
    this.root.replaceChildren(h('span', 'hover-name', TITLE_CASE(title)), ic);
  }
}

/** Render detail sections: heading + indented rows; item rows look like the old holo inventory. */
function renderSections(game: Game, sections: DetailSection[]): HTMLElement[] {
  return sections.map((sec) => {
    const el = h('div', 'menu-section');
    el.append(h('div', 'menu-heading', sec.title));
    const body = h('div', 'menu-rows');
    if (sec.rows.length === 0) body.append(h('div', 'holo-line dim', 'empty'));
    for (const r of sec.rows) {
      if (r.kind === 'text') {
        const row = h('div', `menu-kv${r.tone ? ` tone-${r.tone}` : ''}`);
        row.append(h('span', 'menu-k', r.label), h('span', 'menu-v', r.value));
        body.append(row);
      } else {
        const row = h('div', 'holo-row item-row');
        const full = r.cap !== undefined && r.count >= r.cap && r.cap > 0;
        row.classList.toggle('empty', r.count === 0);
        row.classList.toggle('full', full);
        row.append(icon(r.item, ''), h('span', 'holo-name', itemName(game, r.item)), h('span', 'holo-count', r.cap !== undefined ? `${r.count} / ${r.cap}` : String(r.count)));
        body.append(row);
      }
    }
    el.append(body);
    return el;
  });
}

export class SelectionMenu {
  private readonly root: HTMLElement;
  private readonly info: HTMLElement;
  private readonly controls: HTMLElement;
  private readonly controlsHead: HTMLElement;
  private readonly game: Game;
  private readonly send: Send;
  private pick: Pick | null = null;
  private infoKey = '';
  private t = 0;
  /** Per-frame control refreshers for the current menu. */
  private refreshers: (() => void)[] = [];

  constructor(parent: HTMLElement, game: Game, send: Send) {
    this.game = game;
    this.send = send;
    this.root = h('div', 'holo-panel select-menu');
    this.root.style.display = 'none';
    this.info = h('div', 'menu-info');
    this.controls = h('div', 'menu-controls');
    this.controlsHead = h('div', 'menu-heading', 'Controls');
    const close = button('×', () => this.close(), 'holo-btn menu-close');
    close.title = 'Close (Esc)';
    const ctl = h('div', 'menu-section');
    ctl.append(this.controlsHead, this.controls);
    this.root.append(close, this.info, ctl);
    arrowNav(this.root);
    // Clicks inside the menu never reach the game canvas.
    this.root.addEventListener('pointerdown', (e) => e.stopPropagation());
    parent.append(this.root);
  }

  get isOpen(): boolean {
    return this.pick !== null;
  }

  get selected(): Pick | null {
    return this.pick;
  }

  open(p: Pick): void {
    this.pick = p;
    this.infoKey = '';
    this.t = 0;
    this.root.style.display = '';
    this.buildControls(p);
    this.update(0);
  }

  close(): void {
    this.pick = null;
    this.root.style.display = 'none';
    this.refreshers = [];
  }

  update(dt: number): void {
    const p = this.pick;
    if (!p) return;
    if (!pickValid(this.game, p)) {
      this.close();
      return;
    }
    this.t -= dt;
    if (this.t > 0) return;
    this.t = 0.15;
    const title = pickTitle(this.game, p);
    const sections = pickDetails(this.game, p);
    const key = `${title}|${JSON.stringify(sections)}`;
    if (key !== this.infoKey) {
      this.infoKey = key;
      this.info.replaceChildren(h('div', 'holo-title', title), ...renderSections(this.game, sections));
    }
    for (const r of this.refreshers) r();
  }

  private buildControls(p: Pick): void {
    this.controls.replaceChildren();
    this.controlsHead.style.display = p.kind === 'drone' || p.kind === 'pile' ? 'none' : '';
    this.refreshers = [];
    const g = this.game;
    if (p.kind === 'core') this.coreControls();
    else if (p.kind === 'site') this.siteControls(p.eid);
    else if (p.kind === 'building') {
      if (getBox(g.sim.world, p.eid, 'storage')) {
        const eid = p.eid;
        this.crateControls(
          () => getBox(g.sim.world, eid, 'storage'),
          (s) => this.send('storage.configure', { entity: eid, ...s }),
        );
      }
      const fp = g.station.grid.getBuilding(p.eid);
      if (fp) {
        const decon = button('', () => {
          const marked = g.construction.isBuildingMarked(p.eid);
          this.send(marked ? 'build.cancelArea' : 'build.deconstruct', { x0: fp.x, y0: fp.y, x1: fp.x + fp.w - 1, y1: fp.y + fp.h - 1 });
        }, 'holo-btn danger');
        this.controls.append(decon);
        this.refreshers.push(() => {
          decon.textContent = g.construction.isBuildingMarked(p.eid) ? 'Unmark deconstruction' : 'Deconstruct (50% refund)';
        });
      }
    }
  }

  private coreControls(): void {
    const g = this.game;
    const d = g.drones;
    const row = h('div', 'menu-row');
    const build = button('', () => this.send('core.buildDrone', {}), 'holo-btn primary');
    const label = h('span', undefined, 'Build drone');
    const costs = h('span', 'menu-costs');
    const chips = d.robot.buildCost.map((c) => costChip(c.item, c.qty));
    costs.append(...chips);
    build.append(label, costs);
    const cancel = button('Cancel queued', () => this.send('core.cancelDrone', {}), 'holo-btn');
    row.append(build, cancel);
    this.controls.append(row);
    this.refreshers.push(() => {
      const atMax = d.droneCount + d.pendingOrders >= d.capacity();
      const afford = d.canAffordDrone();
      build.disabled = !afford || atMax;
      build.title = atMax ? `Drone limit reached (${d.capacity()}): build a Drone Hub to raise it` : afford ? '' : 'Not enough materials in the network';
      d.robot.buildCost.forEach((c, i) => chips[i]?.classList.toggle('short', d.stock(c.item) < c.qty * (d.pendingOrders + 1)));
      cancel.style.display = d.pendingOrders > 0 ? '' : 'none';
      label.textContent = d.pendingOrders > 0 ? `Build drone (${d.pendingOrders} queued)` : 'Build drone';
    });
  }

  /**
   * Blueprint: pause / resume, crate settings for storage blueprints (applied when it is built),
   * cancel.
   */
  private siteControls(site: number): void {
    const g = this.game;
    const c = g.construction;
    const row = h('div', 'menu-row');
    const pause = button('', () => this.send('build.setSitePaused', { site, paused: !c.isPaused(site) }), 'holo-btn');
    const fp = c.siteFootprint(site);
    const cancel = button('Cancel blueprint (refund)', () => this.send('build.cancel', { x: fp.x, y: fp.y }), 'holo-btn danger');
    row.append(pause, cancel);
    this.refreshers.push(() => {
      const paused = c.isPaused(site);
      pause.textContent = paused ? 'Resume' : 'Pause';
      pause.title = paused ? 'Drones will deliver and build again' : 'Drones stop delivering to and building this blueprint';
      pause.classList.toggle('selected', paused);
    });
    if (c.siteDef(site).behaviours.includes('storage')) {
      this.controls.append(h('div', 'menu-label', 'crate settings (applied when built)'));
      this.crateControls(
        // Unset keys show what the finished crate will get: filter None, the default priority.
        () => {
          const st = c.siteSettings(site);
          return {
            filter: st.filter !== undefined ? st.filter : STORAGE_FILTER_NONE,
            priority: st.priority ?? g.config.defaultStoragePriority,
          };
        },
        (s) => this.send('build.configureSite', { site, settings: s }),
      );
    }
    this.controls.append(row);
  }

  /** Priority 0-10 + item filter (None / any / item), for a built crate or a storage blueprint. */
  private crateControls(get: () => { priority?: number; filter?: string | null } | undefined, set: (s: { priority?: number; filter?: string | null }) => void): void {
    const g = this.game;
    const box = get;
    const setPriority = (p: number) => set({ priority: Math.max(MIN_STORAGE_PRIORITY, Math.min(MAX_STORAGE_PRIORITY, Math.round(p))) });
    // Priority.
    const prow = h('div', 'menu-row');
    const minus = button('−', () => setPriority((box()?.priority ?? g.config.defaultStoragePriority) - 1), 'holo-btn small');
    const range = h('input', 'holo-range');
    range.type = 'range';
    range.min = String(MIN_STORAGE_PRIORITY);
    range.max = String(MAX_STORAGE_PRIORITY);
    range.step = '1';
    range.addEventListener('change', () => setPriority(Number(range.value)));
    const val = h('b', 'menu-value');
    const plus = button('+', () => setPriority((box()?.priority ?? g.config.defaultStoragePriority) + 1), 'holo-btn small');
    prow.append(h('span', 'menu-label', 'priority'), minus, range, plus, val);
    // Filter.
    const frow = h('div', 'menu-row wrap');
    frow.append(h('span', 'menu-label', 'filter'));
    const filterBtns: { item: string | null; el: HTMLButtonElement }[] = [];
    const any = button('any', () => set({ filter: null }), 'holo-btn small');
    filterBtns.push({ item: null, el: any });
    const none = button('none', () => set({ filter: STORAGE_FILTER_NONE }), 'holo-btn small');
    filterBtns.push({ item: STORAGE_FILTER_NONE, el: none });
    frow.append(none, any);
    for (const item of FILTER_ITEMS) {
      if (!g.sim.registry.items.has(item)) continue;
      const b = button('', () => set({ filter: item }), 'holo-btn small icon');
      b.title = itemName(g, item);
      b.append(icon(item));
      filterBtns.push({ item, el: b });
      frow.append(b);
    }
    this.controls.append(prow, frow);
    this.refreshers.push(() => {
      const bx = box();
      if (!bx) return;
      const pr = bx.priority ?? g.config.defaultStoragePriority;
      if (document.activeElement !== range) range.value = String(pr);
      val.textContent = String(pr);
      for (const f of filterBtns) f.el.classList.toggle('selected', (bx.filter ?? null) === f.item);
    });
  }

}

/** The def name of a building entity (for messages). */
export function buildingName(game: Game, eid: number): string {
  return game.sim.registry.buildings.at(store(game.sim.world, Building).def[eid]!).name;
}
