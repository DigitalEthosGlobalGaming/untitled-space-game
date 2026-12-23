/** Row 2 of the concept sheet: trusses, beams and frames. */
import { Model, type V3, bar, box, ibeam, lerp3, rng } from './geom';
import { wires } from './hull';
import { C, vary } from './palette';

export interface TrussOptions {
  seed: number;
  bays: number;
  bay: number;
  w: number;
  h: number;
  /** Size at the far end as a fraction of the near end. */
  taper?: number;
  /** Bend: upward shift at a point along the length (0..1). */
  lift?: (t: number) => number;
  /** Bays at the far end whose bars are bent or missing. */
  broken?: number;
  thick?: number;
}

/** A square truss along -Z, resting on the ground. */
export function truss(o: TrussOptions): Model {
  const rand = rng(o.seed);
  const m = new Model();
  const th = o.thick ?? 0.075;
  const L = o.bays * o.bay;
  const node = (i: number, x: number, y: number): V3 => {
    const t = i / o.bays;
    const k = 1 + ((o.taper ?? 1) - 1) * t;
    const wild = o.broken && i > o.bays - o.broken ? 0.09 : 0;
    return [
      x * (o.w / 2) * k + rand(-wild, wild),
      th / 2 + (y ? o.h * k : 0) + (o.lift?.(t) ?? 0) + rand(0, wild),
      L / 2 - i * o.bay + rand(-wild, wild) * 1.5,
    ];
  };
  const corners = [[-1, 0], [1, 0], [1, 1], [-1, 1]];
  const nodes = Array.from({ length: o.bays + 1 }, (_, i) => corners.map(([x, y]) => node(i, x, y)));
  for (let i = 0; i <= o.bays; i++) {
    const broken = o.broken !== undefined && i > o.bays - o.broken;
    for (let c = 0; c < 4; c++) {
      const n = (c + 1) % 4;
      if (!broken || rand() > 0.5) m.add(bar(nodes[i][c], nodes[i][n], th * 0.8, th * 0.8, vary(C.steel, rand)));
      if (!broken) m.add(box(th * 1.35, th * 1.35, th * 1.35, C.hullMid).move(...nodes[i][c]));
      if (i === o.bays) continue;
      const next = nodes[i + 1];
      m.add(bar(nodes[i][c], next[c], th, th, vary(i + 1 === o.bays && o.broken ? C.rust : C.hullMid, rand)));
      if (i + 1 === o.bays && o.broken && c % 2) continue;
      const [a, b] = (i + c) % 2 ? [nodes[i][c], next[n]] : [nodes[i][n], next[c]];
      m.add(bar(a, b, th * 0.62, th * 0.62, vary(C.steelDark, rand)));
    }
  }
  return m;
}

export const trussBent = (): Model =>
  truss({ seed: 31, bays: 5, bay: 0.42, w: 0.5, h: 0.5, lift: (t) => (t > 0.4 ? 0.12 : t * 0.3) });
export const trussBox = (): Model => truss({ seed: 32, bays: 4, bay: 0.46, w: 0.55, h: 0.55 });
export const trussTaper = (): Model =>
  truss({ seed: 33, bays: 6, bay: 0.33, w: 0.42, h: 0.62, taper: 0.4, thick: 0.065, lift: (t) => t * 0.35 });
export const trussBroken = (): Model =>
  truss({ seed: 34, bays: 5, bay: 0.4, w: 0.5, h: 0.48, broken: 2 }).add(
    wires([0.1, 0.35, -0.95], [0.1, 0.1, -0.9], 3, 0.35, rng(35)),
  );

export function frameUpright(): Model {
  // A right triangle standing in the YZ plane, with inner struts.
  const [a, b, c]: V3[] = [[0, 0.06, 0.75], [0, 0.06, -0.55], [0, 1.5, -0.3]];
  const m = new Model();
  for (const [p, q] of [[a, b], [b, c], [c, a]]) m.add(bar(p, q, 0.13, 0.12, C.hullMid, [1, 0, 0]));
  m.add(bar(lerp3(a, c, 0.5), lerp3(a, b, 0.55), 0.07, 0.07, C.steel, [1, 0, 0]));
  m.add(bar(lerp3(a, c, 0.5), lerp3(b, c, 0.12), 0.07, 0.07, C.steel, [1, 0, 0]));
  m.add(bar(lerp3(a, c, 0.75), lerp3(b, c, 0.5), 0.07, 0.07, C.steel, [1, 0, 0]));
  for (const p of [a, b, c]) m.add(box(0.17, 0.17, 0.17, C.hull).move(...p));
  return m;
}

export function frameFlat(): Model {
  const p: V3[] = [[-0.62, 0.1, 0.72], [0.78, 0.1, 0.2], [-0.42, 0.1, -0.78]];
  const m = new Model();
  p.forEach((a, i) => {
    const b = p[(i + 1) % 3];
    m.add(bar(a, b, 0.13, 0.14, C.hull));
    for (const t of [0.12, 0.88]) {
      const c = lerp3(a, b, t);
      const d = lerp3(a, b, t + 0.05);
      m.add(bar(c, d, 0.17, 0.18, i === 1 ? C.rust : C.hullMid));
    }
    m.add(box(0.24, 0.2, 0.24, C.hullMid).move(...a), box(0.12, 0.22, 0.12, C.hullDark).move(...a));
  });
  m.add(box(0.16, 0.18, 0.2, C.rust).rot(0, 30).move(0.35, 0.12, -0.12));
  return m;
}

export function beamsCrossed(): Model {
  return new Model().add(
    ibeam([-0.3, 0.13, 0.9], [0.1, 0.13, -0.95], 0.2, 0.24, C.steel),
    ibeam([-0.62, 0.36, -0.32], [0.66, 0.32, 0.42], 0.18, 0.22, C.hullMid),
    box(0.26, 0.04, 0.3, C.rust).rot(0, 12).move(-0.02, 0.26, -0.1),
  );
}

export function beamsStar(): Model {
  const rand = rng(36);
  return new Model().add(
    ibeam([-0.25, 0.14, 0.95], [0.1, 0.36, -0.95], 0.18, 0.22, C.steel),
    ibeam([-0.72, 0.42, -0.5], [0.72, 0.13, 0.5], 0.18, 0.22, C.hullMid),
    ibeam([0.55, 0.13, -0.72], [-0.5, 0.75, 0.55], 0.15, 0.19, C.hullDark),
    ibeam([-0.75, 0.13, 0.25], [0.55, 0.5, -0.35], 0.14, 0.17, C.steel),
    box(0.3, 0.24, 0.3, C.hullMid).rot(10, 35).move(0, 0.33, 0),
    wires([-0.22, 0.2, 0.9], [-0.1, 0, 0.9], 2, 0.25, rand),
  );
}

export function beamJoint(): Model {
  const rand = rng(37);
  const m = new Model();
  const o: V3 = [0, 0.3, 0];
  m.add(box(0.36, 0.4, 0.36, C.hullMid).move(0, 0.3, 0), box(0.44, 0.1, 0.44, C.hullDark).move(0, 0.5, 0));
  m.add(ibeam([0, 0.5, 0], [0, 1.4, 0], 0.22, 0.24, C.hullMid, [1, 0, 1]), box(0.2, 0.2, 0.2, C.steelDark).move(0, 1.42, 0));
  const ends: V3[] = [[0.95, 0.18, 0.1], [-0.12, 0.18, 0.98], [-0.72, 0.2, -0.62]];
  for (const e of ends) {
    m.add(ibeam(o, e, 0.24, 0.26, C.steel));
    m.add(wires(lerp3(o, e, 0.97), [e[0] * 0.8, 0.05, e[2] * 0.8], 3, 0.32, rand, 0.022));
  }
  return m;
}

export function cubeLattice(): Model {
  const rand = rng(38);
  const m = new Model();
  const [n, s] = [2, 0.62];
  const p = (i: number): number => (i - n / 2) * s;
  for (let a = 0; a <= n; a++)
    for (let b = 0; b <= n; b++) {
      const outer = a % n === 0 && b % n === 0;
      const t = outer ? 0.11 : 0.075;
      const e = (n * s) / 2;
      const color = (): [number, number, number] => vary(outer ? C.hullMid : C.steel, rand);
      m.add(bar([p(a), p(b), -e], [p(a), p(b), e], t, t, color()));
      m.add(bar([-e, p(a), p(b)], [e, p(a), p(b)], t, t, color()));
      m.add(bar([p(a), -e, p(b)], [p(a), e, p(b)], t, t, color()));
      if (outer) for (const z of [-e, 0, e]) m.add(box(0.14, 0.14, 0.14, C.hullMid).move(p(a), p(b), z));
    }
  return m;
}
