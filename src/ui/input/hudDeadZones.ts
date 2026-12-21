/**
 * HUD dead zones for edge-scroll: the screen-edge HUD (toolbar, resource bar, corner buttons)
 * leaves small gaps at the edge, so a cursor that slips just past a button would start panning
 * the camera. Each HUD element's rect, inflated by a margin, suppresses edge-scroll.
 *
 * Rects are cached and refreshed only on window resize, when a watched element changes size
 * (ResizeObserver also fires on show / hide) or at most every REFRESH_MS as a fallback for
 * moves that change no size. Hidden (zero-size) elements are ignored.
 */

/** Fallback refresh interval (ms) for layout changes nothing reports. */
const REFRESH_MS = 500;

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Is (x, y) inside any rect inflated by `margin` px? Zero-size rects (hidden) never count. */
export function inInflatedRects(rects: readonly Rect[], x: number, y: number, margin: number): boolean {
  for (const r of rects) {
    if (r.right <= r.left || r.bottom <= r.top) continue;
    if (x >= r.left - margin && x <= r.right + margin && y >= r.top - margin && y <= r.bottom + margin) return true;
  }
  return false;
}

export class HudDeadZones {
  private rects: Rect[] = [];
  private dirty = true;
  private stamp = -Infinity;
  private readonly listeners = new AbortController();
  private readonly ro: ResizeObserver | null;
  private readonly elements: () => readonly HTMLElement[];
  private readonly now: () => number;
  /** Invisible margin around each element (px). */
  margin: number;

  constructor(elements: () => readonly HTMLElement[], margin = 28, now: () => number = () => performance.now()) {
    this.elements = elements;
    this.margin = margin;
    this.now = now;
    const mark = () => (this.dirty = true);
    window.addEventListener('resize', mark, { signal: this.listeners.signal });
    this.ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(mark) : null;
    if (this.ro) for (const el of elements()) this.ro.observe(el);
  }

  dispose(): void {
    this.listeners.abort();
    this.ro?.disconnect();
  }

  /** Force a refresh on the next query (call after a known layout change). */
  invalidate(): void {
    this.dirty = true;
  }

  /** Is the cursor over a HUD element or its margin? */
  contains(x: number, y: number): boolean {
    const t = this.now();
    if (this.dirty || t - this.stamp > REFRESH_MS) {
      this.rects = this.elements().map((el) => el.getBoundingClientRect());
      this.dirty = false;
      this.stamp = t;
    }
    return inInflatedRects(this.rects, x, y, this.margin);
  }
}
