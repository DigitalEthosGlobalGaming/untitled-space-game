/**
 * Keyboard + mouse bindings -> actions. Bindings are data so they can be remapped later.
 */
import type { ActionState, AxisAction, ButtonAction, InputSource } from './actions';

export const DEFAULT_KEY_BINDINGS: Record<string, ButtonAction> = {
  ShiftLeft: 'pullGentle',
  ShiftRight: 'pullGentle',
  KeyC: 'buildMenu',
  KeyB: 'buildMenu',
  KeyX: 'deconstruct',
  KeyV: 'overlayPower',
  KeyO: 'overlayAtmos',
  KeyM: 'overlayRooms',
  KeyT: 'overlayCollectors',
  KeyR: 'research',
  KeyQ: 'rotateLeft',
  KeyE: 'rotateRight',
  Home: 'rotateReset',
  KeyF: 'rotateReset',
  Digit1: 'slot1',
  Digit2: 'slot2',
  Digit3: 'slot3',
  Digit4: 'slot4',
  Digit5: 'slot5',
  Digit6: 'slot6',
  Digit7: 'slot7',
  Digit8: 'slot8',
  Digit9: 'slot9',
  Escape: 'cancel',
  Space: 'pause',
  KeyP: 'pause',
  Backquote: 'debug',
  F9: 'wipeSave',
};

/** Ctrl (or Cmd) + key chords -> actions (tapped: press and release in one frame). */
export const DEFAULT_CTRL_BINDINGS: Record<string, ButtonAction> = {
  KeyZ: 'undo',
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

function onButton(t: EventTarget | null): boolean {
  return t instanceof HTMLElement && (t.tagName === 'BUTTON' || t.getAttribute('role') === 'button');
}

export class KeyboardMouseSource implements InputSource {
  keyBindings = DEFAULT_KEY_BINDINGS;
  ctrlBindings = DEFAULT_CTRL_BINDINGS;
  panKeys = DEFAULT_PAN_KEYS;
  mouseBindings = DEFAULT_MOUSE_BINDINGS;
  /** Edge-scroll margin in px (0 = off). */
  edgeMargin = 14;
  /** Cursor over a HUD element (or its margin): suppresses edge-scroll there (see HudDeadZones). */
  edgeDeadZone: ((x: number, y: number) => boolean) | null = null;

  private readonly heldKeys = new Set<string>();
  private wheel = 0;
  private dragging = false;
  private lastX = 0;
  private lastY = 0;
  private dx = 0;
  private dy = 0;
  /** Middle-drag rotation accumulated this frame (px) and whether this drag rotated at all. */
  private rot = 0;
  private rotated = false;
  private cursorX = 0;
  private cursorY = 0;
  private cursorIn = false;
  private readonly events: { action: ButtonAction; down: boolean }[] = [];

  constructor(target: HTMLElement) {
    window.addEventListener('keydown', (e) => {
      if (e.code === 'F9' || e.code === 'Space' || e.code === 'Backquote') e.preventDefault();
      // A game hotkey must never also activate a focused button (Space clicks on keyup, Enter on
      // keydown): cancel the browser default whenever focus sits on one.
      if (onButton(e.target) && (e.code === 'Space' || this.keyBindings[e.code])) e.preventDefault();
      if (e.repeat) return;
      const chord = e.ctrlKey || e.metaKey ? this.ctrlBindings[e.code] : undefined;
      if (chord) {
        e.preventDefault();
        this.events.push({ action: chord, down: true }, { action: chord, down: false });
        return;
      }
      this.heldKeys.add(e.code);
      const a = this.keyBindings[e.code];
      if (a) this.events.push({ action: a, down: true });
    });
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space' && onButton(e.target)) e.preventDefault();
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
    // Buttons never keep focus after a mouse click (our holo buttons, lil-gui's, anything else),
    // so a later Space / Enter can't press them again.
    window.addEventListener(
      'click',
      (e) => {
        if (e.detail === 0) return; // keyboard activation: keep focus for keyboard navigation
        const b = e.target instanceof Element ? e.target.closest('button') : null;
        if (b) queueMicrotask(() => b.blur());
      },
      true,
    );
    target.addEventListener('contextmenu', (e) => e.preventDefault());
    // Middle click must never start the browser's autoscroll.
    target.addEventListener('mousedown', (e) => {
      if (e.button === 1) e.preventDefault();
    });
    target.addEventListener('pointerdown', (e) => {
      target.setPointerCapture?.(e.pointerId);
      if (e.button === 1) {
        this.dragging = true;
        this.rotated = false;
        this.lastX = e.clientX;
        this.lastY = e.clientY;
        e.preventDefault();
      }
      for (const a of this.mouseBindings[e.button] ?? []) this.events.push({ action: a, down: true });
    });
    window.addEventListener('pointerup', (e) => {
      if (e.button === 1 && this.dragging) {
        this.dragging = false;
        // Free rotation snaps to the nearest 45° when the drag ends.
        if (this.rotated) this.events.push({ action: 'rotateSnap', down: true }, { action: 'rotateSnap', down: false });
      }
      for (const a of this.mouseBindings[e.button] ?? []) this.events.push({ action: a, down: false });
    });
    window.addEventListener('pointermove', (e) => {
      this.cursorX = e.clientX;
      this.cursorY = e.clientY;
      this.cursorIn = true;
      if (this.dragging) {
        // Middle drag pans (grab the world); Shift + middle drag rotates the camera.
        if (e.shiftKey) {
          this.rot += e.clientX - this.lastX;
          if (this.rot !== 0) this.rotated = true;
        } else {
          this.dx += e.clientX - this.lastX;
          this.dy += e.clientY - this.lastY;
        }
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
      const ex = this.cursorX <= m ? -1 : this.cursorX >= window.innerWidth - m ? 1 : 0;
      const ey = this.cursorY <= m ? -1 : this.cursorY >= window.innerHeight - m ? 1 : 0;
      // The HUD test only runs while the cursor is in the edge band.
      if ((ex || ey) && !this.edgeDeadZone?.(this.cursorX, this.cursorY)) {
        if (ex) state.addAxis('panX', ex);
        if (ey) state.addAxis('panY', ey);
      }
    }
    if (this.wheel !== 0) state.addAxis('zoom', this.wheel);
    if (this.rot !== 0) state.addAxis('rotate', this.rot);
    this.rot = 0;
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
