/** How other players are shown: colours, and where their cursors are. Pure. */
import type { OtherPlayer } from '../../net/session';

/** One each, well apart from each other and from the HUD's cyan; the first is the host's. */
export const PLAYER_COLORS = ['#ffd166', '#ff7ab8', '#8dff9e', '#b79bff', '#ff9a5c', '#f2f2f2'] as const;

/**
 * One colour per player, kept while they are here. The host and players 2, 3... start from their
 * number, so everyone sees the same colours; a taken one moves on to the next free.
 */
export class PlayerColors {
  private readonly byId = new Map<string, string>();

  sync(ids: readonly string[]): void {
    for (const id of this.byId.keys()) if (!ids.includes(id)) this.byId.delete(id);
    for (const id of ids) {
      if (this.byId.has(id)) continue;
      const taken = new Set(this.byId.values());
      const n = PLAYER_COLORS.length;
      const first = Math.max(0, (Number(/\d+$/.exec(id)?.[0]) || 1) - 1) % n;
      const order = PLAYER_COLORS.map((_, i) => PLAYER_COLORS[(first + i) % n]!);
      this.byId.set(id, order.find((c) => !taken.has(c)) ?? order[0]!);
    }
  }

  of(id: string): string {
    return this.byId.get(id) ?? PLAYER_COLORS[0];
  }
}

export interface CursorMark {
  id: string;
  name: string;
  x: number;
  z: number;
}

/** Cursors arrive about 10 times a second; this glides between them. */
const FOLLOW_RATE = 14;
/** Further than this (tiles) in one go: jump. */
const JUMP = 25;

export class CursorSmoother {
  private marks = new Map<string, CursorMark>();

  /** The cursors to draw now. A player who points at nothing (menu, off window) has none. */
  update(others: readonly OtherPlayer[], dt: number): CursorMark[] {
    const next = new Map<string, CursorMark>();
    const k = 1 - Math.exp(-FOLLOW_RATE * dt);
    for (const { id, name, cursor } of others) {
      if (!cursor) continue;
      const was = this.marks.get(id);
      const near = was && Math.hypot(cursor.x - was.x, cursor.z - was.z) < JUMP;
      next.set(id, near ? { id, name, x: was.x + (cursor.x - was.x) * k, z: was.z + (cursor.z - was.z) * k } : { id, name, x: cursor.x, z: cursor.z });
    }
    this.marks = next;
    return [...next.values()];
  }
}

/**
 * Screen position (px) of a point on the play plane, from a camera's column-major view-projection
 * matrix; null when it is behind the camera or off screen.
 */
export function groundToScreen(m: ArrayLike<number>, x: number, z: number, width: number, height: number): { x: number; y: number } | null {
  const w = m[3]! * x + m[11]! * z + m[15]!;
  if (w <= 0) return null;
  const nx = (m[0]! * x + m[8]! * z + m[12]!) / w;
  const ny = (m[1]! * x + m[9]! * z + m[13]!) / w;
  if (Math.abs(nx) > 1 || Math.abs(ny) > 1) return null;
  return { x: ((nx + 1) / 2) * width, y: ((1 - ny) / 2) * height };
}
