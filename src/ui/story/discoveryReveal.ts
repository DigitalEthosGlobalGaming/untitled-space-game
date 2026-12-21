/**
 * Discovery moment (T126): the first time the station gets an item, it turns above the Core for a
 * few seconds with its name and one line on what it's for. It is a row of the parent holo's
 * column, so it stacks with the voice line, the directive and the quota instead of covering them,
 * and docks with them when the Core is off screen.
 */
import type { Game } from '../../game/game';
import { h, icon } from '../menus/dom';
import { DiscoveryQueue } from './discoveryQueue';

export class DiscoveryReveal {
  readonly el: HTMLElement;
  private readonly game: Game;
  private readonly queue: DiscoveryQueue;
  private shown: string | null = null;
  private readonly off: () => void;

  constructor(game: Game) {
    this.game = game;
    this.queue = new DiscoveryQueue(game.sim.research.discoveredItems);
    this.el = h('div', 'discovery');
    this.el.style.display = 'none';
    this.off = game.sim.events.on('item.discovered', (e) => this.queue.push(e.item));
  }

  /** `held`: something covers the view (the research screen), so reveals wait. */
  update(dt: number, held: boolean): void {
    if (held) return;
    const item = this.queue.update(dt);
    if (item === this.shown) return;
    this.shown = item;
    this.el.style.display = item ? '' : 'none';
    if (!item) return;
    const def = this.game.sim.registry.items.get(item);
    const text = h('div', 'disc-text');
    text.append(h('b', 'disc-name', def.name), h('span', 'disc-line', def.description ?? ''));
    const spin = h('div', 'disc-spin');
    spin.append(icon(item, 'disc-icon', false));
    this.el.replaceChildren(spin, text);
  }

  dispose(): void {
    this.off();
  }
}
