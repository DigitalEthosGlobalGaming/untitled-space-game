/**
 * Holo menus over the 3D view:
 * - HoverPanel: a tiny tag by the cursor: name + one status icon, nothing more (the world
 *   outline shows what is pointed at).
 * - SelectionMenu: opened by clicking. A hierarchical panel: title, then sections (Status,
 *   Stores/Output, Input, Storage, Controls) with indented rows; items show as icon + count / cap
 *   in the style of the old holo inventory. Core = build drone (cost, greyed if unaffordable);
 *   crate = priority 0-10 and item filter; blueprint = pause / resume, cancel, and crate settings
 *   for storage blueprints (applied when built). Every button sends a command.
 * - Actions (bottom right, icon buttons with tooltips): buildings = recycle (deconstruct / unmark);
 *   drones = bin (destroy, no refund), which asks for a second press (or Delete) to confirm.
 * - Item rows in a building's boxes show a clear (X) on hover: discards that stack.
 */
import type { Game } from '../../game/game';
import type { CommandPayloads, CommandType } from '../../net/commands';
import { Building } from '../../sim/ecs/components';
import { store } from '../../sim/ecs/world';
import { POWER_PRIORITY_LABELS, POWER_PRIORITY_MAX, POWER_PRIORITY_MIN } from '../../sim/power/powerGrid';
import { getBox, MAX_STORAGE_PRIORITY, MIN_STORAGE_PRIORITY, STORAGE_FILTER_NONE, type BoxKind } from '../../sim/inventory/inventory';
import { arrowNav, button, costChip, h, icon, svgIcon } from './dom';
import { itemTooltip } from './machineModel';
import { machineBlock } from './machinePanel';
import { isPowerConsumer, itemName, pickDetails, pickStatus, pickTitle, pickValid, type DetailSection, type Pick } from './inspect';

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

/** Seconds a Destroy press stays armed waiting for the confirming press. */
const CONFIRM_TIME = 3;

/**
 * Render detail sections: heading + indented rows; item rows look like the old holo inventory.
 * Rows naming a `box` get a clear (X) button, shown on hover, calling `discard`.
 */
function renderSections(game: Game, sections: DetailSection[], discard?: (box: BoxKind, item: string) => void): HTMLElement[] {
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
        row.title = itemTooltip(game, r.item);
        const full = r.cap !== undefined && r.count >= r.cap && r.cap > 0;
        row.classList.toggle('empty', r.count === 0);
        row.classList.toggle('full', full);
        row.append(icon(r.item, ''), h('span', 'holo-name', itemName(game, r.item)), h('span', 'holo-count', r.cap !== undefined ? `${r.count} / ${r.cap}` : String(r.count)));
        if (r.box && discard) {
          const box = r.box;
          const x = button('', () => discard(box, r.item), 'holo-btn row-clear');
          x.title = `Discard all ${itemName(game, r.item)} (no refund)`;
          x.append(svgIcon('clear', 'toolbar-icon'));
          row.append(x);
        }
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
  /** Machine block (smelter / fabricator / generator: status, progress, setting). */
  private readonly machine: HTMLElement;
  private readonly controls: HTMLElement;
  private readonly controlsHead: HTMLElement;
  /** Bottom-right icon actions (recycle / destroy). */
  private readonly actions: HTMLElement;
  private readonly game: Game;
  private readonly send: Send;
  private pick: Pick | null = null;
  private infoKey = '';
  private t = 0;
  /** Per-frame control refreshers for the current menu. */
  private refreshers: (() => void)[] = [];
  /** Seconds left on an armed Destroy (0 = not armed). */
  private armed = 0;
  /** The current menu's destroy action (drones), for the Delete key. */
  private destroyAction: (() => void) | null = null;

  constructor(parent: HTMLElement, game: Game, send: Send) {
    this.game = game;
    this.send = send;
    this.root = h('div', 'holo-panel select-menu');
    this.root.style.display = 'none';
    this.info = h('div', 'menu-info');
    this.machine = h('div', 'menu-machine');
    this.controls = h('div', 'menu-controls');
    this.controlsHead = h('div', 'menu-heading', 'Controls');
    const close = button('×', () => this.close(), 'holo-btn menu-close');
    close.title = 'Close (Esc)';
    const ctl = h('div', 'menu-section');
    ctl.append(this.controlsHead, this.controls);
    this.actions = h('div', 'menu-actions');
    this.root.append(close, this.info, this.machine, ctl, this.actions);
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
    this.destroyAction = null;
    this.armed = 0;
  }

  /**
   * Delete key: on a drone or platform, the first press arms Destroy and the second (within a few seconds)
   * destroys it. Buildings: nothing (deconstruct is the recycle button / the X tool). Returns
   * whether the key was used.
   */
  pressDelete(): boolean {
    if (!this.destroyAction) return false;
    this.destroyAction();
    return true;
  }

  update(dt: number): void {
    const p = this.pick;
    if (!p) return;
    if (!pickValid(this.game, p)) {
      this.close();
      return;
    }
    if (this.armed > 0) {
      this.armed = Math.max(0, this.armed - dt);
      if (this.armed === 0) for (const r of this.refreshers) r();
    }
    this.t -= dt;
    if (this.t > 0) return;
    this.t = 0.15;
    const title = pickTitle(this.game, p);
    const sections = pickDetails(this.game, p);
    const key = `${title}|${JSON.stringify(sections)}`;
    if (key !== this.infoKey) {
      this.infoKey = key;
      const eid = p.eid;
      const discard = p.kind === 'building' || p.kind === 'core' ? (box: BoxKind, item: string) => this.send('inventory.discard', { building: eid, box, item }) : undefined;
      this.info.replaceChildren(h('div', 'holo-title', title), ...renderSections(this.game, sections, discard));
    }
    for (const r of this.refreshers) r();
  }

  private buildControls(p: Pick): void {
    this.controls.replaceChildren();
    this.machine.replaceChildren();
    this.actions.replaceChildren();
    this.refreshers = [];
    this.destroyAction = null;
    this.armed = 0;
    const g = this.game;
    if (p.kind === 'core') this.coreControls();
    else if (p.kind === 'site') this.siteControls(p.eid);
    else if (p.kind === 'building') {
      const mb = machineBlock(g, p.eid, this.send);
      if (mb) {
        this.machine.append(mb.el);
        this.refreshers.push(mb.refresh);
      }
      if (isPowerConsumer(g.sim.registry.buildings.at(store(g.sim.world, Building).def[p.eid]!))) this.powerControls(p.eid);
      if (getBox(g.sim.world, p.eid, 'storage')) {
        const eid = p.eid;
        this.crateControls(
          () => getBox(g.sim.world, eid, 'storage'),
          (s) => this.send('storage.configure', { entity: eid, ...s }),
        );
      }
      this.recycleAction(p.eid);
    } else if (p.kind === 'drone') this.destroyDroneAction(p.eid);
    else if (p.kind === 'platform') this.platformActions(p.eid);
    // No heading over an empty controls block (drones, piles, plain buildings).
    this.controlsHead.style.display = this.controls.childElementCount > 0 ? '' : 'none';
  }

  /** Building: recycle icon = mark for deconstruction (50% refund), or unmark. */
  private recycleAction(eid: number): void {
    const g = this.game;
    const fp = g.station.grid.getBuilding(eid);
    if (!fp) return;
    const b = button('', () => {
      const marked = g.construction.isBuildingMarked(eid);
      this.send(marked ? 'build.cancelArea' : 'build.deconstruct', { x0: fp.x, y0: fp.y, x1: fp.x + fp.w - 1, y1: fp.y + fp.h - 1 });
    }, 'holo-btn action-btn recycle');
    b.append(svgIcon('recycle', 'toolbar-icon'));
    this.actions.append(b);
    this.refreshers.push(() => {
      const marked = g.construction.isBuildingMarked(eid);
      b.classList.toggle('selected', marked);
      b.title = marked ? 'Unmark deconstruction' : 'Deconstruct (50% refund)';
      b.setAttribute('aria-label', b.title);
    });
  }

  /** Drone: bin icon = destroy (no refund). First press (or Delete) arms it, the second confirms. */
  private destroyDroneAction(eid: number): void {
    this.destroyButton('Destroy drone (no refund) · Del', () => this.send('drone.destroy', { drone: eid }));
  }

  /**
   * Platform (T111): recycle icon = mark for deconstruction (50% refund) or unmark; bin icon =
   * destroy now (no refund, press twice). Both disabled on the starting station's platforms.
   */
  private platformActions(tile: number): void {
    const g = this.game;
    const c = g.construction;
    const x = g.station.grid.xOf(tile);
    const y = g.station.grid.yOf(tile);
    const recycle = button('', () => {
      this.send(c.isTileMarked(tile) ? 'build.cancelArea' : 'build.deconstruct', { x0: x, y0: y, x1: x, y1: y });
    }, 'holo-btn action-btn recycle');
    recycle.append(svgIcon('recycle', 'toolbar-icon'));
    this.actions.append(recycle);
    const bin = this.destroyButton('Destroy platform (no refund) · Del', () => this.send('build.destroyTile', { x, y }));
    this.refreshers.push(() => {
      const marked = c.isTileMarked(tile);
      const why = c.platformRemovable(tile);
      recycle.disabled = !marked && !!why;
      recycle.classList.toggle('selected', marked);
      recycle.title = marked ? 'Unmark deconstruction' : why ? `Can't deconstruct: ${why}` : 'Deconstruct (50% refund)';
      recycle.setAttribute('aria-label', recycle.title);
      bin.disabled = !!why;
      if (why) bin.title = `Can't destroy: ${why}`;
    });
  }

  /** Bin icon: the first press (or Delete) arms it, the second within CONFIRM_TIME confirms. */
  private destroyButton(label: string, act: () => void): HTMLButtonElement {
    const confirm = h('span', 'action-confirm', 'destroy? press again');
    const b = button('', () => press(), 'holo-btn action-btn danger');
    b.append(svgIcon('bin', 'toolbar-icon'));
    const press = () => {
      if (b.disabled) return;
      if (this.armed > 0) {
        this.armed = 0;
        act();
      } else this.armed = CONFIRM_TIME;
      refresh();
    };
    const refresh = () => {
      const armed = this.armed > 0;
      b.classList.toggle('armed', armed);
      confirm.style.display = armed ? '' : 'none';
      b.title = armed ? 'Press again (or Delete) to destroy: no refund' : label;
      b.setAttribute('aria-label', b.title);
    };
    this.destroyAction = press;
    this.actions.append(confirm, b);
    this.refreshers.push(refresh);
    refresh();
    return b;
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

  /**
   * Power priority (T99): low / normal / high / critical, in the storage-priority style. In a
   * brownout the grid sheds low priority first ('power.setPriority').
   */
  private powerControls(eid: number): void {
    const g = this.game;
    const set = (p: number) => this.send('power.setPriority', { building: eid, priority: Math.max(POWER_PRIORITY_MIN, Math.min(POWER_PRIORITY_MAX, Math.round(p))) });
    const row = h('div', 'menu-row');
    const minus = button('−', () => set(g.power.priority(eid) - 1), 'holo-btn small');
    const range = h('input', 'holo-range power-range');
    range.type = 'range';
    range.min = String(POWER_PRIORITY_MIN);
    range.max = String(POWER_PRIORITY_MAX);
    range.step = '1';
    range.addEventListener('change', () => set(Number(range.value)));
    const val = h('b', 'menu-value power-value');
    const plus = button('+', () => set(g.power.priority(eid) + 1), 'holo-btn small');
    row.append(h('span', 'menu-label', 'power'), minus, range, plus, val);
    row.title = 'Power priority: in a brownout, low priority is shut off first';
    this.controls.append(row);
    this.refreshers.push(() => {
      const p = g.power.priority(eid);
      if (document.activeElement !== range) range.value = String(p);
      val.textContent = POWER_PRIORITY_LABELS[p] ?? '';
      val.dataset.level = String(p);
      minus.disabled = p <= POWER_PRIORITY_MIN;
      plus.disabled = p >= POWER_PRIORITY_MAX;
    });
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
    // Base salvage, then anything else the station has found (smelted metals, fabricated parts).
    const found = g.sim.registry.items
      .all()
      .map((d) => d.id)
      .filter((i) => !FILTER_ITEMS.includes(i) && g.sim.research.isItemDiscovered(i));
    for (const item of [...FILTER_ITEMS, ...found]) {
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
