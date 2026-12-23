/** Row 1 of the concept sheet: hull sections, plates and rings. */
import { type Color, Model, type Rand, type V3, bar, box, rng, shell, tube } from './geom';
import { C, rusty, vary } from './palette';

const rad = (d: number): number => (d * Math.PI) / 180;

/** Point on a faceted (polygonal) arc: `t` 0..1 from angle a0 to a1 in `facets` straight pieces. */
export function facetArc(t: number, facets: number, a0: number, a1: number, r: number): [number, number] {
  const f = Math.min(facets - 1, Math.max(0, Math.floor(t * facets)));
  const k = t * facets - f;
  const p = rad(a0 + ((a1 - a0) * f) / facets);
  const q = rad(a0 + ((a1 - a0) * (f + 1)) / facets);
  return [(Math.cos(p) * (1 - k) + Math.cos(q) * k) * r, (Math.sin(p) * (1 - k) + Math.sin(q) * k) * r];
}

/** Loose wires hanging out of a break. */
export function wires(at: V3, dir: V3, count: number, length: number, rand: Rand, r = 0.018): Model {
  const m = new Model();
  const colors = [C.wireRed, C.black, C.wireOrange, C.wireBlue, C.steelDark];
  for (let i = 0; i < count; i++) {
    const path: V3[] = [at];
    let d = dir;
    for (let s = 0; s < 3; s++) {
      d = [d[0] + rand(-0.45, 0.45), d[1] + rand(-0.5, 0.25), d[2] + rand(-0.45, 0.45)];
      const p = path[path.length - 1];
      const l = (length / 3) * rand(0.7, 1.2);
      path.push([p[0] + d[0] * l, p[1] + d[1] * l, p[2] + d[2] * l]);
    }
    m.add(tube(path, r, 4, colors[i % colors.length], C.wireOrange));
  }
  return m;
}

/** An arched rib made of straight bars, around Z. */
function rib(z: number, r: number, a0: number, a1: number, n: number, w: number, h: number, color: Color): Model {
  const m = new Model();
  for (let i = 0; i < n; i++) {
    const [p, q] = [rad(a0 + ((a1 - a0) * i) / n), rad(a0 + ((a1 - a0) * (i + 1)) / n)];
    const mid: V3 = [Math.cos((p + q) / 2), Math.sin((p + q) / 2), 0];
    m.add(bar([Math.cos(p) * r, Math.sin(p) * r, z], [Math.cos(q) * r, Math.sin(q) * r, z], w, h, color, mid));
  }
  return m;
}

export function hullBarrel(): Model {
  const rand = rng(11);
  const m = new Model();
  const [L, A0, A1] = [1.7, -12, 192];
  const tear = Array.from({ length: 13 }, () => [rand(0.02, 0.16), rand(0.84, 0.97)]);
  m.add(
    shell({
      nu: 24, nv: 14, thickness: 0.06, rand, jitterV: 0.7,
      // u runs backwards along the arc so the outside faces out.
      at: (u, v) => [...facetArc(u, 8, A0, A1, 1), (v - 0.5) * L],
      keep: (u, v) => {
        const [lo, hi] = tear[Math.min(12, Math.floor(u * 13))];
        return v > lo && v < hi && !(Math.hypot((u - 0.9) * 2.4, v - 0.72) < 0.13);
      },
      color: rusty((_u, v) => (v > 0.5 ? C.hull : C.hullMid), rand, 0.6),
      inside: C.inside,
      edge: C.rustDark,
    }),
  );
  for (const z of [-0.62, 0, 0.62]) m.add(rib(z, 0.9, A0, A1, 8, 0.09, 0.09, C.steelDark));
  // Stringers stick out of the torn ends.
  for (let i = 0; i <= 8; i++) {
    const a = rad(A0 + ((A1 - A0) * i) / 8);
    const at = (z: number): V3 => [Math.cos(a) * 0.93, Math.sin(a) * 0.93, z];
    m.add(bar(at(-L / 2 - rand(-0.05, 0.16)), at(L / 2 + rand(-0.02, 0.2)), 0.07, 0.07, C.steel, at(0)));
  }
  // Raised seams and the hatch on top.
  m.add(rib(0.02, 1.0, 5, 175, 8, 0.05, 0.05, C.steelDark));
  m.add(box(0.5, 0.06, 0.56, C.hullDark).move(0, 1.0, -0.36), box(0.36, 0.05, 0.42, C.black).move(0, 1.03, -0.36));
  m.add(box(0.28, 0.05, 0.12, C.hullMid).move(0, 1.05, -0.36));
  return m;
}

export function hullFrame(): Model {
  const rand = rng(12);
  const m = new Model();
  const [W, H] = [1.6, 1.62];
  m.add(
    shell({
      nu: 14, nv: 14, thickness: 0.07, rand, jitterU: 0.25, jitterV: 0.25,
      at: (u, v) => [(u - 0.5) * W, v * H + 0.1, 0],
      keep: (u, v) => {
        if (Math.abs(u - 0.5) < 0.17 && Math.abs(v - 0.55) < 0.19) return false;
        const edge = Math.min(u, 1 - u, v, 1 - v);
        return edge > 0.07 || rand() > 0.3;
      },
      color: rusty(C.hullMid, rand, 0.55),
      inside: C.inside,
      edge: C.rustDark,
    }),
  );
  for (const x of [-0.56, 0.5]) m.add(bar([x, 0, 0.05], [x, 1.86 + rand(-0.1, 0.1), 0.05], 0.1, 0.1, C.steel, [0, 0, 1]));
  for (const y of [0.42, 1.42]) m.add(bar([-0.95, y, 0.07], [0.95, y + 0.02, 0.07], 0.07, 0.08, C.steelDark, [0, 0, 1]));
  // Window frame with cut corners.
  const c: [number, number][] = [
    [-0.32, -0.22], [-0.2, -0.34], [0.2, -0.34], [0.32, -0.22], [0.32, 0.22], [0.2, 0.34], [-0.2, 0.34], [-0.32, 0.22],
  ];
  c.forEach(([x, y], i) => {
    const [x2, y2] = c[(i + 1) % 8];
    m.add(bar([x, y + 0.98, 0.03], [x2, y2 + 0.98, 0.03], 0.09, 0.16, C.hullDark, [0, 0, 1]));
  });
  m.add(wires([0.05, 0.42, 0.05], [0, -0.9, 0.25], 4, 0.55, rand, 0.022));
  return m;
}

/** A curved roof panel: blue and white with a yellow rim at the front. */
function hullPanel(seed: number, L: number, a0: number, a1: number, facets: number, tornBack: number): Model {
  const rand = rng(seed);
  const m = new Model();
  const back = Array.from({ length: 9 }, () => rand(0.02, tornBack));
  m.add(
    shell({
      nu: facets * 3, nv: 12, thickness: 0.07, rand, jitterV: 0.5,
      at: (u, v) => [...facetArc(u, facets, a0, a1, 0.85), (v - 0.5) * L],
      keep: (u, v) => v > back[Math.min(8, Math.floor(u * 9))],
      color: (_u, v, ring) => {
        if (v > 0.9) return vary(C.yellow, rand, 0.04);
        if (ring === 0 && v < 0.45 && rand() < 0.6) return vary(C.rust, rand);
        return vary(v > 0.46 ? C.blue : C.hull, rand, 0.03);
      },
      inside: C.inside,
      edge: C.steelDark,
    }),
  );
  m.add(rib(L * 0.47, 0.84, a0, a1, facets, 0.1, 0.1, C.yellow));
  m.add(rib(-L * 0.05, 0.855, a0, a1, facets, 0.04, 0.03, C.hullDark));
  return m;
}

export const hullPanelA = (): Model => hullPanel(13, 1.45, 12, 168, 5, 0.3);
export const hullPanelB = (): Model => hullPanel(14, 1.25, 70, 178, 3, 0.42);

export function cabinShell(): Model {
  const rand = rng(15);
  const m = new Model();
  // Height profile: straight wall, then a faceted dome.
  const prof: [number, number][] = [[0.86, 0], [0.86, 0.95], [0.66, 1.4], [0.3, 1.62]];
  const at = (u: number, v: number): V3 => {
    const t = Math.min(0.9999, Math.max(0, v)) * 3;
    const i = Math.floor(t);
    const r = prof[i][0] + (prof[i + 1][0] - prof[i][0]) * (t - i);
    const y = prof[i][1] + (prof[i + 1][1] - prof[i][1]) * (t - i);
    const [x, z] = facetArc(u, 6, 400, 125, r);
    return [x, y, z];
  };
  m.add(
    shell({
      nu: 24, nv: 15, thickness: 0.08, rand, jitterV: 0.35, at,
      keep: (u, v) => {
        if (Math.hypot((u - 0.72) * 2.6, (v - 0.44) * 1.5) < 0.19) return false;
        const edge = Math.min(u, 1 - u);
        return edge > 0.045 || v < 0.16 || rand() > 0.45;
      },
      color: (u, v, ring) => {
        if (v < 0.075) return vary(C.yellow, rand, 0.04);
        if (ring === 0 && rand() < 0.6) return vary(rand() < 0.4 ? C.rustDark : C.rust, rand);
        if (v < 0.36 && (u < 0.18 || (u > 0.5 && u < 0.68))) return vary(C.blue, rand, 0.03);
        return vary(v > 0.66 ? C.hullMid : C.hull, rand, 0.03);
      },
      inside: C.inside,
      edge: C.steelDark,
    }),
  );
  for (let i = 0; i < 6; i++) {
    const [p, q] = [at(i / 6 + 1e-4, 0), at((i + 1) / 6 - 1e-4, 0)];
    m.add(bar([p[0], 0.07, p[2]], [q[0], 0.07, q[2]], 0.14, 0.14, C.yellow));
  }
  const [p, q] = [at(0.7, 0.1), at(0.78, 0.1)];
  m.add(bar([p[0] * 1.02, 0.27, p[2] * 1.02], [q[0] * 1.02, 0.27, q[2] * 1.02], 0.08, 0.16, C.black));
  return m.rot(0, 105, 0);
}

/** An eight-sided docking ring around Z; `sweep` under 360 breaks it open. */
function dockingRing(seed: number, from: number, sweep: number): Model {
  const rand = rng(seed);
  const m = new Model();
  const n = Math.round((sweep / 360) * 8);
  const D = 0.5;
  for (let i = 0; i < n; i++) {
    const [a, b] = [rad(from + i * 45), rad(from + (i + 1) * 45)];
    const pt = (r: number, t: number, z: number): V3 => {
      const p: V3 = [Math.cos(a) * r, Math.sin(a) * r, z];
      const q: V3 = [Math.cos(b) * r, Math.sin(b) * r, z];
      return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, z];
    };
    const slab = (r0: number, r1: number, z0: number, z1: number, outer: Color, inner: Color): void => {
      m.poly([pt(r1, 0, z0), pt(r1, 1, z0), pt(r1, 1, z1), pt(r1, 0, z1)], outer);
      m.poly([pt(r0, 1, z0), pt(r0, 0, z0), pt(r0, 0, z1), pt(r0, 1, z1)], inner);
      m.poly([pt(r0, 0, z1), pt(r1, 0, z1), pt(r1, 1, z1), pt(r0, 1, z1)], outer);
      m.poly([pt(r0, 1, z0), pt(r1, 1, z0), pt(r1, 0, z0), pt(r0, 0, z0)], outer);
      m.poly([pt(r0, 0, z0), pt(r1, 0, z0), pt(r1, 0, z1), pt(r0, 0, z1)], C.steelDark);
      m.poly([pt(r0, 1, z1), pt(r1, 1, z1), pt(r1, 1, z0), pt(r0, 1, z0)], C.steelDark);
    };
    const last = sweep < 360 && (i === n - 1 || i === 0);
    slab(0.6, 0.76, last ? -D / 2 : -D / 2 + 0.04, D / 2 - 0.04, vary(last ? C.rust : C.hullMid, rand, 0.04), C.steelDark);
    slab(0.57, 0.84, D / 2 - 0.12, D / 2, vary(C.hull, rand, 0.03), C.steelDark);
    if (!last) slab(0.57, 0.84, -D / 2, -D / 2 + 0.12, vary(C.hull, rand, 0.03), C.steelDark);
    m.add(bar(pt(0.8, 0.3, 0), pt(0.8, 0.7, 0), 0.16, 0.08, C.hullDark, pt(1, 0.5, 0)));
  }
  if (sweep < 360)
    for (const a of [from, from + n * 45]) {
      const p: V3 = [Math.cos(rad(a)) * 0.68, Math.sin(rad(a)) * 0.68, 0];
      const s = a === from ? 1 : -1;
      const d: V3 = [Math.sin(rad(a)) * s, -Math.cos(rad(a)) * s, 0];
      for (const z of [-0.15, 0.02, 0.17]) {
        const l = rand(0.1, 0.26);
        m.add(bar([p[0], p[1], z], [p[0] + d[0] * l, p[1] + d[1] * l, z + rand(-0.05, 0.05)], 0.06, 0.09, C.rust));
      }
    }
  return m;
}

export const ringDock = (): Model => dockingRing(16, 22.5, 360).ground();
export const ringBroken = (): Model => dockingRing(17, 157.5, 225).ground();

export function grate(): Model {
  const rand = rng(18);
  const m = new Model();
  const [W, L] = [1.4, 1.75];
  // The corner towards +X +Z is torn away.
  const end = (x: number): number => (x < 0 ? L / 2 : L / 2 - 0.25 - x * 0.5 * rand(0.6, 1.2));
  const n = 13;
  for (let i = 0; i < n; i++) {
    const x = -W / 2 + (W * i) / (n - 1);
    const beam = i === 0 || i === n - 1;
    m.add(bar([x, 0.12, -L / 2], [x, 0.12, end(x)], beam ? 0.08 : 0.036, 0.05, vary(beam ? C.hullMid : C.steel, rand)));
  }
  for (let j = 0; j <= 5; j++) {
    const z = -L / 2 + (L * j) / 5;
    const x1 = j === 5 ? 0 : j === 4 ? 0.35 : W / 2;
    m.add(bar([-W / 2, 0.1, z], [x1, 0.1, z], 0.07, 0.07, j === 5 ? C.rust : C.steel));
  }
  m.add(bar([0, 0.13, -L / 2], [0, 0.13, 0.6], 0.13, 0.07, C.hullMid));
  return m;
}

/** A torn piece of plating lying flat: straight sides with a few bites out of them. */
function plate(seed: number, corners: [number, number][], n: number, crumple: number, bites: number, slits = false): Model {
  const rand = rng(seed);
  const waves = Array.from({ length: 3 }, () => [rand(0, 6), rand(2, 5), rand(2, 5)]);
  // Bites are wedges: where along which side, how wide and how deep.
  const wedges = Array.from({ length: bites }, (_, i) => ({ side: i % 4, at: rand(0.1, 0.9), w: rand(0.07, 0.16), d: rand(0.1, 0.26) }));
  return shell({
    nu: n, nv: n, thickness: 0.04, rand, jitterU: 0.35, jitterV: 0.35,
    // u along Z and v along X, so the outside faces up.
    at: (u, v) => {
      const [a, b, c, d] = corners;
      const mix = (k: 0 | 1): number => (a[k] * (1 - v) + b[k] * v) * (1 - u) + (d[k] * (1 - v) + c[k] * v) * u;
      let y = 0.1 + ((u - 0.5) ** 2 + (v - 0.5) ** 2) * crumple * 4;
      for (const [p, fu, fv] of waves) y += Math.sin(p + u * fu + v * fv) * crumple;
      if (slits) y += (Math.floor(u * 2) + Math.floor(v * 2)) % 2 ? 0.05 : 0;
      return [mix(0), y, mix(1)];
    },
    keep: (u, v) => {
      for (const w of wedges) {
        const [s, t] = w.side % 2 ? [v, u] : [u, v];
        const depth = w.side < 2 ? t : 1 - t;
        if (depth < w.d && Math.abs(s - w.at) < w.w * (1 - depth / w.d)) return false;
      }
      if (Math.min(u, v, 1 - u, 1 - v) < 0.6 / n && rand() < 0.05) return false;
      return !slits || !(Math.abs(u - 0.5) < 0.03 && Math.abs(v - 0.5) > 0.12) || rand() < 0.2;
    },
    color: rusty(C.hull, rand, 0.5),
    inside: C.inside,
    edge: C.rustDark,
  }).ground();
}

export const hullSheet = (): Model =>
  plate(19, [[-0.95, -0.85], [0.8, -0.95], [0.95, 0.85], [-0.8, 0.92]], 16, 0.035, 9, true);
export const shardA = (): Model => plate(20, [[-0.35, -0.3], [0.3, -0.38], [0.42, 0.2], [-0.25, 0.32]], 7, 0.03, 3);
export const shardB = (): Model => plate(21, [[-0.42, -0.25], [0.35, -0.35], [0.4, 0.28], [-0.3, 0.38]], 7, 0.03, 4);
export const shardC = (): Model => plate(23, [[-0.32, -0.32], [0.35, -0.28], [0.3, 0.4], [-0.38, 0.25]], 7, 0.03, 3);
export const shardD = (): Model => plate(24, [[-0.4, -0.38], [0.38, -0.3], [0.42, 0.35], [-0.35, 0.4]], 7, 0.03, 4);
