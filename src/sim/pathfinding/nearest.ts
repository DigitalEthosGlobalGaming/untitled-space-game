/**
 * Nearest tile matching a predicate, searching outward in Chebyshev rings (deterministic order:
 * row-major within a ring). Used to drop piles on a floor tile and to unstick movers whose tile
 * became blocked.
 */
import type { TileGrid } from '../grid/tileGrid';

export function nearestTile(grid: TileGrid, from: number, maxR: number, ok: (i: number) => boolean): number {
  const fx = grid.xOf(from);
  const fy = grid.yOf(from);
  for (let r = 0; r <= maxR; r++) {
    for (let y = fy - r; y <= fy + r; y++)
      for (let x = fx - r; x <= fx + r; x++) {
        if (Math.max(Math.abs(x - fx), Math.abs(y - fy)) !== r || !grid.inBounds(x, y)) continue;
        const i = grid.index(x, y);
        if (ok(i)) return i;
      }
  }
  return -1;
}
