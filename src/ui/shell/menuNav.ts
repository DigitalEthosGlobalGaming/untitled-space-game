/**
 * Menu navigation, pure: which control the arrows / d-pad / stick move to, and turning a held
 * direction into steps with repeat.
 */
export type Dir = 'up' | 'down' | 'left' | 'right';

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * The control to move to from `from` (index, or -1 for none: the first one). Up and down go to the
 * nearest row in that direction, picking the control most in line, and wrap at the ends. Left and
 * right stay in the row.
 */
export function pickNext(boxes: readonly Box[], from: number, dir: Dir): number {
  if (boxes.length === 0) return -1;
  const cur = boxes[from];
  if (!cur) return 0;
  const midY = (b: Box): number => (b.top + b.bottom) / 2;
  const sameRow = (b: Box, as: Box): boolean => midY(b) > as.top && midY(b) < as.bottom;
  /** Index of the lowest score (Infinity = not a candidate), or -1. */
  const lowest = (score: (b: Box) => number): number => {
    let best = -1;
    let low = Infinity;
    boxes.forEach((b, i) => {
      const s = i === from ? Infinity : score(b);
      if (s < low) {
        low = s;
        best = i;
      }
    });
    return best;
  };
  const sign = dir === 'up' || dir === 'left' ? -1 : 1;
  if (dir === 'left' || dir === 'right') {
    const i = lowest((b) => {
      const d = (b.left - cur.left) * sign;
      return sameRow(b, cur) && d > 0 ? d : Infinity;
    });
    return i < 0 ? from : i;
  }
  const ahead = (b: Box): number => (midY(b) - midY(cur)) * sign;
  let row = lowest((b) => (!sameRow(b, cur) && ahead(b) > 0 ? ahead(b) : Infinity));
  // Off the end: wrap to the furthest row the other way.
  if (row < 0) row = lowest((b) => (sameRow(b, cur) ? Infinity : ahead(b)));
  if (row < 0) return from;
  const gapX = (b: Box): number => Math.max(0, b.left - cur.right, cur.left - b.right) + Math.abs(b.left - cur.left) * 0.01;
  return lowest((b) => (sameRow(b, boxes[row]!) ? gapX(b) : Infinity));
}

const FIRST_REPEAT = 0.38;
const REPEAT = 0.11;

/** Held direction -> steps: one at once, then repeating after a moment. */
export class DirRepeat {
  private dir: Dir | null = null;
  private t = 0;

  update(dir: Dir | null, dt: number): Dir | null {
    if (dir !== this.dir) {
      this.dir = dir;
      this.t = FIRST_REPEAT;
      return dir;
    }
    if (!dir) return null;
    this.t -= dt;
    if (this.t > 0) return null;
    this.t = REPEAT;
    return dir;
  }
}

/** Direction from a pad's d-pad buttons and left stick. */
export function padDir(buttons: readonly { pressed: boolean }[], axes: readonly number[]): Dir | null {
  if (buttons[12]?.pressed) return 'up';
  if (buttons[13]?.pressed) return 'down';
  if (buttons[14]?.pressed) return 'left';
  if (buttons[15]?.pressed) return 'right';
  const x = axes[0] ?? 0;
  const y = axes[1] ?? 0;
  if (Math.max(Math.abs(x), Math.abs(y)) < 0.55) return null;
  if (Math.abs(y) >= Math.abs(x)) return y < 0 ? 'up' : 'down';
  return x < 0 ? 'left' : 'right';
}
