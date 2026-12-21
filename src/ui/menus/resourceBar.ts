/**
 * Resource totals bar (top centre): network-wide count of each item across every logistics output
 * and storage crate (`logistics.networkTotals()`: the Core's output, crates, loose piles, other
 * outputs). Base items always show; anything else once the network holds some. A count pulses when
 * it changes; hovering an entry shows where the items sit ("core 20 · crates 12") and how many are
 * gained and spent per minute.
 *
 * On its left, set apart by a divider: the drone counter as count/cap (cap = `DroneSystem.capacity()`). Hovering it shows a breakdown (working /
 * idle / charging / low battery) and rings every drone on the map (`dronesHovered`).
 */
import type { Game } from '../../game/game';
import type { NetworkSource, NetworkTotal } from '../../sim/logistics/logistics';
import { h, icon, svgIcon } from './dom';
import { BASE_ITEMS, droneBreakdown, itemName } from './inspect';
import { itemRateText } from '../stats/statModel';
import { yieldText } from './machineModel';

const SOURCE_LABEL: Record<NetworkSource, string> = { core: 'core', storage: 'crates', piles: 'loose', outputs: 'outputs' };
const SOURCES: NetworkSource[] = ['core', 'storage', 'piles', 'outputs'];

interface Entry {
  el: HTMLElement;
  count: HTMLElement;
  tip: HTMLElement;
  value: number;
  /** Tooltip text last written (DOM writes only on change). */
  tipText: string;
  /** Running count pulse (cancelled when a new change restarts it). */
  pulse: Animation | null;
}

/** Count pulse keyframes (Web Animations API: restarting needs no forced layout). */
const PULSE_UP: Keyframe[] = [
  { color: '#fff', textShadow: '0 0 12px #9fffd0', transform: 'scale(1.3)' },
  { transform: 'none' },
];
const PULSE_DOWN: Keyframe[] = [{ color: '#ffb3a0', textShadow: '0 0 10px rgba(255, 110, 80, 0.9)' }, {}];
const PULSE_TIMING: KeyframeAnimationOptions = { duration: 600, easing: 'ease-out' };

export class ResourceBar {
  readonly root: HTMLElement;
  private readonly game: Game;
  private readonly entries = new Map<string, Entry>();
  private readonly items: HTMLElement;
  private readonly droneEl: HTMLElement;
  private readonly droneCount: HTMLElement;
  private readonly droneTip: HTMLElement;
  private droneKey = '';
  private t = 0;
  private order = '';
  /** Pointer is over the drone counter (the controller highlights every drone). */
  dronesHovered = false;

  constructor(parent: HTMLElement, game: Game) {
    this.game = game;
    this.root = h('div', 'holo-panel resource-bar');
    this.root.setAttribute('aria-label', 'Network resources');
    this.root.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.droneEl = h('div', 'res-entry res-drones');
    this.droneEl.setAttribute('aria-label', 'Drones');
    this.droneEl.tabIndex = 0;
    this.droneCount = h('b', 'res-count', '0');
    this.droneTip = h('div', 'res-tip drone-tip');
    this.droneEl.append(svgIcon('drone', 'res-drone-icon'), this.droneCount, this.droneTip);
    const on = () => (this.dronesHovered = true);
    const off = () => (this.dronesHovered = false);
    this.droneEl.addEventListener('pointerenter', on);
    this.droneEl.addEventListener('pointerleave', off);
    this.droneEl.addEventListener('focus', on);
    this.droneEl.addEventListener('blur', off);
    this.items = h('div', 'res-items');
    this.root.append(this.droneEl, h('span', 'res-sep'), this.items);
    parent.append(this.root);
    this.update(1);
  }

  private updateDrones(): void {
    const d = droneBreakdown(this.game);
    const cap = this.game.drones.capacity();
    const queued = this.game.drones.pendingOrders;
    const key = `${d.total}|${cap}|${queued}|${d.working}|${d.idle}|${d.charging}|${d.lowBattery}`;
    if (key === this.droneKey) return;
    this.droneKey = key;
    this.droneCount.textContent = `${d.total}/${cap}`;
    this.droneEl.classList.toggle('zero', d.total === 0);
    this.droneEl.classList.toggle('warn', d.lowBattery > 0);
    const row = (label: string, n: number, cls = '') => {
      const r = h('div', `drone-tip-row${cls}`);
      r.append(h('span', undefined, label), h('b', undefined, String(n)));
      return r;
    };
    this.droneTip.replaceChildren(
      h('div', 'drone-tip-title', `${d.total} of ${cap} drones`),
      row('working', d.working),
      row('idle', d.idle),
      row('charging', d.charging),
      row('low battery', d.lowBattery, d.lowBattery > 0 ? ' bad' : ''),
      ...(queued > 0 ? [row('queued at Core', queued)] : []),
    );
  }

  update(dt: number): void {
    this.t -= dt;
    if (this.t > 0) return;
    this.t = 0.25;
    this.updateDrones();
    const g = this.game;
    const totals = new Map<string, NetworkTotal>(g.logistics.networkTotals().map((t) => [t.item, t]));
    const ids = BASE_ITEMS.filter((i) => g.sim.registry.items.has(i));
    for (const t of totals.values()) if (!ids.includes(t.item) && t.total > 0) ids.push(t.item);
    const order = ids.join();
    if (order !== this.order) {
      this.order = order;
      this.items.replaceChildren();
      for (const id of ids) this.items.append(this.entry(id).el);
    }
    for (const id of ids) {
      const e = this.entry(id);
      const t = totals.get(id);
      const n = t?.total ?? 0;
      if (n !== e.value) {
        const up = n > e.value;
        e.value = n;
        e.count.textContent = String(n);
        e.el.classList.toggle('zero', n === 0);
        e.pulse?.cancel();
        e.pulse = typeof e.count.animate === 'function' ? e.count.animate(up ? PULSE_UP : PULSE_DOWN, PULSE_TIMING) : null;
      }
      const parts = t ? SOURCES.filter((s) => t.by[s] > 0).map((s) => `${SOURCE_LABEL[s]} ${t.by[s]}`) : [];
      const rate = itemRateText(g.stats.flows, id);
      const smelt = g.production.smeltInfo(id);
      const smelts = smelt?.smeltable && smelt.yields.length ? `\nsmelts into ${yieldText(g, smelt.yields)}` : '';
      const tip = `${itemName(g, id)}: ${parts.length ? parts.join(' · ') : 'none'}${rate ? `\n${rate}` : ''}${smelts}`;
      if (tip !== e.tipText) {
        e.tipText = tip;
        e.tip.textContent = tip;
      }
    }
  }

  private entry(item: string): Entry {
    let e = this.entries.get(item);
    if (e) return e;
    const el = h('div', 'res-entry zero');
    const count = h('b', 'res-count', '0');
    const tip = h('div', 'res-tip');
    el.append(icon(item, 'res-icon', false), count, tip);
    e = { el, count, tip, value: 0, tipText: '', pulse: null };
    this.entries.set(item, e);
    return e;
  }
}
