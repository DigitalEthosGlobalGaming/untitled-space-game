/**
 * Pure helpers for the story HUD (T95-T100): test progress pips, the storm's screen edge, ETA
 * text and which research nodes a new item hints at. No DOM, no three.js.
 */
import { isResearchRevealed, type ResearchView } from '../../content/research';
import type { ContentRegistry } from '../../content/registry';

/** Progress pips: at most `max` segments; each lights at its share of the target. */
export function progressPips(progress: number, target: number, max = 10): { total: number; lit: number } {
  const total = Math.max(1, Math.min(max, target));
  if (target <= 0) return { total, lit: total };
  const frac = Math.max(0, Math.min(1, progress / target));
  return { total, lit: Math.floor(frac * total + 1e-9) };
}

/** "Build a collector" + "0/1". */
export function goalCount(progress: number, target: number): string {
  return `${Math.max(0, Math.min(progress, target))}/${target}`;
}

export type ScreenSide = 'left' | 'right' | 'top' | 'bottom';

/**
 * Where a ray from the screen centre along (dx, dy) (screen px, y down) leaves a `w` x `h`
 * screen: the side it crosses and the point (px). (0, 0) points nowhere: the top centre.
 */
export function edgeHit(dx: number, dy: number, w: number, h: number): { side: ScreenSide; x: number; y: number } {
  const cx = w / 2;
  const cy = h / 2;
  if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) return { side: 'top', x: cx, y: 0 };
  const tx = Math.abs(dx) < 1e-9 ? Infinity : cx / Math.abs(dx);
  const ty = Math.abs(dy) < 1e-9 ? Infinity : cy / Math.abs(dy);
  if (tx <= ty) return { side: dx > 0 ? 'right' : 'left', x: dx > 0 ? w : 0, y: cy + dy * tx };
  return { side: dy > 0 ? 'bottom' : 'top', x: cx + dx * ty, y: dy > 0 ? h : 0 };
}

/** Seconds as a short countdown: "45s", "1:05". */
export function etaText(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * Research nodes a newly discovered item points at (T100): visible, not yet researched nodes
 * that cost it, or that the item itself reveals (`revealedBy: itemDiscovered`). In tree order.
 */
export function researchHintsForItem(registry: ContentRegistry, view: ResearchView, item: string): string[] {
  const out: string[] = [];
  for (const d of registry.research.all()) {
    if (view.isUnlocked(d.id) || !isResearchRevealed(d, view)) continue;
    const costs = d.cost.some((c) => c.item === item);
    const reveals = d.revealedBy.some((r) => r.kind === 'itemDiscovered' && r.item === item);
    if (costs || reveals) out.push(d.id);
  }
  return out;
}

/** The point of segment a-b nearest p (the derelict's closest pass by the Core). */
export function closestOnSegment(ax: number, az: number, bx: number, bz: number, px: number, pz: number): { x: number; z: number } {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  const t = len2 > 1e-12 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / len2)) : 0;
  return { x: ax + dx * t, z: az + dz * t };
}

export interface QuotaReadout {
  /** "4/6 per min". */
  text: string;
  /** Width of the progress bar, percent. */
  percent: number;
  /** `filling`: rate met; `draining`: short, with progress to lose; `idle`: nothing yet. */
  state: 'filling' | 'draining' | 'idle';
}

/** The quota line (T119). */
export function quotaReadout(q: { rate: number; target: number; progress: number; met: boolean }): QuotaReadout {
  const percent = Math.round(Math.max(0, Math.min(1, q.progress)) * 100);
  const state = q.met ? 'filling' : q.progress > 0 ? 'draining' : 'idle';
  const rate = Math.round(q.rate * 10) / 10;
  return { text: `${rate}/${q.target} per min`, percent, state };
}
