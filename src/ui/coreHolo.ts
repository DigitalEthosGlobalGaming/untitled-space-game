/**
 * Diegetic holo beside the Core: the PAUSED tag, and catch feedback. Each loot icon that lands
 * in the Core pops a short "+N icon" chip that floats up and fades (amber "max" when that item
 * is at its cap). Stock levels themselves live in the Core's click panel, not here.
 */
import type * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import type { Game } from '../game/game';
import type { ItemFlyers } from '../render/effects/itemFlyers';
import { capOf, getBox } from '../sim/inventory/inventory';
import { h, icon } from './menus/dom';

const MAX_CHIPS = 6;

export class CoreHolo {
  readonly object: CSS2DObject;
  private readonly game: Game;
  private readonly paused: HTMLElement;
  private readonly chips: HTMLElement;

  /** `anchor`: a label root following the Core (RenderContext.labelAnchor(station.core)). */
  constructor(game: Game, flyers: ItemFlyers, anchor: THREE.Object3D) {
    this.game = game;
    const wrap = h('div', 'holo-anchor');
    this.paused = h('div', 'holo-paused', 'PAUSED');
    this.chips = h('div', 'catch-chips');
    wrap.append(this.paused, this.chips);
    this.object = new CSS2DObject(wrap);
    this.object.position.set(1.6, 2.2, -0.4);
    this.object.center.set(0, 1);
    anchor.add(this.object);
    const prev = flyers.onArrive;
    flyers.onArrive = (item, qty) => {
      prev?.(item, qty);
      this.chip(item, qty);
    };
  }

  update(paused: boolean): void {
    this.paused.classList.toggle('on', paused);
  }

  private chip(item: string, qty: number): void {
    // Merge into a fresh chip for the same item so a stack reads as one "+N".
    const last = this.chips.lastElementChild as HTMLElement | null;
    const out = getBox(this.game.sim.world, this.game.coreEid, 'output');
    const full = !!out && this.game.itemCount(item) >= capOf(out, item);
    if (last && last.dataset.item === item && Number(last.dataset.born) > performance.now() - 250) {
      const n = Number(last.dataset.qty) + qty;
      last.dataset.qty = String(n);
      last.querySelector('b')!.textContent = `+${n}`;
      last.classList.toggle('full', full);
      restart(last);
      return;
    }
    const el = h('div', `catch-chip${full ? ' full' : ''}`);
    el.dataset.item = item;
    el.dataset.qty = String(qty);
    el.dataset.born = String(performance.now());
    el.append(h('b', undefined, `+${qty}`), icon(item, ''));
    el.addEventListener('animationend', () => el.remove());
    this.chips.append(el);
    while (this.chips.childElementCount > MAX_CHIPS) this.chips.firstElementChild!.remove();
  }
}

function restart(el: HTMLElement): void {
  el.style.animation = 'none';
  void el.offsetWidth; // restart the animation
  el.style.animation = '';
}
