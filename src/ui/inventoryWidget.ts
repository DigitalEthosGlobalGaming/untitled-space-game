/**
 * Diegetic inventory: a small holographic readout floating beside the Core. Counts exclude
 * loot still flying in, so numbers tick up (with a pop) as icons land in the Core.
 */
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import type { Game } from '../game/game';
import type { ItemFlyers } from '../render/effects/itemFlyers';
import { itemIconUrl } from '../render/itemIcons';
import type { StationView } from '../render/views/stationView';

/** Display order; unknown items are appended alphabetically. */
const ORDER = ['scrap_plate', 'gear', 'wire', 'circuit', 'data_core', 'silicon', 'iron', 'copper', 'gold'];

const SHORT: Record<string, string> = { scrap_plate: 'scrap', data_core: 'data' };

interface Row {
  el: HTMLElement;
  count: HTMLElement;
  shown: number;
}

export class InventoryWidget {
  readonly object: CSS2DObject;
  private readonly root: HTMLElement;
  private readonly rows = new Map<string, Row>();
  private readonly game: Game;
  private readonly flyers: ItemFlyers;
  private readonly paused: HTMLElement;

  constructor(game: Game, flyers: ItemFlyers, station: StationView) {
    this.game = game;
    this.flyers = flyers;
    const wrap = document.createElement('div');
    wrap.className = 'holo-anchor';
    this.root = document.createElement('div');
    this.root.className = 'holo-inventory';
    this.paused = document.createElement('div');
    this.paused.className = 'holo-paused';
    this.paused.textContent = 'PAUSED';
    wrap.append(this.paused, this.root);
    this.object = new CSS2DObject(wrap);
    this.object.position.set(3.4, 1.0, -1.6);
    this.object.center.set(0, 1);
    station.core.add(this.object);
  }

  update(paused: boolean): void {
    this.paused.classList.toggle('on', paused);
    const items = this.game.sim.world && this.game.coreEid >= 0 ? this.itemIds() : [];
    for (const item of items) {
      const total = this.game.itemCount(item);
      const shown = Math.max(0, total - (this.flyers.inFlight.get(item) ?? 0));
      let row = this.rows.get(item);
      if (!row) {
        if (shown <= 0) continue;
        row = this.makeRow(item);
      }
      if (row.shown !== shown) {
        const up = shown > row.shown;
        row.shown = shown;
        row.count.textContent = String(shown);
        row.el.classList.toggle('empty', shown === 0);
        if (up) this.pop(row.el, 'pop');
        else this.pop(row.el, 'spend');
      }
    }
  }

  private itemIds(): string[] {
    const known = this.game.sim.research.discoveredItems;
    const all = [...known];
    return all.sort((a, b) => {
      const ia = ORDER.indexOf(a);
      const ib = ORDER.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
    });
  }

  private makeRow(item: string): Row {
    const el = document.createElement('div');
    el.className = 'holo-row';
    const icon = document.createElement('img');
    icon.src = itemIconUrl(item);
    icon.alt = '';
    const name = document.createElement('span');
    name.className = 'holo-name';
    name.textContent = SHORT[item] ?? this.game.sim.registry.items.tryGet(item)?.name.toLowerCase() ?? item;
    const count = document.createElement('span');
    count.className = 'holo-count';
    el.append(icon, name, count);
    // Keep display order stable.
    const order = this.itemIds();
    const next = order.slice(order.indexOf(item) + 1).find((i) => this.rows.has(i));
    this.root.insertBefore(el, next ? this.rows.get(next)!.el : null);
    const row: Row = { el, count, shown: -1 };
    this.rows.set(item, row);
    return row;
  }

  private pop(el: HTMLElement, cls: string): void {
    el.classList.remove('pop', 'spend');
    void el.offsetWidth; // restart the animation
    el.classList.add(cls);
  }
}
