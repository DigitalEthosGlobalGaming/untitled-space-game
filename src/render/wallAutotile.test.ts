import { describe, expect, it } from 'vitest';
import { doorAlongZ, E, N, S, W, rotateMaskCCW, wallPiece, wallSegments } from './wallAutotile';

describe('wall autotile', () => {
  it('picks the piece kind from the neighbour count and shape', () => {
    expect(wallPiece(0)).toEqual({ kind: 'post', quarter: 0 });
    expect(wallPiece(N | E | S | W)).toEqual({ kind: 'cross', quarter: 0 });
    expect(wallPiece(E | W)).toEqual({ kind: 'straight', quarter: 0 });
    expect(wallPiece(N | S)).toEqual({ kind: 'straight', quarter: 1 });
    expect(wallPiece(E).kind).toBe('end');
    expect(wallPiece(E | S).kind).toBe('corner');
    expect(wallPiece(N | E | S).kind).toBe('tee');
  });

  it('rotations map the base piece onto the mask (CCW from above: E -> N -> W -> S)', () => {
    expect(rotateMaskCCW(E)).toBe(N);
    expect(rotateMaskCCW(N)).toBe(W);
    expect(wallPiece(E).quarter).toBe(0);
    expect(wallPiece(N).quarter).toBe(1);
    expect(wallPiece(W).quarter).toBe(2);
    expect(wallPiece(S).quarter).toBe(3);
    expect(wallPiece(E | S).quarter).toBe(0);
    expect(wallPiece(N | E).quarter).toBe(1);
    expect(wallPiece(W | N).quarter).toBe(2);
    expect(wallPiece(S | W).quarter).toBe(3);
    expect(wallPiece(E | S | W).quarter).toBe(0);
    expect(wallPiece(N | E | S).quarter).toBe(1);
  });

  it('every mask maps to a piece whose rotated base equals the mask', () => {
    const base = { post: 0, cross: 15, end: E, straight: E | W, corner: E | S, tee: E | S | W };
    for (let m = 0; m < 16; m++) {
      const p = wallPiece(m);
      let r = base[p.kind];
      for (let q = 0; q < p.quarter; q++) r = rotateMaskCCW(r);
      expect(r).toBe(m);
    }
  });

  it('segments: straight runs are one full box; junctions are a column plus half-arms that reach the edge', () => {
    expect(wallSegments(E | W, 0.5)).toEqual([{ x: 0, z: 0, length: 1, alongZ: false }]);
    const t = 0.5;
    for (let m = 0; m < 16; m++) {
      const segs = wallSegments(m, t);
      if (wallPiece(m).kind === 'straight') continue;
      expect(segs[0]).toEqual({ x: 0, z: 0, length: t, alongZ: false });
      expect(segs.length).toBe(1 + ((m & 1) + ((m >> 1) & 1) + ((m >> 2) & 1) + ((m >> 3) & 1)));
      for (const s of segs.slice(1)) {
        const c = s.alongZ ? s.z : s.x;
        // Arm spans from the column face to the tile edge.
        expect(Math.abs(c) - s.length / 2).toBeCloseTo(t / 2);
        expect(Math.abs(c) + s.length / 2).toBeCloseTo(0.5);
      }
    }
  });
});

describe('door orientation (B5)', () => {
  it('a single door follows its wall run', () => {
    expect(doorAlongZ(E | W, E | W)).toBe(false);
    expect(doorAlongZ(N | S, N | S)).toBe(true);
    expect(doorAlongZ(0, 0)).toBe(false); // lone door: E-W default
  });

  it('double doors line up along their run in both orientations', () => {
    // W D D W (E-W run): each door has a wall on one side and a door on the other.
    expect(doorAlongZ(E | W, W)).toBe(false);
    expect(doorAlongZ(E | W, E)).toBe(false);
    // The same run turned N-S.
    expect(doorAlongZ(N | S, N)).toBe(true);
    expect(doorAlongZ(N | S, S)).toBe(true);
  });

  it('two doors side by side in parallel N-S runs follow the walls, not each other', () => {
    // W W / D D / W W: each door has walls N and S and the other door E (or W).
    expect(doorAlongZ(N | S | E, N | S)).toBe(true);
    expect(doorAlongZ(N | S | W, N | S)).toBe(true);
    // Turned: two doors stacked N-S in parallel E-W runs.
    expect(doorAlongZ(E | W | S, E | W)).toBe(false);
    expect(doorAlongZ(E | W | N, E | W)).toBe(false);
  });

  it('a door at the end of a wall continues the wall', () => {
    expect(doorAlongZ(N, N)).toBe(true);
    expect(doorAlongZ(S, S)).toBe(true);
    expect(doorAlongZ(E, E)).toBe(false);
    expect(doorAlongZ(W, W)).toBe(false);
    // Wall end with a door neighbour across: the wall wins.
    expect(doorAlongZ(N | E, N)).toBe(true);
  });
});
