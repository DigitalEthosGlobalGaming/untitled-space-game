/**
 * Gamepad stub (standard mapping): left stick pans, right stick moves a virtual cursor,
 * RT grabs, LT releases, A places, B cancels, Start opens the pause menu, LB = gentle pull, Y = build menu, X = deconstruct tool,
 * d-pad left/right = power/atmosphere overlay, Back = research tree, RB / d-pad up = rotate the
 * camera 90° right / left, right-stick click = reset the rotation.
 * Untested on hardware; mappings are data.
 */
import type { ActionState, ButtonAction, InputSource } from './actions';

export const DEFAULT_PAD_BUTTONS: Record<number, ButtonAction[]> = {
  7: ['beamGrab'], // RT
  6: ['beamRelease'], // LT
  0: ['place'], // A
  1: ['cancel'], // B
  9: ['menu'], // Start
  4: ['pullGentle'], // LB
  3: ['buildMenu'], // Y
  2: ['deconstruct'], // X
  14: ['overlayPower'], // d-pad left
  15: ['overlayAtmos'], // d-pad right
  8: ['research'], // Back / View
  5: ['rotateRight'], // RB
  12: ['rotateLeft'], // d-pad up
  11: ['rotateReset'], // right stick click
};

export class GamepadSource implements InputSource {
  buttons = DEFAULT_PAD_BUTTONS;
  deadzone = 0.18;
  /** Virtual cursor speed (px/s at full deflection). */
  cursorSpeed = 900;
  private cx = window.innerWidth / 2;
  private cy = window.innerHeight / 2;
  private used = false;

  poll(state: ActionState, dt: number): void {
    const pads = typeof navigator.getGamepads === 'function' ? navigator.getGamepads() : [];
    const pad = pads.find((p) => p && p.connected && p.mapping === 'standard');
    if (!pad) return;
    const dz = (v: number) => (Math.abs(v) < this.deadzone ? 0 : (v - Math.sign(v) * this.deadzone) / (1 - this.deadzone));
    const lx = dz(pad.axes[0] ?? 0);
    const ly = dz(pad.axes[1] ?? 0);
    const rx = dz(pad.axes[2] ?? 0);
    const ry = dz(pad.axes[3] ?? 0);
    if (lx) state.addAxis('panX', lx);
    if (ly) state.addAxis('panY', ly);
    if (rx || ry) {
      this.used = true;
      this.cx = Math.min(window.innerWidth, Math.max(0, this.cx + rx * this.cursorSpeed * dt));
      this.cy = Math.min(window.innerHeight, Math.max(0, this.cy + ry * this.cursorSpeed * dt));
    }
    if (this.used) {
      state.cursor.x = this.cx;
      state.cursor.y = this.cy;
      state.cursor.active = true;
    }
    for (const [idx, actions] of Object.entries(this.buttons)) {
      const held = !!pad.buttons[Number(idx)]?.pressed;
      for (const a of actions) state.setHeld(a, held, this);
    }
  }
}
