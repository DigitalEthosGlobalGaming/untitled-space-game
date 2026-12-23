/**
 * A small low-poly modelling kernel for the asset recipes: flat-coloured triangle soups, built in
 * plain TypeScript with no renderer. Y is up, 1 unit is about one station tile.
 */
export type V3 = [number, number, number];
/** sRGB, 0..1. */
export type Color = [number, number, number];

export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const len = (a: V3): number => Math.sqrt(dot(a, a));
export const norm = (a: V3): V3 => {
  const l = len(a);
  return l > 1e-12 ? mul(a, 1 / l) : [0, 1, 0];
};
export const lerp3 = (a: V3, b: V3, t: number): V3 => add(a, mul(sub(b, a), t));

export function hex(h: number): Color {
  return [((h >> 16) & 255) / 255, ((h >> 8) & 255) / 255, (h & 255) / 255];
}

/** Scale a colour's brightness. */
export function shade(c: Color, k: number): Color {
  return [Math.min(1, c[0] * k), Math.min(1, c[1] * k), Math.min(1, c[2] * k)];
}

export type Rand = (lo?: number, hi?: number) => number;

/** Seeded random numbers (mulberry32), so every run writes the same files. */
export function rng(seed: number): Rand {
  let s = Math.imul(seed + 1, 0x9e3779b9);
  return (lo = 0, hi = 1) => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return lo + (((t ^ (t >>> 14)) >>> 0) / 4294967296) * (hi - lo);
  };
}

export interface Tri {
  a: V3;
  b: V3;
  c: V3;
  color: Color;
  /** Drawn with an emissive material. */
  glow: boolean;
}

export class Model {
  tris: Tri[] = [];

  tri(a: V3, b: V3, c: V3, color: Color, glow = false): this {
    if (len(cross(sub(b, a), sub(c, a))) > 1e-9) this.tris.push({ a, b, c, color, glow });
    return this;
  }

  /** A convex polygon, counter-clockwise seen from outside. */
  poly(pts: V3[], color: Color, glow = false): this {
    for (let i = 1; i + 1 < pts.length; i++) this.tri(pts[0], pts[i], pts[i + 1], color, glow);
    return this;
  }

  add(...others: Model[]): this {
    for (const m of others) for (const t of m.tris) this.tris.push({ ...t });
    return this;
  }

  map(f: (p: V3) => V3): this {
    for (const t of this.tris) {
      t.a = f(t.a);
      t.b = f(t.b);
      t.c = f(t.c);
    }
    return this;
  }

  move(x: number, y: number, z: number): this {
    return this.map((p) => add(p, [x, y, z]));
  }

  scale(s: number): this {
    return this.map((p) => mul(p, s));
  }

  /** Rotate by degrees about X, then Y, then Z. */
  rot(x: number, y = 0, z = 0): this {
    const [rx, ry, rz] = [x, y, z].map((d) => (d * Math.PI) / 180);
    const [cx, sx, cy, sy] = [Math.cos(rx), Math.sin(rx), Math.cos(ry), Math.sin(ry)];
    const [cz, sz] = [Math.cos(rz), Math.sin(rz)];
    return this.map(([px, py, pz]) => {
      const y1 = py * cx - pz * sx;
      const z1 = py * sx + pz * cx;
      const x2 = px * cy + z1 * sy;
      const z2 = -px * sy + z1 * cy;
      return [x2 * cz - y1 * sz, x2 * sz + y1 * cz, z2];
    });
  }

  bounds(): { min: V3; max: V3 } {
    const min: V3 = [Infinity, Infinity, Infinity];
    const max: V3 = [-Infinity, -Infinity, -Infinity];
    for (const t of this.tris)
      for (const p of [t.a, t.b, t.c])
        for (let k = 0; k < 3; k++) {
          min[k] = Math.min(min[k], p[k]);
          max[k] = Math.max(max[k], p[k]);
        }
    return { min, max };
  }

  /** Stand on y = 0, centred in X and Z. */
  ground(): this {
    const { min, max } = this.bounds();
    return this.move(-(min[0] + max[0]) / 2, -min[1], -(min[2] + max[2]) / 2);
  }

  clone(): Model {
    return new Model().add(this);
  }
}

/** Two unit vectors perpendicular to `d`; the second is as close to `up` as possible. */
function frame(d: V3, up: V3): [V3, V3] {
  let side = cross(up, d);
  if (len(side) < 1e-4) side = cross([1, 0, 0], d);
  if (len(side) < 1e-4) side = cross([0, 0, 1], d);
  side = norm(side);
  return [side, cross(d, side)];
}

export function box(sx: number, sy: number, sz: number, color: Color, glow = false): Model {
  return bar([0, 0, -sz / 2], [0, 0, sz / 2], sx, sy, color, [0, 1, 0], glow);
}

/** A rectangular bar from `a` to `b`, `w` wide and `h` high (towards `up`). */
export function bar(a: V3, b: V3, w: number, h: number, color: Color, up: V3 = [0, 1, 0], glow = false): Model {
  const [s, u] = frame(norm(sub(b, a)), up);
  const at = (o: V3, i: number, j: number): V3 => add(o, add(mul(s, (i * w) / 2), mul(u, (j * h) / 2)));
  const A = [at(a, -1, -1), at(a, 1, -1), at(a, 1, 1), at(a, -1, 1)];
  const B = [at(b, -1, -1), at(b, 1, -1), at(b, 1, 1), at(b, -1, 1)];
  const m = new Model();
  m.poly([A[3], A[2], A[1], A[0]], color, glow).poly(B, color, glow);
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    m.poly([A[i], A[j], B[j], B[i]], color, glow);
  }
  return m;
}

/** An I-beam from `a` to `b`: two flanges and a darker web. */
export function ibeam(a: V3, b: V3, w: number, h: number, color: Color, up: V3 = [0, 1, 0]): Model {
  const u = frame(norm(sub(b, a)), up)[1];
  const t = h * 0.2;
  const off = mul(u, (h - t) / 2);
  return new Model().add(
    bar(add(a, off), add(b, off), w, t, color, up),
    bar(sub(a, off), sub(b, off), w, t, color, up),
    bar(a, b, w * 0.28, h - t, shade(color, 0.75), up),
  );
}

/** A tube along a polyline with mitred corners. `inner` shows as a dark disc in the open ends. */
export function tube(path: V3[], r: number, segs: number, color: Color, inner?: Color): Model {
  const m = new Model();
  const dirs = path.slice(1).map((p, i) => norm(sub(p, path[i])));
  let s = frame(dirs[0], [0, 1, 0])[0];
  const rings = path.map((p, i) => {
    const d0 = dirs[Math.max(0, i - 1)];
    const d1 = dirs[Math.min(dirs.length - 1, i)];
    const t = norm(add(d0, d1));
    s = norm(sub(s, mul(d0, dot(s, d0))));
    const u = cross(d0, s);
    const ring: V3[] = [];
    for (let k = 0; k < segs; k++) {
      const a = ((k + 0.5) / segs) * Math.PI * 2;
      const q = add(mul(s, Math.cos(a) * r), mul(u, Math.sin(a) * r));
      // Slide along the incoming segment onto the mitre plane.
      ring.push(add(p, add(q, mul(d0, -dot(q, t) / Math.max(0.3, dot(d0, t))))));
    }
    return ring;
  });
  for (let i = 0; i + 1 < rings.length; i++)
    for (let k = 0; k < segs; k++) {
      const n = (k + 1) % segs;
      m.poly([rings[i][k], rings[i][n], rings[i + 1][n], rings[i + 1][k]], color);
    }
  const caps: [V3[], V3, number][] = [
    [rings[0].toReversed(), path[0], -1],
    [rings[rings.length - 1], path[path.length - 1], 1],
  ];
  for (const [ring, centre, sign] of caps) {
    m.poly(ring, color);
    if (!inner) continue;
    const d = mul(sign < 0 ? dirs[0] : dirs[dirs.length - 1], sign * r * 0.04);
    m.poly(
      ring.map((p) => add(lerp3(centre, p, 0.72), d)),
      inner,
    );
  }
  return m;
}

export interface LathePoint {
  r: number;
  y: number;
  /** Colour of the band from this point to the next. */
  color: Color;
  glow?: boolean;
}

/** Revolve a profile about Y. List points bottom to top on the outside, then back down the inside. */
export function lathe(profile: LathePoint[], segs: number, from = 0, to = 360): Model {
  const m = new Model();
  const at = (p: LathePoint, k: number): V3 => {
    const a = ((from + ((to - from) * k) / segs) * Math.PI) / 180;
    return [Math.cos(a) * p.r, p.y, Math.sin(a) * p.r];
  };
  for (let i = 0; i + 1 < profile.length; i++) {
    const [p, q] = [profile[i], profile[i + 1]];
    for (let k = 0; k < segs; k++) m.poly([at(p, k), at(q, k), at(q, k + 1), at(p, k + 1)], p.color, p.glow);
  }
  if (to - from < 359.9) {
    // Close the two cut faces of a partial ring (its profile must be a convex loop).
    const loop = profile.slice(0, -1);
    m.poly(loop.map((p) => at(p, 0)).toReversed(), loop[0].color);
    m.poly(loop.map((p) => at(p, segs)), loop[0].color);
  }
  return m;
}

export interface ShellOptions {
  nu: number;
  nv: number;
  /** The outside surface, u and v in 0..1. */
  at: (u: number, v: number) => V3;
  thickness: number;
  /** Which triangles exist, tested at their centre: this is what tears edges and opens holes. */
  keep?: (u: number, v: number) => boolean;
  /** `ring` is the distance in triangles from the nearest open edge (0 = on it). */
  color: (u: number, v: number, ring: number) => Color;
  inside: Color;
  edge: Color;
  closedU?: boolean;
  /** Random shift of the grid points as a fraction of a cell. */
  jitterU?: number;
  jitterV?: number;
  /** Where jitter applies (default: everywhere). */
  jitterAt?: (u: number, v: number) => boolean;
  rand: Rand;
}

const edgesOf = (idx: number[]): [number, number][] => [[idx[0], idx[1]], [idx[1], idx[2]], [idx[2], idx[0]]];
const key = (a: number, b: number): string => (a < b ? `${a}_${b}` : `${b}_${a}`);

/** A plate with thickness over a parametric surface; triangles can be missing, for torn metal. */
export function shell(o: ShellOptions): Model {
  const { nu, nv, rand } = o;
  const e = 1e-3;
  const cols = o.closedU ? nu : nu + 1;
  const outer: V3[] = [];
  const inner: V3[] = [];
  const uv: [number, number][] = [];
  for (let j = 0; j <= nv; j++)
    for (let i = 0; i < cols; i++) {
      const loose = !o.jitterAt || o.jitterAt(i / nu, j / nv) ? 1 : 0;
      const u = i / nu + (rand(-0.5, 0.5) * (o.jitterU ?? 0) * loose) / nu;
      const v = j / nv + (rand(-0.5, 0.5) * (o.jitterV ?? 0) * loose) / nv;
      const p = o.at(u, v);
      const du = sub(o.at(u + e, v), o.at(u - e, v));
      const dv = sub(o.at(u, v + e), o.at(u, v - e));
      outer.push(p);
      inner.push(sub(p, mul(norm(cross(du, dv)), o.thickness)));
      uv.push([u, v]);
    }
  const faces: { idx: [number, number, number]; u: number; v: number; ring: number }[] = [];
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      const i1 = o.closedU ? (i + 1) % nu : i + 1;
      const [a, b, c, d] = [j * cols + i, j * cols + i1, (j + 1) * cols + i1, (j + 1) * cols + i];
      const pair: [number, number, number][] = rand() < 0.5 ? [[a, b, c], [a, c, d]] : [[a, b, d], [b, c, d]];
      for (const idx of pair) {
        // Unwrap u across the seam of a closed surface.
        const us = idx.map((k) => (i + 1 === nu && i1 === 0 && k % cols === 0 ? uv[k][0] + 1 : uv[k][0]));
        const u = (us[0] + us[1] + us[2]) / 3;
        const v = (uv[idx[0]][1] + uv[idx[1]][1] + uv[idx[2]][1]) / 3;
        if (!o.keep || o.keep(u, v)) faces.push({ idx, u, v, ring: -1 });
      }
    }
  const byEdge = new Map<string, number[]>();
  faces.forEach((f, n) => {
    for (const [a, b] of edgesOf(f.idx)) byEdge.set(key(a, b), [...(byEdge.get(key(a, b)) ?? []), n]);
  });
  const m = new Model();
  let front: number[] = [];
  faces.forEach((f, n) => {
    for (const [a, b] of edgesOf(f.idx)) {
      if (byEdge.get(key(a, b))!.length > 1) continue;
      if (f.ring < 0) front.push(n);
      f.ring = 0;
      m.poly([outer[b], outer[a], inner[a], inner[b]], o.edge);
    }
  });
  while (front.length) {
    const next: number[] = [];
    for (const n of front)
      for (const [a, b] of edgesOf(faces[n].idx))
        for (const k of byEdge.get(key(a, b))!)
          if (faces[k].ring < 0) {
            faces[k].ring = faces[n].ring + 1;
            next.push(k);
          }
    front = next;
  }
  for (const f of faces) {
    const [a, b, c] = f.idx;
    m.tri(outer[a], outer[b], outer[c], o.color(f.u, f.v, f.ring));
    m.tri(inner[a], inner[c], inner[b], o.inside);
  }
  return m;
}

/** The convex solid inside a set of planes (unit normal, distance from the origin). */
export function convex(planes: { n: V3; d: number }[], color: (n: V3) => Color): Model {
  const m = new Model();
  for (const p of planes) {
    const [s, u] = frame(p.n, [0, 1, 0]);
    const c = mul(p.n, p.d);
    const R = 20;
    let poly: V3[] = [[-R, -R], [R, -R], [R, R], [-R, R]].map(([x, y]) => add(c, add(mul(s, x), mul(u, y))));
    for (const q of planes) {
      if (q === p) continue;
      const out: V3[] = [];
      poly.forEach((a, i) => {
        const b = poly[(i + 1) % poly.length];
        const da = dot(q.n, a) - q.d;
        const db = dot(q.n, b) - q.d;
        if (da <= 0) out.push(a);
        if (da < 0 !== db < 0) out.push(lerp3(a, b, da / (da - db)));
      });
      poly = out;
    }
    if (poly.length > 2) m.poly(poly, color(p.n));
  }
  return m;
}

/** Icosphere triangles as unit directions. */
export function icosphere(subdiv: number): [V3, V3, V3][] {
  const t = (1 + Math.sqrt(5)) / 2;
  const v = (
    [
      [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t],
      [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
    ] as V3[]
  ).map(norm);
  let f = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ].map((i) => [v[i[0]], v[i[1]], v[i[2]]] as [V3, V3, V3]);
  for (let s = 0; s < subdiv; s++)
    f = f.flatMap(([a, b, c]): [V3, V3, V3][] => {
      const ab = norm(add(a, b));
      const bc = norm(add(b, c));
      const ca = norm(add(c, a));
      return [[a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]];
    });
  return f;
}
