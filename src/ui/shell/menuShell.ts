/**
 * The full-screen menu layer (main menu, pause menu and the screens they lead to): a stack of
 * screens, keyboard and gamepad navigation, and a wall between the menu and the game.
 *
 * Navigation is real DOM focus: arrows / d-pad / left stick move it, Enter / A press, Esc / B /
 * Start go back, left and right move a focused slider. While the layer is open it swallows every
 * key press before the game's own listeners see it (key releases pass, so nothing sticks).
 */
import { button, h } from '../menus/dom';
import { DirRepeat, padDir, pickNext, type Dir } from './menuNav';

export interface Screen {
  title: string;
  el: HTMLElement;
  /** Shown again after a screen on top of it closed. */
  resumed?(): void;
  /** Back out of something inside the screen first; true if there was something. */
  back?(): boolean;
  /** Takes every key press while it returns true (capturing a key binding). */
  key?(e: KeyboardEvent): boolean;
  dispose?(): void;
}

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled)';
const PAD = { a: 0, b: 1, start: 9 } as const;

const isRange = (el: Element | null): el is HTMLInputElement => el instanceof HTMLInputElement && el.type === 'range';
const isText = (el: Element | null): el is HTMLInputElement => el instanceof HTMLInputElement && (el.type === 'text' || el.type === 'password');

export class MenuShell {
  readonly root: HTMLElement;
  /** Back on the first screen (null: nothing to go back to). */
  onExit: (() => void) | null = null;
  private readonly panel: HTMLElement;
  private readonly head: HTMLElement;
  private readonly body: HTMLElement;
  private readonly noticeEl: HTMLElement;
  private readonly stack: { screen: Screen; focus: HTMLElement | null }[] = [];
  private listeners: AbortController | null = null;
  private raf = 0;
  private lastT = 0;
  private readonly repeat = new DirRepeat();
  private held = new Set<number>();
  private busyWith: string | null = null;
  private readonly busyEl: HTMLElement;

  /** `cls`: 'main' (over the planet) or 'pause' (over the game). */
  constructor(parent: HTMLElement, cls: 'main' | 'pause') {
    this.root = h('div', `shell shell-${cls}`);
    this.root.style.display = 'none';
    this.panel = h('div', 'shell-panel');
    this.panel.setAttribute('role', 'dialog');
    this.panel.setAttribute('aria-modal', 'true');
    this.head = h('div', 'shell-head');
    this.noticeEl = h('div', 'shell-notice');
    this.noticeEl.setAttribute('role', 'status');
    this.body = h('div', 'shell-body');
    this.busyEl = h('div', 'shell-busy');
    this.panel.append(this.head, this.noticeEl, this.body, this.busyEl);
    this.root.append(this.panel);
    this.root.addEventListener('contextmenu', (e) => e.preventDefault());
    parent.append(this.root);
  }

  get isOpen(): boolean {
    return this.listeners !== null;
  }

  open(screen: Screen): void {
    if (this.isOpen) this.close();
    this.listeners = new AbortController();
    const { signal } = this.listeners;
    window.addEventListener('keydown', (e) => this.onKey(e), { capture: true, signal });
    this.root.addEventListener('pointermove', () => this.root.classList.remove('nav'), { signal });
    this.root.style.display = '';
    this.root.classList.add('nav');
    this.notice(null);
    // Buttons already down (the Start that opened us) count only once let go.
    this.held = new Set(this.pad()?.buttons.flatMap((b, i) => (b.pressed ? [i] : [])));
    this.lastT = performance.now();
    const frame = (t: number): void => {
      this.raf = requestAnimationFrame(frame);
      const dt = Math.min(0.1, Math.max(0, (t - this.lastT) / 1000));
      this.lastT = t;
      this.pollPad(dt);
    };
    this.raf = requestAnimationFrame(frame);
    this.push(screen);
  }

  close(): void {
    if (!this.isOpen) return;
    this.listeners?.abort();
    this.listeners = null;
    cancelAnimationFrame(this.raf);
    for (const s of this.stack) s.screen.dispose?.();
    this.stack.length = 0;
    this.body.replaceChildren();
    this.root.style.display = 'none';
    this.busy(null);
  }

  dispose(): void {
    this.close();
    this.root.remove();
  }

  push(screen: Screen): void {
    const top = this.stack.at(-1);
    if (top) top.focus = this.focused();
    this.stack.push({ screen, focus: null });
    this.show();
  }

  /** Inner state first, then the previous screen, then out. */
  back(): void {
    if (this.busyWith !== null) return;
    if (this.stack.at(-1)?.screen.back?.()) return;
    if (this.stack.length <= 1) {
      this.onExit?.();
      return;
    }
    this.stack.pop()!.screen.dispose?.();
    this.notice(null);
    this.show();
    this.stack.at(-1)?.screen.resumed?.();
  }

  /** A short message above the screen (null hides it). */
  notice(text: string | null, bad = false): void {
    this.noticeEl.textContent = text ?? '';
    this.noticeEl.classList.toggle('bad', bad);
  }

  /** Show that something is under way and ignore input meanwhile (null: done). */
  busy(text: string | null): void {
    this.busyWith = text;
    this.busyEl.textContent = text ?? '';
    this.panel.classList.toggle('busy', text !== null);
    this.head.inert = this.body.inert = text !== null;
    if (text === null && this.isOpen) this.focusFirst();
  }

  /**
   * If nothing in the menu has focus (it opened, or a screen rebuilt itself): focus the last
   * control marked `data-autofocus`, else the first one.
   */
  focusFirst(): void {
    if (this.focused()) return;
    const auto = [...this.body.querySelectorAll<HTMLElement>('[data-autofocus]:not(:disabled)')].at(-1);
    (auto ?? this.controls().find((el) => this.body.contains(el)))?.focus();
  }

  private show(): void {
    const { screen, focus } = this.stack.at(-1)!;
    this.head.replaceChildren(h('span', 'shell-title', screen.title));
    if (this.stack.length > 1) this.head.prepend(button('‹ Back', () => this.back(), 'holo-btn shell-back'));
    this.panel.setAttribute('aria-label', screen.title);
    this.body.replaceChildren(screen.el);
    if (focus?.isConnected) focus.focus();
    else this.focusFirst();
  }

  private focused(): HTMLElement | null {
    const el = document.activeElement;
    return el instanceof HTMLElement && this.panel.contains(el) ? el : null;
  }

  private controls(): HTMLElement[] {
    return [...this.panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
  }

  private move(dir: Dir): void {
    this.root.classList.add('nav');
    const cur = this.focused();
    if ((dir === 'left' || dir === 'right') && isRange(cur)) {
      if (dir === 'left') cur.stepDown();
      else cur.stepUp();
      cur.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    if (!cur) {
      this.focusFirst();
      return;
    }
    const els = this.controls();
    const i = pickNext(
      els.map((el) => el.getBoundingClientRect()),
      els.indexOf(cur),
      dir,
    );
    if (i < 0) return;
    els[i]!.focus();
    els[i]!.scrollIntoView({ block: 'nearest' });
  }

  private onKey(e: KeyboardEvent): void {
    // The browser's own shortcuts still work; the game's listeners never hear of it.
    e.stopImmediatePropagation();
    if (this.busyWith !== null) {
      e.preventDefault();
      return;
    }
    if (this.stack.at(-1)?.screen.key?.(e)) {
      e.preventDefault();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      if (!e.repeat) this.back();
      return;
    }
    const cur = this.focused();
    // Listeners inside the menu don't hear key presses either: tell the field.
    if (e.key === 'Enter' && isText(cur)) cur.dispatchEvent(new Event('accept'));
    if (e.key === 'Tab') this.root.classList.add('nav');
    const dirs: Record<string, Dir> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };
    const dir = dirs[e.key];
    if (!dir || e.ctrlKey || e.altKey || e.metaKey) return;
    if ((dir === 'left' || dir === 'right') && isText(cur)) return;
    e.preventDefault();
    this.move(dir);
  }

  private pad(): Gamepad | null {
    const pads = typeof navigator.getGamepads === 'function' ? navigator.getGamepads() : [];
    return pads.find((p) => p?.connected && p.mapping === 'standard') ?? null;
  }

  private pollPad(dt: number): void {
    const pad = this.pad();
    if (!pad) return;
    const pressed = (i: number): boolean => {
      const down = !!pad.buttons[i]?.pressed;
      const fresh = down && !this.held.has(i);
      if (down) this.held.add(i);
      else this.held.delete(i);
      return fresh;
    };
    const a = pressed(PAD.a);
    const back = [pressed(PAD.b), pressed(PAD.start)].includes(true);
    const dir = this.repeat.update(padDir(pad.buttons, pad.axes), dt);
    if (this.busyWith !== null) return;
    if (dir) this.move(dir);
    if (a) {
      this.root.classList.add('nav');
      const el = this.focused();
      if (el instanceof HTMLButtonElement) el.click();
      else if (!el) this.focusFirst();
    } else if (back) this.back();
  }
}
