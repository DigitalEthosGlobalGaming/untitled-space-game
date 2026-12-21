/**
 * The co-op layer over a running game: the other players' cursors, who is here, short messages
 * and the state of the connection. It has its own roots, so it stays up while the game's views
 * are rebuilt. Names come from other people: they only ever go through textContent.
 */
import * as THREE from 'three';
import type { OtherPlayer } from '../../net/session';
import type { PlayerInfo } from '../../net/protocol';
import { h } from '../menus/dom';
import { CursorSmoother, groundToScreen, PlayerColors } from './presenceModel';

const MESSAGE_MS = 5000;
const MAX_MESSAGES = 3;
const ARROW = 'M1 1 L1 15 L5 11.5 L8 18 L11 16.6 L8 10.5 L13 10 Z';

export class CoopHud {
  readonly colors = new PlayerColors();
  private readonly under = h('div', 'coop-under');
  private readonly over = h('div', 'coop-over');
  private readonly cursors = h('div', 'coop-cursors');
  private readonly list = h('div', 'coop-list');
  private readonly messages = h('div', 'coop-messages');
  private readonly trouble = h('div', 'coop-trouble');
  private readonly smoother = new CursorSmoother();
  private readonly marks = new Map<string, { el: HTMLElement; label: HTMLElement }>();
  private readonly matrix = new THREE.Matrix4();

  constructor(parent: HTMLElement) {
    this.messages.setAttribute('role', 'status');
    this.trouble.setAttribute('role', 'status');
    this.list.setAttribute('aria-label', 'Players');
    this.under.append(this.cursors, this.list);
    this.over.append(this.messages, this.trouble);
    parent.append(this.under, this.over);
  }

  /** The list shows only once there is somebody else. */
  setPlayers(players: readonly PlayerInfo[], me: string): void {
    this.colors.sync(players.map((p) => p.id));
    const rows = players.map((p) => {
      const row = h('div', 'coop-player');
      const dot = h('i', 'coop-dot');
      dot.style.background = this.colors.of(p.id);
      row.append(dot, h('span', 'coop-name', p.name));
      if (p.id === me) row.append(h('span', 'coop-you', 'you'));
      return row;
    });
    this.list.replaceChildren(...(players.length > 1 ? rows : []));
  }

  message(text: string): void {
    const el = h('div', 'coop-message', text);
    this.messages.append(el);
    while (this.messages.childElementCount > MAX_MESSAGES) this.messages.firstElementChild!.remove();
    setTimeout(() => el.remove(), MESSAGE_MS);
  }

  /** What is wrong with the connection right now (null: nothing). */
  setTrouble(text: string | null): void {
    if ((this.trouble.textContent || null) !== text) this.trouble.textContent = text ?? '';
  }

  drawCursors(others: readonly OtherPlayer[], camera: THREE.Camera, dt: number): void {
    const { innerWidth: w, innerHeight: hgt } = window;
    this.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const marks = this.smoother.update(others, dt);
    for (const [id, m] of this.marks) {
      if (marks.some((c) => c.id === id)) continue;
      m.el.remove();
      this.marks.delete(id);
    }
    for (const c of marks) {
      let m = this.marks.get(c.id);
      if (!m) this.marks.set(c.id, (m = this.makeMark()));
      if (m.label.textContent !== c.name) m.label.textContent = c.name;
      m.el.style.color = this.colors.of(c.id);
      const p = groundToScreen(this.matrix.elements, c.x, c.z, w, hgt);
      m.el.style.display = p ? '' : 'none';
      if (p) m.el.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px)`;
    }
  }

  dispose(): void {
    this.under.remove();
    this.over.remove();
  }

  private makeMark(): { el: HTMLElement; label: HTMLElement } {
    const el = h('div', 'coop-cursor');
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 14 20');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', ARROW);
    svg.append(path);
    const label = h('span', 'coop-label');
    el.append(svg, label);
    this.cursors.append(el);
    return { el, label };
  }
}
