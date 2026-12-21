/**
 * Default keyboard bindings as data (KeyboardEvent.code). Players change them in the settings
 * (bindings.ts); an action given a key here is rebindable without further code.
 */
import type { AxisAction, ButtonAction } from './actions';

export const DEFAULT_KEY_BINDINGS: Record<string, ButtonAction> = {
  ShiftLeft: 'pullGentle',
  ShiftRight: 'pullGentle',
  KeyC: 'buildMenu',
  KeyB: 'buildMenu',
  KeyX: 'deconstruct',
  Delete: 'destroy',
  KeyV: 'overlayPower',
  KeyO: 'overlayAtmos',
  KeyM: 'overlayRooms',
  KeyT: 'overlayCollectors',
  KeyR: 'research',
  KeyG: 'production',
  KeyL: 'log',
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
  KeyN: 'mute',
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
