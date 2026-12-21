/**
 * Keyboard + mouse bindings -> actions. Bindings are data so they can be remapped later.
 */
import type { ActionState, AxisAction, ButtonAction, InputSource } from './actions';

export const DEFAULT_KEY_BINDINGS: Record<string, ButtonAction> = {
  ShiftLeft: 'pullGentle',
  ShiftRight: 'pullGentle',
  KeyB: 'buildArray',
  Escape: 'cancel',
  Space: 'pause',
  KeyP: 'pause',
  Backquote: 'debug',
  F9: 'wipeSave',
};

/** Keys that drive pan axes: [axis, direction]. */
export const DEFAULT_PAN_KEYS: Record<string, [AxisAction, number]> = {
  KeyW: ['panY', -1],
  ArrowUp: ['panY', -1],
  KeyS: ['panY', 1],
  ArrowDown: ['panY', 1],
  KeyA: ['panX', -1],
  ArrowLeft: ['panX', -1],
  KeyD: ['panX', 1],
  ArrowRight: ['panX', 1],
};

/** Mouse buttons: 0 left, 1 middle, 2 right. */
export const DEFAULT_MOUSE_BINDINGS: Record<number, ButtonAction[]> = {
  0: ['beamGrab', 'place'],
  2: ['beamRelease', 'cancel'],
};

export class KeyboardMouseSource implements InputSource {
  keyBindings = DEFAULT_KEY_BINDINGS;
  panKeys = DEFAULT_PAN_KEYS;
  mouseBindings = DEFAULT_MOUSE_BINDINGS;
  /** Edge-scroll margin in px (0 = off). */
  edgeMargin = 14;

  private readonly heldKeys = new Set<string>();
  private wheel = 0;
  private dragging = false;
  private lastX = 0;
  private lastY = 0;
  private dx = 0;
  private dy = 0;
  private cursorX = 0;
  private cursorY = 0;
  private cursorIn = false;
  private readonly events: { action: ButtonAction; down: boolean }[] = [];

  constructor(target: HTMLElement) {
    window.addEventListener('keydown', (e) => {
      if (e.code === 'F9' || e.code === 'Space' || e.code === 'Backquote') e.preventDefault();
      if (e.repeat) return;
      this.heldKeys.add(e.code);
      const a = this.keyBindings[e.code];
      if (a) this.events.push({ action: a, down: true });
    });
    window.addEventListener('keyup', (e) => {
      this.heldKeys.delete(e.code);
      const a = this.keyBindings[e.code];
      if (a) this.events.push({ action: a, down: false });
    });
    window.addEventListener('blur', () => {
      for (const code of this.heldKeys) {
        const a = this.keyBindings[code];
        if (a) this.events.push({ action: a, down: false });
      }
      this.heldKeys.clear();
      this.cursorIn = false;
    });
    target.addEventListener('contextmenu', (e) => e.preventDefault());
    target.addEventListener('pointerdown', (e) => {
      target.setPointerCapture?.(e.pointerId);
      if (e.button === 1) {
        this.dragging = true;
        this.lastX = e.clientX;
        this.lastY = e.clientY;
        e.preventDefault();
      }
      for (const a of this.mouseBindings[e.button] ?? []) this.events.push({ action: a, down: true });
    });
    window.addEventListener('pointerup', (e) => {
      if (e.button === 1) this.dragging = false;
      for (const a of this.mouseBindings[e.button] ?? []) this.events.push({ action: a, down: false });
    });
    window.addEventListener('pointermove', (e) => {
      this.cursorX = e.clientX;
      this.cursorY = e.clientY;
      this.cursorIn = true;
      if (this.dragging) {
        this.dx += e.clientX - this.lastX;
        this.dy += e.clientY - this.lastY;
        this.lastX = e.clientX;
        this.lastY = e.clientY;
      }
    });
    document.addEventListener('pointerleave', () => (this.cursorIn = false));
    target.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.wheel += Math.sign(e.deltaY) * Math.min(3, Math.abs(e.deltaY) / 100 || 1);
      },
      { passive: false },
    );
  }

  poll(state: ActionState): void {
    for (const ev of this.events) {
      if (ev.down) state.press(ev.action, this);
      else state.release(ev.action, this);
    }
    this.events.length = 0;
    for (const code of this.heldKeys) {
      const p = this.panKeys[code];
      if (p) state.addAxis(p[0], p[1]);
    }
    if (this.cursorIn && this.edgeMargin > 0 && !this.dragging) {
      const m = this.edgeMargin;
      if (this.cursorX <= m) state.addAxis('panX', -1);
      if (this.cursorX >= window.innerWidth - m) state.addAxis('panX', 1);
      if (this.cursorY <= m) state.addAxis('panY', -1);
      if (this.cursorY >= window.innerHeight - m) state.addAxis('panY', 1);
    }
    if (this.wheel !== 0) state.addAxis('zoom', this.wheel);
    this.wheel = 0;
    state.dragPx.x += this.dx;
    state.dragPx.y += this.dy;
    this.dx = this.dy = 0;
    if (this.cursorIn) {
      state.cursor.x = this.cursorX;
      state.cursor.y = this.cursorY;
      state.cursor.active = true;
    }
  }
}
