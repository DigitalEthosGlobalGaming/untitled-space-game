/**
 * Tap or hold (T115): tells a quick tap on debris (a tug) from a hold (the beam). Device-agnostic:
 * the controller feeds it the beamGrab action from the mouse or a gamepad.
 *
 * A piece in beam range is grabbed the moment it is pressed, so holding feels as it always did; a
 * tap just lets go of it and yanks. Past beam range the grab waits until the press has outlasted a
 * tap, so tapping there isn't refused first.
 */

/** A press shorter than this (s) is a tap. */
export const TAP_SECONDS = 0.2;

export class TapTug {
  private press: { id: number; t: number; grabbed: boolean } | null = null;

  /** Pressed on a piece. Returns whether to grab it right away. */
  down(id: number, grabNow: boolean): boolean {
    this.press = { id, t: 0, grabbed: grabNow };
    return grabNow;
  }

  /** Still held: the piece to grab now that this is no longer a tap, or null. */
  hold(dt: number): number | null {
    const p = this.press;
    if (!p) return null;
    p.t += dt;
    if (p.grabbed || p.t < TAP_SECONDS) return null;
    p.grabbed = true;
    return p.id;
  }

  /** Let go: the piece to tug if this was a tap, or null. */
  up(dt = 0): number | null {
    const p = this.press;
    this.press = null;
    return p && p.t + dt < TAP_SECONDS ? p.id : null;
  }

  cancel(): void {
    this.press = null;
  }
}
