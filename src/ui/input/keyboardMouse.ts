/**
 * Keyboard + mouse bindings -> actions. Keys come from defaultKeys.ts plus the player's changes
 * (`setBindings`, see bindings.ts). Esc always means cancel, and the pause menu once nothing is
 * left to cancel.
 */
import type { ActionState, ButtonAction, InputSource } from './actions';
import { keyTables, type KeyOverrides } from './bindings';

export { DEFAULT_CTRL_BINDINGS, DEFAULT_KEY_BINDINGS, DEFAULT_PAN_KEYS } from './defaultKeys';

/** Mouse buttons: 0 left, 1 middle, 2 right. */
export const DEFAULT_MOUSE_BINDINGS: Record<number, ButtonAction[]> = {
  0: ['beamGrab', 'place'],
  2: ['beamRelease', 'cancel'],
};

function onButton(t: EventTarget | null): boolean {
  return t instanceof HTMLElement && (t.tagName === 'BUTTON' || t.getAttribute('role') === 'button');
}

/** Typing in a text field is never a hotkey. */
function isTextField(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  return t.isContentEditable || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || (t instanceof HTMLInputElement && t.type !== 'range' && t.type !== 'checkbox');
}

export class KeyboardMouseSource implements InputSource {
  private tables = keyTables({});
  mouseBindings = DEFAULT_MOUSE_BINDINGS;
  /** Edge-scroll margin in px (0 = off). */
  edgeMargin = 14;
  /** Cursor over a HUD element (or its margin): suppresses edge-scroll there (see HudDeadZones). */
  edgeDeadZone: ((x: number, y: number) => boolean) | null = null;

  /** Held key codes, each with the action it pressed (so a rebind never leaves one stuck). */
  private readonly heldKeys = new Map<string, ButtonAction | undefined>();
  private readonly listeners = new AbortController();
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
    const signal = this.listeners.signal;
    window.addEventListener('keydown', (e) => {
      if (isTextField(e.target)) return;
      const { keys, ctrl } = this.tables;
      const a = keys[e.code];
      if (a !== undefined && (e.code === 'Space' || e.code === 'Backquote' || /^F\d/.test(e.code))) e.preventDefault();
      // A game hotkey must never also activate a focused button (Space clicks on keyup, Enter on
      // keydown): cancel the browser default whenever focus sits on one.
      if (onButton(e.target) && (e.code === 'Space' || a)) e.preventDefault();
      if (e.repeat) return;
      const chord = e.ctrlKey || e.metaKey ? ctrl[e.code] : undefined;
      if (chord) {
        e.preventDefault();
        this.events.push({ action: chord, down: true }, { action: chord, down: false });
        return;
      }
      if (this.heldKeys.has(e.code)) return;
      this.heldKeys.set(e.code, a);
      if (a) this.events.push({ action: a, down: true });
      if (e.code === 'Escape') this.events.push({ action: 'menu', down: true }, { action: 'menu', down: false });
    }, { signal });
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space' && this.heldKeys.has('Space') && onButton(e.target)) e.preventDefault();
      const a = this.heldKeys.get(e.code);
      this.heldKeys.delete(e.code);
      if (a) this.events.push({ action: a, down: false });
    }, { signal });
    window.addEventListener('blur', () => {
      this.releaseKeys();
      this.cursorIn = false;
    }, { signal });
    // Buttons never keep focus after a mouse click (our holo buttons, lil-gui's, anything else),
    // so a later Space / Enter can't press them again.
    window.addEventListener(
      'click',
      (e) => {
        if (e.detail === 0) return; // keyboard activation: keep focus for keyboard navigation
        const b = e.target instanceof Element ? e.target.closest('button') : null;
        if (b) queueMicrotask(() => b.blur());
      },
      { capture: true, signal },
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
    }, { signal });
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
    }, { signal });
    document.addEventListener('pointerleave', () => (this.cursorIn = false), { signal });
    target.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.wheel += Math.sign(e.deltaY) * Math.min(3, Math.abs(e.deltaY) / 100 || 1);
      },
      { passive: false },
    );
  }

  /** Use the player's key bindings (applies at once). */
  setBindings(overrides: KeyOverrides): void {
    this.releaseKeys();
    this.tables = keyTables(overrides);
  }

  private releaseKeys(): void {
    for (const a of this.heldKeys.values()) if (a) this.events.push({ action: a, down: false });
    this.heldKeys.clear();
  }

  dispose(): void {
    this.listeners.abort();
  }

  poll(state: ActionState): void {
    for (const ev of this.events) {
      if (ev.down) state.press(ev.action, this);
      else state.release(ev.action, this);
    }
    this.events.length = 0;
    for (const code of this.heldKeys.keys()) {
      const p = this.tables.pan[code];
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
