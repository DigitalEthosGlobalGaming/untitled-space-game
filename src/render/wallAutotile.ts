/**
 * Wall autotiling from a 4-neighbour mask (pure, no three.js; unit-tested).
 *
 * Mask bits: N = 1 (tile y - 1), E = 2 (x + 1), S = 4 (y + 1), W = 8 (x - 1). A bit is set when that
 * neighbour is hull (wall, door or airlock).
 *
 * `wallPiece` names the junction shape and its rotation in quarter turns (counter-clockwise seen
 * from above, i.e. three.js `rotation.y = quarter * PI / 2`). Base orientations:
 * - straight: runs E-W            - end: open toward E (one arm, to E)
 * - corner: arms to E and S       - tee: arms to E, S and W (stem S)
 * - cross / post: no rotation
 *
 * `wallSegments` turns a mask into the boxes the renderer draws: a square centre column plus one
 * half-arm per connected side, all with the same height and thickness so junctions line up with
 * the runs. A straight run is one full-length segment.
 */

export const N = 1;
export const E = 2;
export const S = 4;
export const W = 8;

export type WallPieceKind = 'post' | 'end' | 'straight' | 'corner' | 'tee' | 'cross';

export interface WallPiece {
  kind: WallPieceKind;
  /** Quarter turns CCW from above (rotation.y = quarter * PI / 2). */
  quarter: 0 | 1 | 2 | 3;
}

/** Rotate a mask by one quarter turn CCW seen from above: E -> N -> W -> S -> E. */
export function rotateMaskCCW(mask: number): number {
  let out = 0;
  if (mask & E) out |= N;
  if (mask & N) out |= W;
  if (mask & W) out |= S;
  if (mask & S) out |= E;
  return out;
}

const BASE: Record<Exclude<WallPieceKind, 'post' | 'cross'>, number> = {
  end: E,
  straight: E | W,
  corner: E | S,
  tee: E | S | W,
};

function bits(mask: number): number {
  return (mask & 1) + ((mask >> 1) & 1) + ((mask >> 2) & 1) + ((mask >> 3) & 1);
}

export function wallPiece(mask: number): WallPiece {
  mask &= 15;
  const n = bits(mask);
  if (n === 0) return { kind: 'post', quarter: 0 };
  if (n === 4) return { kind: 'cross', quarter: 0 };
  const kind: WallPieceKind = n === 1 ? 'end' : n === 3 ? 'tee' : (mask & (E | W)) === (E | W) || (mask & (N | S)) === (N | S) ? 'straight' : 'corner';
  let m = BASE[kind];
  for (let q = 0; q < 4; q++) {
    if (m === mask) return { kind, quarter: (kind === 'straight' ? q % 2 : q) as WallPiece['quarter'] };
    m = rotateMaskCCW(m);
  }
  throw new Error(`wallPiece: unreachable mask ${mask}`);
}

/** One drawn wall box in tile-local coords (tile centre = 0,0; +x = E, +z = S). */
export interface WallSegment {
  /** Centre offset from the tile centre. */
  x: number;
  z: number;
  /** Length along the run and whether the run is along Z (N-S) instead of X. */
  length: number;
  alongZ: boolean;
}

/**
 * Boxes for a wall tile of the given mask and thickness (tile size 1). A straight run is one
 * full segment; anything else is a thickness × thickness column plus a half-arm per neighbour.
 */
export function wallSegments(mask: number, thickness: number): WallSegment[] {
  const p = wallPiece(mask);
  if (p.kind === 'straight') return [{ x: 0, z: 0, length: 1, alongZ: p.quarter === 1 }];
  const arm = (1 - thickness) / 2;
  const off = thickness / 2 + arm / 2;
  const out: WallSegment[] = [{ x: 0, z: 0, length: thickness, alongZ: false }];
  if (mask & E) out.push({ x: off, z: 0, length: arm, alongZ: false });
  if (mask & W) out.push({ x: -off, z: 0, length: arm, alongZ: false });
  if (mask & S) out.push({ x: 0, z: off, length: arm, alongZ: true });
  if (mask & N) out.push({ x: 0, z: -off, length: arm, alongZ: true });
  return out;
}

/**
 * Door orientation (B5): does a door run N-S (along Z) rather than E-W? `hull` is the door's hull
 * neighbour mask (walls, doors, airlocks), `walls` the same mask counting plain walls only. A door
 * lines up with its wall run: a wall neighbour on an axis weighs more than a door neighbour, so a
 * door beside another door in a different run (two N-S runs side by side) still follows its own
 * walls. No preference either way (lone door, cross, corner of walls) keeps the E-W default.
 */
export function doorAlongZ(hull: number, walls: number): boolean {
  const score = (a: number, b: number) => ((walls & a) ? 2 : 0) + ((walls & b) ? 2 : 0) + ((hull & a) ? 1 : 0) + ((hull & b) ? 1 : 0);
  return score(N, S) > score(E, W);
}
