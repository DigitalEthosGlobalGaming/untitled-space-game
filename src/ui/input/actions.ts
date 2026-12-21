/**
 * Input action layer. Game code reads actions, never raw keys/buttons, so bindings and devices
 * (keyboard+mouse, gamepad) can change without touching gameplay.
 */

export type ButtonAction =
  | 'beamGrab'
  | 'beamRelease'
  | 'pullGentle'
  | 'place'
  | 'cancel'
  | 'pause'
  | 'buildMenu'
  | 'deconstruct'
  /** Delete: destroy the selected drone (asks for a second press). */
  | 'destroy'
  | 'overlayPower'
  | 'overlayAtmos'
  | 'overlayRooms'
  | 'overlayCollectors'
  | 'overlayMenu'
  | 'research'
  | 'production'
  | 'log'
  | 'undo'
  | 'rotateLeft'
  | 'rotateRight'
  | 'rotateReset'
  | 'rotateSnap'
  | 'slot1'
  | 'slot2'
  | 'slot3'
  | 'slot4'
  | 'slot5'
  | 'slot6'
  | 'slot7'
  | 'slot8'
  | 'slot9'
  | 'debug'
  | 'wipeSave'
  /** Toggle the audio mute. */
  | 'mute'
  /** Esc / Start: opens the pause menu once there is nothing left to cancel. */
  | 'menu';

/** Controls screen sections, in display order. */
export const ACTION_GROUPS = ['Camera', 'Beam', 'Building', 'Overlays', 'Game', 'Debug'] as const;

export interface ActionInfo {
  label: string;
  group: (typeof ACTION_GROUPS)[number];
  /** Not rebindable (Esc must always back out). */
  fixed?: boolean;
  /** Not listed in the controls screen (mouse-only or internal). */
  hidden?: boolean;
}

/**
 * Every button action, for the controls screen. Adding a ButtonAction needs an entry here (the type
 * enforces it) and, for a default key, one in DEFAULT_KEY_BINDINGS; rebinding and the key hints on
 * buttons (`keyHint` in keyHints.ts) then work without further code.
 */
export const ACTION_INFO: Record<ButtonAction, ActionInfo> = {
  rotateLeft: { label: 'Rotate left', group: 'Camera' },
  rotateRight: { label: 'Rotate right', group: 'Camera' },
  rotateReset: { label: 'Reset rotation', group: 'Camera' },
  rotateSnap: { label: 'Snap rotation', group: 'Camera', hidden: true },
  beamGrab: { label: 'Grab (left click)', group: 'Beam', hidden: true },
  beamRelease: { label: 'Release (right click)', group: 'Beam', hidden: true },
  pullGentle: { label: 'Gentle pull', group: 'Beam' },
  place: { label: 'Place (left click)', group: 'Building', hidden: true },
  buildMenu: { label: 'Construct', group: 'Building' },
  deconstruct: { label: 'Deconstruct', group: 'Building' },
  destroy: { label: 'Destroy drone', group: 'Building' },
  undo: { label: 'Undo', group: 'Building' },
  slot1: { label: 'Slot 1', group: 'Building' },
  slot2: { label: 'Slot 2', group: 'Building' },
  slot3: { label: 'Slot 3', group: 'Building' },
  slot4: { label: 'Slot 4', group: 'Building' },
  slot5: { label: 'Slot 5', group: 'Building' },
  slot6: { label: 'Slot 6', group: 'Building' },
  slot7: { label: 'Slot 7', group: 'Building' },
  slot8: { label: 'Slot 8', group: 'Building' },
  slot9: { label: 'Slot 9', group: 'Building' },
  overlayPower: { label: 'Power overlay', group: 'Overlays' },
  overlayAtmos: { label: 'Atmosphere overlay', group: 'Overlays' },
  overlayRooms: { label: 'Rooms overlay', group: 'Overlays' },
  overlayCollectors: { label: 'Collectors overlay', group: 'Overlays' },
  overlayMenu: { label: 'Overlay list', group: 'Overlays' },
  research: { label: 'Research', group: 'Game' },
  production: { label: 'Production', group: 'Game' },
  log: { label: 'Station log', group: 'Game' },
  pause: { label: 'Pause', group: 'Game' },
  mute: { label: 'Mute', group: 'Game' },
  cancel: { label: 'Back / cancel', group: 'Game', fixed: true },
  menu: { label: 'Pause menu', group: 'Game', fixed: true, hidden: true },
  debug: { label: 'Debug panel', group: 'Debug' },
  wipeSave: { label: 'Wipe autosave', group: 'Debug' },
};

export const SLOT_ACTIONS = ['slot1', 'slot2', 'slot3', 'slot4', 'slot5', 'slot6', 'slot7', 'slot8', 'slot9'] as const;

/** `rotate` is a free camera rotation delta in pixels of drag (positive = drag right). */
export type AxisAction = 'panX' | 'panY' | 'zoom' | 'rotate';

/** A device that feeds the action state. */
export interface InputSource {
  /** Called once per frame before gameplay reads actions. */
  poll(state: ActionState, dt: number): void;
  /** Remove listeners (end of the game session). */
  dispose?(): void;
}

export class ActionState {
  /** Pointer position in client pixels (mouse, or the gamepad's virtual cursor). */
  readonly cursor = { x: 0, y: 0, active: false };
  /** Screen-space drag delta this frame (middle-mouse pan), pixels. */
  readonly dragPx = { x: 0, y: 0 };

  private readonly down = new Set<ButtonAction>();
  private readonly pressedNow = new Set<ButtonAction>();
  private readonly releasedNow = new Set<ButtonAction>();
  private readonly axes = new Map<AxisAction, number>();
  /** Per-source held state, so two devices holding the same action don't fight. */
  private readonly holders = new Map<ButtonAction, Set<object>>();

  press(a: ButtonAction, source: object = this): void {
    let h = this.holders.get(a);
    if (!h) {
      h = new Set();
      this.holders.set(a, h);
    }
    if (h.has(source)) return;
    h.add(source);
    if (!this.down.has(a)) {
      this.down.add(a);
      this.pressedNow.add(a);
    }
  }

  release(a: ButtonAction, source: object = this): void {
    const h = this.holders.get(a);
    if (!h || !h.delete(source)) return;
    if (h.size === 0 && this.down.delete(a)) this.releasedNow.add(a);
  }

  /** Set the source's held state (for polled devices). */
  setHeld(a: ButtonAction, held: boolean, source: object): void {
    if (held) this.press(a, source);
    else this.release(a, source);
  }

  isDown(a: ButtonAction): boolean {
    return this.down.has(a);
  }
  pressed(a: ButtonAction): boolean {
    return this.pressedNow.has(a);
  }
  released(a: ButtonAction): boolean {
    return this.releasedNow.has(a);
  }

  /** Accumulate an axis value for this frame (sources add; cleared at end of frame). */
  addAxis(a: AxisAction, v: number): void {
    this.axes.set(a, (this.axes.get(a) ?? 0) + v);
  }
  axis(a: AxisAction): number {
    return this.axes.get(a) ?? 0;
  }

  /** Clear per-frame edges and axes. Call after gameplay has read input. */
  endFrame(): void {
    this.pressedNow.clear();
    this.releasedNow.clear();
    this.axes.clear();
    this.dragPx.x = 0;
    this.dragPx.y = 0;
  }

  /** Drop all held state (e.g. window lost focus). */
  releaseAll(): void {
    for (const a of this.down) {
      this.holders.get(a)?.clear();
      this.down.delete(a);
      this.releasedNow.add(a);
    }
  }
}

/**
 * On-screen UI buttons (toolbar) as an input device: a click "taps" an action, which reads to
 * gameplay exactly like the hotkey (pressed this frame, released the next), so there is one code
 * path per action for keyboard, mouse, gamepad and later focus navigation.
 */
export class UiActionSource implements InputSource {
  private readonly queued: ButtonAction[] = [];
  private readonly held: ButtonAction[] = [];

  tap(action: ButtonAction): void {
    this.queued.push(action);
  }

  poll(state: ActionState): void {
    for (const a of this.held) state.release(a, this);
    this.held.length = 0;
    for (const a of this.queued) {
      state.press(a, this);
      this.held.push(a);
    }
    this.queued.length = 0;
  }
}

export class InputManager {
  readonly state = new ActionState();
  private readonly sources: InputSource[] = [];

  add(source: InputSource): void {
    this.sources.push(source);
  }

  poll(dt: number): ActionState {
    for (const s of this.sources) s.poll(this.state, dt);
    return this.state;
  }

  endFrame(): void {
    this.state.endFrame();
  }

  dispose(): void {
    for (const s of this.sources) s.dispose?.();
    this.sources.length = 0;
  }
}
