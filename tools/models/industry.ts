/** The production row of the concept sheet: recycler, fabricator, smelter, oxygen and combustion generators. */
import type { CatalogEntry } from './entry';
import { type Color, type LathePoint, Model, type Rand, type V3, add, bar, box, convex, len, lathe, lerp3, mul, norm, rng, shade, sub, tube } from './geom';
import { S, block, trim } from './kit';
import { C, vary } from './palette';

const WHITE: Color = [0.85, 0.85, 0.9];
const NAVY: Color = C.blue;
const NAVY_DARK: Color = shade(C.blue, 0.72);

// --- Local helpers ---------------------------------------------------------------------------------

/** A box standing on y = 0 with rounded upright and top edges (`steps` facets each). */
function soft(sx: number, sy: number, sz: number, r: number, color: Color, top: Color = color, steps = 2): Model {
  const planes: { n: V3; d: number }[] = [{ n: [0, -1, 0], d: sy / 2 }, { n: [0, 1, 0], d: sy / 2 }];
  for (const s of [-1, 1]) planes.push({ n: [s, 0, 0], d: sx / 2 }, { n: [0, 0, s], d: sz / 2 });
  const [ix, iy, iz] = [sx / 2 - r, sy / 2 - r, sz / 2 - r];
  for (let k = 1; k <= steps; k++) {
    const a = (k / (steps + 1)) * (Math.PI / 2);
    const [c, s] = [Math.cos(a), Math.sin(a)];
    for (const i of [-1, 1]) {
      planes.push({ n: [i * c, s, 0], d: c * ix + s * iy + r }, { n: [0, s, i * c], d: c * iz + s * iy + r });
      for (const j of [-1, 1]) planes.push({ n: [i * c, 0, j * s], d: c * ix + s * iz + r });
    }
  }
  return convex(planes, (n) => (n[1] > 0.9 ? top : color)).move(0, sy / 2, 0);
}

/** A convex (z, y) outline extruded along X. */
function extrude(profile: [number, number][], x0: number, x1: number, color: Color): Model {
  const area = profile.reduce((s, [z, y], i) => {
    const [z2, y2] = profile[(i + 1) % profile.length];
    return s + z * y2 - z2 * y;
  }, 0);
  // Counter-clockwise seen from -X, where Z points right.
  const p = area > 0 ? profile : profile.toReversed();
  const m = new Model();
  m.poly(p.map(([z, y]): V3 => [x0, y, z]), color);
  m.poly(p.map(([z, y]): V3 => [x1, y, z]).toReversed(), color);
  p.forEach(([z, y], i) => {
    const [z2, y2] = p[(i + 1) % p.length];
    m.poly([[x0, y2, z2], [x0, y, z], [x1, y, z], [x1, y2, z2]], color);
  });
  return m;
}

type Side = '+x' | '-x' | '+z' | '-z' | '+y';
const TURN: Record<Side, V3> = { '+z': [0, 0, 0], '+x': [0, -90, 0], '-x': [0, 90, 0], '-z': [0, 180, 0], '+y': [90, 0, 0] };

/** Work on one side of a model as if it faced +Z: x right, y up, z towards you. */
function face(m: Model, side: Side, work: (m: Model) => void): void {
  const [x, y] = TURN[side];
  m.rot(x, y);
  work(m);
  m.rot(-x, -y);
}

/** The part of a polygon where `side` is positive. */
function clip(poly: V3[], side: (p: V3) => number): V3[] {
  return poly.flatMap((a, i) => {
    const b = poly[(i + 1) % poly.length];
    const [da, db] = [side(a), side(b)];
    const out: V3[] = da >= 0 ? [a] : [];
    if (da * db < 0) out.push(lerp3(a, b, da / (da - db)));
    return out;
  });
}

type Rect = [x0: number, y0: number, x1: number, y1: number];

/** Cut a rectangular recess into the flat face at z = `d` that looks towards +Z. */
function recess(m: Model, d: number, [x0, y0, x1, y1]: Rect, depth: number, back: Color, o: { wall?: Color; glow?: boolean } = {}): void {
  const { wall = C.steelDark, glow = false } = o;
  const out = new Model();
  for (const t of m.tris) {
    const pts = [t.a, t.b, t.c];
    const flat = pts.every((p) => Math.abs(p[2] - d) < 1e-4);
    if (!flat || (t.b[0] - t.a[0]) * (t.c[1] - t.a[1]) < (t.b[1] - t.a[1]) * (t.c[0] - t.a[0])) {
      out.tris.push(t);
      continue;
    }
    const mid = clip(clip(pts, (p) => p[0] - x0), (p) => x1 - p[0]);
    for (const part of [clip(pts, (p) => x0 - p[0]), clip(pts, (p) => p[0] - x1), clip(mid, (p) => y0 - p[1]), clip(mid, (p) => p[1] - y1)])
      out.poly(part, t.color, t.glow);
  }
  const at = (z: number): V3[] => [[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]];
  const [A, B] = [at(d), at(d - depth)];
  for (let i = 0; i < 4; i++) out.poly([A[i], A[(i + 1) % 4], B[(i + 1) % 4], B[i]], wall);
  out.poly(B, back, glow);
  m.tris = out.tris;
}

/** A box by its middle on the current face. */
const chip = (w: number, h: number, d: number, x: number, y: number, z: number, color: Color, glow = false): Model => box(w, h, d, color, glow).move(x, y, z);

/** Round the corners of a path. */
function bend(path: V3[], r: number, steps = 3): V3[] {
  return path.flatMap((p, i): V3[] => {
    if (i === 0 || i === path.length - 1) return [p];
    const [u, v] = [sub(path[i - 1], p), sub(path[i + 1], p)];
    const a = add(p, mul(norm(u), Math.min(r, len(u) * 0.48)));
    const b = add(p, mul(norm(v), Math.min(r, len(v) * 0.48)));
    return Array.from({ length: steps + 1 }, (_, k) => lerp3(lerp3(a, p, k / steps), lerp3(p, b, k / steps), k / steps));
  });
}

/** A solid of revolution, standing up: (radius, height, colour of the band above). */
const turned = (p: [number, number, Color][], segs: number): Model => lathe(p.map(([r, y, color]) => ({ r, y, color })), segs);

/** A disc or wheel with bevelled edges, its axis along Z and its middle at the origin. */
function wheel(r: number, w: number, segs: number, color: Color, hub?: Color): Model {
  const [b, h] = [Math.min(r, w) * 0.2, w / 2];
  const m = turned([[0, -h, color], [r - b, -h, color], [r, -h + b, color], [r, h - b, shade(color, 1.08)], [r - b, h, color], [0, h, color]], segs);
  if (hub) for (const s of [-1, 1]) m.add(turned([[0, -0.01, hub], [r * 0.5, -0.01, hub], [r * 0.5, 0.012, hub], [0, 0.012, hub]], segs).move(0, s * h, 0));
  return m.rot(90);
}

/** A collar round a pipe at `p`, along `dir`. */
const collar = (p: V3, dir: V3, r: number, w: number, color: Color, segs = 8): Model => {
  const d = mul(norm(dir), w / 2);
  return tube([sub(p, d), add(p, d)], r, segs, color);
};

/** Dark slots, side by side or stacked, on the current face. */
function slots(m: Model, n: number, w: number, h: number, x: number, y: number, z: number, step: number, vertical: boolean, color: Color = C.black): void {
  for (let i = 0; i < n; i++) {
    const o = (i - (n - 1) / 2) * step;
    m.add(chip(w, h, 0.02, x + (vertical ? o : 0), y + (vertical ? 0 : o), z, color));
  }
}

// --- Recycler --------------------------------------------------------------------------------------

/** The corners of a level square, `r` from its middle to a side. */
const ring = (r: number, y: number): V3[] => [[r, y, r], [r, y, -r], [-r, y, -r], [-r, y, r]];

/** A square funnel, `a` wide at the bottom and `b` at the top (half sizes), filled up to `fill`. */
function funnel(a: number, b: number, h: number, fill: number, rand: Rand): Model {
  const m = new Model();
  const t = 0.035;
  const inner = b - t - (b - a) * (1 - fill);
  const rows: [V3[], Color][] = [
    [ring(a, 0), C.hullMid], [ring(b - 0.006, h - 0.03), WHITE], [ring(b, h), WHITE], [ring(b - t, h), C.hullMid], [ring(inner, h * fill), C.hull],
  ];
  for (let i = 0; i + 1 < rows.length; i++)
    for (let k = 0; k < 4; k++) {
      const [p, q, n] = [rows[i][0], rows[i + 1][0], (k + 1) % 4];
      m.poly([p[k], p[n], q[n], q[k]], rows[i][1]);
    }
  m.poly(rows[4][0], C.rustDark);
  const junk = [C.rust, C.rustDark, C.steelDark, C.steel, C.wireRed, C.rust, C.rockPale];
  for (let i = 0; i < 22; i++) {
    const [r, y] = [inner * 0.72, h * fill];
    const [x, z] = [rand(-r, r), rand(-r, r)];
    const heap = 0.07 * (1 - Math.max(Math.abs(x), Math.abs(z)) / r);
    m.add(box(rand(0.06, 0.14), rand(0.02, 0.05), rand(0.05, 0.1), vary(junk[i % junk.length], rand, 0.12)).rot(rand(-30, 30), rand(0, 180), rand(-30, 30)).move(x, y + 0.01 + heap, z));
  }
  return m;
}

function gear(r: number, w: number, teeth: number): Model {
  const m = wheel(r, w, teeth, NAVY, C.steel);
  for (let i = 0; i < teeth; i++) {
    const a = ((i + 0.5) / teeth) * Math.PI * 2;
    const d: V3 = [Math.cos(a), Math.sin(a), 0];
    m.add(bar(mul(d, r * 0.9), mul(d, r * 1.2), r * 0.24, w * 0.8, C.steel, [0, 0, 1]));
  }
  return m;
}

function recycler(): Model {
  const rand = rng(301);
  const [cx, cz] = [-0.03, -0.03];
  const m = new Model();
  // Plinth and body.
  const base = block(0.54, 0.265, 0.54, NAVY, { chamfer: 0.03, bevel: 0.02 });
  const body = soft(0.5, 0.44, 0.5, 0.07, WHITE, C.hull);
  face(body, '+z', (b) => {
    recess(b, 0.25, [-0.16, 0.12, 0.13, 0.34], 0.04, S.panel);
    b.add(wheel(0.07, 0.04, 8, S.copperDark).move(-0.05, 0.23, 0.215), wheel(0.045, 0.04, 8, S.fire).move(-0.05, 0.23, 0.227));
    for (let i = 0; i < 3; i++) b.add(chip(0.07, 0.022, 0.02, 0.075, 0.18 + i * 0.05, 0.217, i ? C.hullDark : S.accent));
  });
  face(body, '+x', (b) => {
    recess(b, 0.25, [-0.14, 0.22, 0.14, 0.35], 0.035, S.panel);
    for (let i = 0; i < 3; i++) b.add(chip(0.055, 0.05, 0.02, -0.075 + i * 0.075, 0.285, 0.222, S.fire, true));
    recess(b, 0.25, [-0.15, 0.035, 0.15, 0.18], 0.12, C.black, { wall: C.black });
  });
  face(body, '-z', (b) => slots(b, 3, 0.03, 0.14, 0.14, 0.2, 0.245, 0.055, true));
  m.add(base.move(cx, 0, cz), body.move(cx, 0.25, cz));
  m.add(chip(0.05, 0.05, 0.05, cx + 0.255, 0.2, cz + 0.255, S.accent));

  // Hopper on a dark neck.
  m.add(block(0.38, 0.04, 0.38, C.hullDark, { bevel: 0.01 }).move(cx, 0.68, cz), funnel(0.165, 0.315, 0.32, 0.66, rand).move(cx, 0.7, cz));

  // Control box at the front left.
  const ctl = extrude([[-0.1, 0], [0.1, 0], [0.1, 0.25], [0.04, 0.34], [-0.1, 0.34]], -0.15, 0.15, C.hullMid);
  face(ctl, '+z', (b) => {
    recess(b, 0.1, [-0.11, 0.05, 0.11, 0.21], 0.025, S.panel, { wall: C.hull });
    b.add(wheel(0.055, 0.03, 8, C.black).move(0, 0.13, 0.08), wheel(0.036, 0.03, 8, C.hull).move(0, 0.13, 0.088), wheel(0.014, 0.03, 6, C.black).move(0, 0.13, 0.094));
  });
  m.add(ctl.move(-0.19, 0, 0.31));

  // Yellow motor on the left, on a grey foot.
  const motor = soft(0.22, 0.36, 0.44, 0.05, S.accent);
  face(motor, '+z', (b) => slots(b, 4, 0.1, 0.022, -0.02, 0.18, 0.215, 0.05, false));
  face(motor, '-x', (b) => slots(b, 4, 0.26, 0.022, 0, 0.18, 0.105, 0.05, false));
  m.add(motor.move(-0.32, 0.31, -0.03), block(0.18, 0.33, 0.38, C.hullDark).move(-0.32, 0, -0.03));

  // Gear wheel on its axle at the back.
  m.add(gear(0.215, 0.07, 12).move(0.1, 0.47, -0.345), wheel(0.05, 0.16, 8, C.steelDark).move(0.1, 0.47, -0.34));
  m.add(block(0.34, 0.16, 0.12, C.hullDark).move(-0.05, 0, -0.35));

  // Output chute, built towards +Z and turned to +X.
  const chute = new Model();
  chute.add(extrude([[0.19, 0.27], [0.42, 0.156], [0.42, 0.186], [0.19, 0.305]], -0.13, 0.13, WHITE));
  for (const s of [-1, 1]) chute.add(extrude([[0.19, 0.24], [0.41, 0.12], [0.43, 0.14], [0.43, 0.25], [0.26, 0.44], [0.19, 0.44]], s * 0.145 - 0.02, s * 0.145 + 0.02, C.hullMid));
  chute.add(extrude([[0.2, 0], [0.34, 0], [0.38, 0.14], [0.2, 0.25]], -0.09, 0.09, NAVY_DARK));
  m.add(chute.rot(0, 90).move(0, 0, cz));
  return m;
}

// --- Fabricator ------------------------------------------------------------------------------------

/** Half a stadium at each end of a belt: a (z, y) outline. */
function stadium(z0: number, z1: number, y0: number, y1: number, steps = 4): [number, number][] {
  const [r, y] = [(y1 - y0) / 2, (y0 + y1) / 2];
  const half = (z: number, from: number): [number, number][] =>
    Array.from({ length: steps + 1 }, (_, i) => {
      const a = from + (i / steps) * Math.PI;
      return [z + Math.cos(a) * r, y + Math.sin(a) * r];
    });
  return [...half(z1 - r, -Math.PI / 2), ...half(z0 + r, Math.PI / 2)];
}

/** The robot arm in the XY plane, reaching towards +X, its shoulder at the origin. */
function robotArm(): Model {
  const m = new Model();
  const [a, b, c, d]: V3[] = [[0, 0, 0], [-0.13, 0.56, 0], [0.34, 0.8, 0], [0.54, 0.52, 0]];
  const link = (p: V3, q: V3, w0: number, w1: number, t: number, color: Color): void => {
    const u = norm(sub(q, p));
    const s: V3 = [-u[1], u[0], 0];
    const at = (o: V3, k: number, z: number): V3 => add(add(o, mul(s, k)), [0, 0, z]);
    const P = [at(p, -w0, t / 2), at(p, w0, t / 2), at(q, w1, t / 2), at(q, -w1, t / 2)];
    const Q = P.map((v): V3 => [v[0], v[1], -t / 2]);
    m.poly(P.toReversed(), color).poly(Q, color);
    for (let i = 0; i < 4; i++) m.poly([P[i], P[(i + 1) % 4], Q[(i + 1) % 4], Q[i]], color);
  };
  link(a, b, 0.1, 0.075, 0.15, WHITE);
  link(b, c, 0.075, 0.055, 0.13, C.hull);
  link(c, d, 0.05, 0.04, 0.1, S.accent);
  m.add(wheel(0.135, 0.24, 12, WHITE, C.steelDark), wheel(0.115, 0.21, 12, WHITE, C.steelDark).move(...b), wheel(0.1, 0.18, 12, WHITE, C.steelDark).move(...c));
  // Hand: a grey block, a brass wrist and two fingers.
  m.add(box(0.15, 0.13, 0.15, WHITE).move(d[0] + 0.02, d[1], 0));
  m.add(tube([[d[0] + 0.02, d[1] - 0.05, 0], [d[0] + 0.02, d[1] - 0.14, 0]], 0.05, 8, S.accent));
  for (const s of [-1, 1]) m.add(bar([d[0] + 0.02 + s * 0.04, d[1] - 0.12, 0], [d[0] + 0.02 + s * 0.055, d[1] - 0.25, 0], 0.06, 0.03, C.steelDark, [1, 0, 0]));
  return m;
}

function fabricator(): Model {
  const m = new Model();
  // Printer cabinet.
  const [w, h, dz] = [0.8, 0.98, 0.86];
  const cab = soft(w, h, dz, 0.13, WHITE, WHITE, 3);
  const glass: Color = [0.2, 0.56, 0.67];
  face(cab, '+z', (b) => {
    recess(b, dz / 2, [-0.29, 0.3, 0.25, 0.84], 0.12, glass, { wall: [0.16, 0.38, 0.5] });
    const z = dz / 2 - 0.12;
    b.add(chip(0.36, 0.05, 0.09, 0.02, 0.37, z + 0.045, S.cyan, true)); // the bed
    b.add(chip(0.14, 0.14, 0.07, 0.1, 0.63, z + 0.035, S.cyan, true)); // the print head
    b.add(chip(0.5, 0.025, 0.03, -0.02, 0.73, z + 0.03, C.hullMid));
    b.add(bar([-0.26, 0.5, z + 0.02], [0.0, 0.62, z + 0.02], 0.02, 0.03, S.cyan, [0, 1, 0], true));
    // Buttons.
    b.add(chip(0.13, 0.055, 0.02, -0.19, 0.2, dz / 2 + 0.004, C.black), chip(0.07, 0.025, 0.02, -0.19, 0.2, dz / 2 + 0.012, S.cyan, true));
    b.add(chip(0.07, 0.06, 0.03, -0.06, 0.2, dz / 2 + 0.004, C.teal), chip(0.07, 0.06, 0.03, 0.05, 0.2, dz / 2 + 0.004, S.accent));
    b.add(chip(0.05, 0.08, 0.02, 0.18, 0.2, dz / 2 + 0.004, C.black));
  });
  face(cab, '+x', (b) => {
    recess(b, w / 2, [-0.21, 0.48, 0.2, 0.81], 0.09, glass, { wall: [0.16, 0.38, 0.5] });
    b.add(chip(0.12, 0.14, 0.05, -0.1, 0.68, w / 2 - 0.065, S.cyan, true), chip(0.26, 0.04, 0.05, -0.01, 0.53, w / 2 - 0.065, S.cyan, true));
  });
  face(cab, '-z', (b) => {
    recess(b, dz / 2, [-0.26, 0.24, 0.26, 0.74], 0.04, S.panel);
    slots(b, 6, 0.44, 0.035, 0, 0.49, dz / 2 - 0.03, 0.075, false, C.hullDark);
  });
  face(cab, '-x', (b) => {
    recess(b, w / 2, [-0.02, 0.45, 0.28, 0.78], 0.03, S.panel);
    b.add(chip(0.2, 0.04, 0.02, 0.13, 0.7, w / 2 - 0.022, S.accent));
  });
  // Seam over the roof, the blue lid and the plinth.
  const [px, pz] = [0.31, -0.29];
  cab.add(box(0.012, 0.012, dz - 0.24, C.steelDark).move(0.0, h + 0.002, 0));
  cab.add(block(0.42, 0.05, 0.42, NAVY_DARK, { bevel: 0.01 }).move(0.04, h - 0.01, -0.09), block(0.5, 0.08, 0.5, shade(NAVY, 1.15), { chamfer: 0.05, bevel: 0.025 }).move(0.04, h + 0.03, -0.09));
  m.add(cab.move(px, 0.14, pz), block(w + 0.02, 0.17, dz + 0.02, NAVY, { chamfer: 0.08, bevel: 0.01 }).move(px, 0, pz));

  // Yellow canister on the right side.
  m.add(soft(0.17, 0.4, 0.24, 0.05, shade(S.accent, 1.1)).move(0.775, 0.1, -0.46), block(0.1, 0.06, 0.16, C.steelDark, { bevel: 0.01 }).move(0.76, 0.49, -0.46));

  // Conveyor along Z, past the cabinet and into its hood.
  const bx = -0.34;
  const belt: Color = [0.33, 0.31, 0.33];
  m.add(extrude(stadium(-0.8, 0.84, 0.17, 0.38), bx - 0.19, bx + 0.19, belt));
  for (const s of [-1, 1]) m.add(extrude(stadium(-0.81, 0.86, 0.155, 0.405), bx + s * 0.205 - 0.02, bx + s * 0.205 + 0.02, C.hull));
  m.add(block(0.4, 0.2, 1.5, NAVY_DARK, { chamfer: 0.02, bevel: 0 }).move(bx, 0, 0.02));
  for (let i = 0; i < 9; i++) m.add(box(0.37, 0.012, 0.018, C.black).move(bx, 0.381, 0.7 - i * 0.12));
  m.add(chip(0.012, 0.035, 0.12, bx + 0.227, 0.29, 0.62, C.black), chip(0.012, 0.035, 0.12, bx + 0.227, 0.29, 0.3, S.accent));
  // Parts on the belt.
  for (const [x, z, k] of [[-0.07, 0.35, 0], [0.05, 0.31, 1], [0.0, 0.14, 0]] as const)
    m.add(box(0.13, 0.04, 0.05, k ? C.hull : S.copper).rot(0, 24).move(bx + x, k ? 0.394 : 0.4, z));
  const hood = block(0.46, 0.66, 0.42, C.hullMid, { chamfer: 0.05, bevel: 0.05, top: C.hull });
  face(hood, '+z', (b) => recess(b, 0.21, [-0.17, 0.36, 0.17, 0.54], 0.14, C.black, { wall: C.black }));
  face(hood, '-z', (b) => slots(b, 4, 0.26, 0.03, 0, 0.42, 0.205, 0.07, false));
  m.add(hood.move(bx, 0, -0.625), box(0.3, 0.03, 0.05, S.accent).move(bx, 0.58, -0.41));

  // Arm on its own plinth, turned so that it reaches over the belt.
  m.add(block(0.34, 0.24, 0.72, NAVY, { chamfer: 0.05, bevel: 0.03 }).move(-0.69, 0, 0.42));
  m.add(turned([[0.15, 0, C.hullMid], [0.15, 0.07, C.hull], [0.12, 0.09, C.hull], [0, 0.09, C.hull]], 12).move(-0.67, 0.23, 0.44));
  m.add(box(0.13, 0.14, 0.13, C.hullMid).rot(0, 45).move(-0.67, 0.36, 0.44));
  m.add(robotArm().rot(0, 45).move(-0.67, 0.43, 0.44));
  // Shelf with finished sheets behind the belt.
  m.add(block(0.28, 0.3, 0.72, C.hullDark, { bevel: 0.02 }).move(-0.71, 0, -0.42), box(0.22, 0.04, 0.26, WHITE).move(-0.71, 0.31, -0.22), box(0.22, 0.07, 0.26, C.hull).move(-0.71, 0.325, -0.56));
  return m;
}

// --- Smelter ---------------------------------------------------------------------------------------

const CLAY: Color = [0.6, 0.5, 0.49];
const CLAY_DARK: Color = [0.42, 0.34, 0.35];
const HOT: Color = [1, 0.74, 0.28];
const EMBER: Color = [0.86, 0.38, 0.18];

/** The round furnace with its mouth towards +Z. */
function furnace(rand: Rand): Model {
  const m = new Model();
  const n = 16;
  const [m0, m1] = [0.36, 0.7]; // The mouth's height.
  const p: (LathePoint & { patch?: boolean })[] = [
    { r: 0.56, y: 0, color: CLAY_DARK }, { r: 0.56, y: 0.1, color: S.copperDark }, { r: 0.53, y: 0.13, color: CLAY },
    { r: 0.53, y: 0.27, color: CLAY }, { r: 0.51, y: m0, color: CLAY }, { r: 0.51, y: m1, color: CLAY },
    { r: 0.51, y: 0.83, color: CLAY }, { r: 0.55, y: 0.85, color: CLAY }, { r: 0.55, y: 0.92, color: CLAY },
    { r: 0.5, y: 0.94, color: S.copperDark, patch: true }, { r: 0.48, y: 1.02, color: CLAY, patch: true },
    { r: 0.33, y: 1.23, color: CLAY_DARK }, { r: 0.35, y: 1.25, color: CLAY }, { r: 0.35, y: 1.31, color: CLAY }, { r: 0.27, y: 1.31, color: EMBER },
    { r: 0.23, y: 1.18, color: S.fire, glow: true }, { r: 0, y: 1.18, color: S.fire },
  ];
  const at = (r: number, y: number, k: number): V3 => {
    const a = ((k + 0.5) / n) * Math.PI * 2;
    return [Math.cos(a) * r, y, Math.sin(a) * r];
  };
  for (let i = 0; i + 1 < p.length; i++)
    for (let k = 0; k < n; k++) {
      const [a, b] = [p[i], p[i + 1]];
      if (a.y === m0 && k >= 2 && k <= 4) continue;
      const color = a.glow || i > 12 ? a.color : vary(a.color, rand, a.patch ? 0.1 : 0.035);
      m.poly([at(a.r, a.y, k), at(b.r, b.y, k), at(b.r, b.y, k + 1), at(a.r, a.y, k + 1)], color, a.glow);
    }
  // Molten middle of the top, and the fire box behind the mouth.
  m.add(turned([[0.13, 1.17, HOT], [0.13, 1.195, HOT], [0, 1.2, HOT]], 8));
  const [R, r] = [0.51, 0.34];
  for (let k = 2; k <= 4; k++) {
    m.poly([at(r, m0, k), at(r, m1, k), at(r, m1, k + 1), at(r, m0, k + 1)], S.fire, true);
    m.poly([at(R, m0, k), at(r, m0 + 0.06, k), at(r, m0 + 0.06, k + 1), at(R, m0, k + 1)], S.fire, true);
    m.poly([at(r, m1, k), at(R, m1, k), at(R, m1, k + 1), at(r, m1, k + 1)], EMBER);
  }
  m.poly([at(R, m0, 2), at(R, m1, 2), at(r, m1, 2), at(r, m0, 2)], EMBER);
  m.poly([at(r, m0, 5), at(r, m1, 5), at(R, m1, 5), at(R, m0, 5)], EMBER);
  for (const [x, y, z, s] of [[-0.12, 0.41, 0.4, 0.12], [0.06, 0.41, 0.42, 0.14], [0.17, 0.4, 0.37, 0.09]]) m.add(box(s, s * 0.7, s * 0.8, EMBER).rot(20, x * 200, 12).move(x, y, z));
  // The sill.
  for (let k = 2; k <= 4; k++) m.add(bar(at(0.52, m0 - 0.02, k), at(0.52, m0 - 0.02, k + 1), 0.07, 0.045, CLAY));
  return m;
}

/** A pipe with rounded corners and a flange on its last end. */
function pipe(path: V3[], r: number, color: Color, o: { bend?: number; flange?: Color; start?: Color; segs?: number } = {}): Model {
  const { flange, start, segs = 8 } = o;
  const m = tube(bend(path, o.bend ?? r * 2.2), r, segs, color);
  const end = path.length - 1;
  if (flange) {
    const d = norm(sub(path[end - 1], path[end]));
    m.add(collar(add(path[end], mul(d, r * 0.2)), d, r * 1.38, r * 0.75, flange, segs));
  }
  if (start) m.add(collar(path[0], sub(path[1], path[0]), r * 1.38, r * 0.8, start, segs));
  return m;
}

function chimney(h: number, r: number): Model {
  return turned(
    [
      [r * 1.35, 0, C.hullMid], [r * 1.35, 0.06, C.hullMid], [r * 1.12, 0.08, C.hullDark], [r, h * 0.6, S.copper], [r, h * 0.7, C.hullDark],
      [r * 0.98, h - 0.07, C.hullMid], [r * 1.14, h - 0.06, C.hullMid], [r * 1.14, h, C.hullMid], [r * 0.8, h, C.black], [r * 0.7, h - 0.09, C.black], [0, h - 0.09, C.black],
    ],
    10,
  );
}

function smelter(): Model {
  const rand = rng(302);
  const m = new Model().add(furnace(rand).move(-0.02, 0, 0));

  // Ash grate below the mouth.
  const grate = extrude([[0, 0], [0.4, 0], [0.4, 0.07], [0.24, 0.31], [0, 0.31]], -0.2, 0.2, CLAY);
  const tilt = (Math.atan2(0.16, 0.24) * 180) / Math.PI;
  const bars = new Model().add(chip(0.32, 0.22, 0.02, 0, 0, 0, C.black));
  for (let i = 0; i < 5; i++) bars.add(chip(0.026, 0.23, 0.04, -0.13 + i * 0.065, 0, 0.004, shade(CLAY, 1.1)));
  m.add(grate.move(-0.02, 0, 0.46), bars.rot(-tilt).move(-0.02, 0.19, 0.782));

  // Control box at the left, its panel leaning back, with a fat duct to the furnace.
  const ctl = extrude([[0.2, 0], [0.86, 0], [0.86, 0.2], [0.74, 0.42], [0.66, 0.46], [0.2, 0.46]], -0.86, -0.54, C.hullMid);
  face(ctl, '+x', (b) => {
    recess(b, -0.54, [-0.64, 0.1, -0.28, 0.36], 0.02, S.copperDark, { wall: CLAY_DARK });
    b.add(chip(0.1, 0.05, 0.02, -0.4, 0.29, -0.548, S.fire, true));
  });
  const lean = (Math.atan2(0.12, 0.22) * 180) / Math.PI;
  const panel = new Model().add(chip(0.25, 0.19, 0.02, 0, 0, 0, C.black), chip(0.13, 0.13, 0.03, 0.025, 0, 0.004, HOT), chip(0.025, 0.13, 0.03, -0.085, 0, 0.004, S.fire, true));
  m.add(ctl, panel.rot(-lean).move(-0.7, 0.31, 0.803));
  m.add(block(0.29, 0.07, 0.29, S.copperDark, { bevel: 0.02 }).move(-0.7, 0.45, 0.33));
  m.add(pipe([[-0.7, 0.5, 0.33], [-0.7, 0.8, 0.33], [-0.35, 0.8, 0.12]], 0.095, C.hullMid, { bend: 0.16, start: C.hull }));
  m.add(pipe([[-0.6, 0.4, 0.08], [-0.6, 0.98, 0.08], [-0.34, 0.98, 0.04]], 0.05, S.copper, { bend: 0.12 }));
  // Fuel tank in the far left corner.
  m.add(block(0.42, 0.42, 0.44, C.hullDark, { chamfer: 0.05, bevel: 0.04, top: C.hullMid }).move(-0.62, 0, -0.08));

  // Boiler box with the chimneys at the back right.
  const boiler = block(0.42, 0.7, 0.6, C.hullDark, { chamfer: 0.03, bevel: 0.03, top: C.steelDark });
  face(boiler, '+x', (b) => {
    recess(b, 0.21, [-0.2, 0.44, 0.24, 0.62], 0.03, S.panel);
    b.add(chip(0.34, 0.03, 0.02, 0.02, 0.57, 0.184, C.hullMid));
  });
  face(boiler, '-z', (b) => {
    recess(b, 0.3, [-0.14, 0.2, 0.14, 0.52], 0.03, C.black);
    slots(b, 4, 0.26, 0.03, 0, 0.36, 0.28, 0.075, false, C.steel);
  });
  m.add(boiler.move(0.47, 0, -0.52));
  m.add(chimney(0.74, 0.1).move(0.5, 0.69, -0.42));
  m.add(block(0.5, 0.5, 0.34, C.hullDark, { bevel: 0.04, top: C.steelDark }).move(0.02, 0, -0.66), chimney(0.98, 0.1).move(0.05, 0.48, -0.66));
  for (let i = 0; i < 3; i++) {
    const z = -0.32 - i * 0.18;
    m.add(pipe([[0.62, 0.37, z], [0.79, 0.37, z], [0.79, 0, z]], 0.068, C.hullMid, { bend: 0.13, flange: C.hull }));
  }

  // Copper pipes at the front right.
  const out = (deg: number, y: number, reach: number, r: number): void => {
    const a = (deg * Math.PI) / 180;
    const d: V3 = [Math.cos(a), 0, Math.sin(a)];
    const p = (k: number, h: number): V3 => [d[0] * k - 0.02, h, d[2] * k];
    m.add(pipe([p(0.46, y), p(reach, y), p(reach, 0)], r, S.copper, { bend: 0.13, flange: S.copperDark }), collar(p(0.52, y), d, r * 1.4, 0.05, S.copperDark));
  };
  out(38, 0.3, 0.72, 0.062);
  out(20, 0.3, 0.74, 0.062);
  out(3, 0.62, 0.72, 0.066);
  return m;
}

// --- Oxygen generator ------------------------------------------------------------------------------

const TEAL: Color = [0.48, 0.88, 0.96];
const GLASS: Color = [0.42, 0.78, 0.86];

/** Put something that faces +Z on a round body: `deg` from +X towards +Z, `r` from its axis. */
const around = (m: Model, deg: number, r: number, y: number): Model => m.move(0, 0, r).rot(0, 90 - deg).move(0, y, 0);

/** An upright tank with a band of cyan glass. */
function column(h: number, r: number): Model {
  const m = turned(
    [
      [r * 1.12, 0, NAVY], [r * 1.12, 0.12, C.hullDark], [r, 0.14, C.hull], [r, 0.2, C.hullDark], [r * 1.05, 0.21, C.hullDark], [r * 1.05, 0.27, C.hullDark],
      [r * 0.96, 0.28, GLASS], [r * 0.96, h * 0.63, C.hullDark], [r * 1.05, h * 0.64, C.hullDark], [r * 1.05, h * 0.7, C.hullDark],
      [r, h * 0.71, WHITE], [r, h * 0.8, WHITE], [r * 0.82, h * 0.91, C.hull], [r * 0.42, h * 0.97, C.hull], [r * 0.42, h * 0.96, C.hullDark], [r * 0.42, h, C.hullDark], [0, h, C.hullDark],
    ],
    12,
  );
  // Level gauges, one towards each side, so it reads from every direction.
  for (const deg of [15, 135, 255]) {
    m.add(around(box(0.07, h * 0.28, 0.02, S.cyan, true), deg, r * 0.935, 0.28 + h * 0.18));
    m.add(around(box(0.025, h * 0.28, 0.02, WHITE), deg + 14, r * 0.935, 0.28 + h * 0.18));
  }
  return m;
}

/** A glowing round window that faces +Z. */
const lamp = (r: number): Model => lathe([{ r, y: 0, color: S.cyan, glow: true }, { r: r * 0.85, y: 0.025, color: S.cyan, glow: true }, { r: 0, y: 0.03, color: S.cyan }], 10).rot(90);

function o2Generator(): Model {
  const m = new Model();
  // Lying tank, its porthole towards +Z.
  const R = 0.31;
  const [tx, ty] = [-0.55, 0.42];
  const lying = turned(
    [
      [0, 0, C.hullDark], [R * 0.55, 0, C.hull], [R * 0.86, 0.06, C.hull], [R, 0.16, C.hullDark], [R * 1.04, 0.165, C.hullDark], [R * 1.04, 0.215, C.hullDark],
      [R, 0.22, WHITE], [R, 0.78, C.hullDark], [R * 1.04, 0.785, C.hullDark], [R * 1.04, 0.83, C.hullDark], [R, 0.835, WHITE], [R * 0.93, 0.96, WHITE], [R * 0.68, 1.04, C.hullDark],
      [R * 0.68, 1.075, C.hullDark], [R * 0.52, 1.075, TEAL], [R * 0.52, 1.1, TEAL], [0, 1.1, TEAL],
    ],
    12,
  ).rot(90);
  lying.add(lamp(R * 0.4).move(0, 0, 1.095));
  m.add(lying.move(tx, ty, -0.25));
  for (const [z, w] of [[0.38, 0.16], [0.08, 0.1]]) {
    // Yellow labels on the flat that looks up and to the right.
    m.add(box(w, 0.09, 0.02, S.accent).rot(0, 90).move(R * 0.966, 0, 0).rot(0, 0, 15).move(tx, ty, z));
    m.add(box(w, 0.09, 0.02, S.accent).rot(0, -90).move(-R * 0.966, 0, 0).rot(0, 0, -15).move(tx, ty, z));
  }
  for (const z of [0.0, 0.62]) m.add(extrude([[z - 0.09, 0], [z + 0.09, 0], [z + 0.07, 0.22], [z - 0.07, 0.22]], tx - 0.28, tx + 0.28, NAVY));

  // Two columns at the back, joined over the top.
  const [bx, rx, cz] = [-0.09, 0.545, -0.54];
  m.add(column(1.16, 0.28).move(bx, 0, cz), column(1.16, 0.28).move(rx, 0, cz));
  m.add(pipe([[bx, 1.17, cz], [bx, 1.36, cz], [rx, 1.36, cz], [rx, 1.165, cz]], 0.055, TEAL, { bend: 0.15, start: C.hullMid, flange: C.hullMid }));
  m.add(collar([(bx + rx) / 2, 1.36, cz], [1, 0, 0], 0.062, 0.03, C.hullDark));

  // Small round tank in front.
  const [sx, sz] = [0.38, 0.36];
  const r = 0.38;
  const small = turned(
    [
      [r * 1.06, 0, NAVY], [r * 1.06, 0.12, C.hullDark], [r, 0.14, C.hullDark], [r * 0.98, 0.17, C.hull], [r * 0.98, 0.38, WHITE], [r * 0.93, 0.44, WHITE],
      [r * 0.7, 0.52, C.hullDark], [r * 0.62, 0.52, C.hullDark], [r * 0.6, 0.56, C.hullDark], [0, 0.56, TEAL],
    ],
    12,
  );
  small.add(lamp(r * 0.38).rot(-90).move(0, 0.555, 0));
  small.add(around(box(0.13, 0.17, 0.04, C.hullDark), 15, r * 0.945, 0.28), around(box(0.07, 0.11, 0.05, S.cyan, true), 15, r * 0.945, 0.28));
  m.add(small.move(sx, 0, sz));

  // Pipes: lying tank to the compressor, to the small tank, and small tank to the right column.
  m.add(turned([[0.13, 0, C.hullDark], [0.13, 0.05, C.hullMid], [0.09, 0.07, C.hullMid], [0, 0.07, C.hullMid]], 10).move(tx, ty + R - 0.025, 0.28));
  m.add(pipe([[tx, 0.74, 0.28], [tx, 1.0, 0.28], [tx, 1.0, -0.6], [tx, 0.4, -0.6]], 0.055, TEAL, { bend: 0.14, flange: C.hullDark }));
  m.add(pipe([[tx + 0.26, 0.4, 0.48], [-0.12, 0.4, 0.7], [-0.1, 0.22, 0.74], [0.12, 0.22, 0.58]], 0.045, TEAL, { bend: 0.09, start: C.hullDark, flange: C.hullDark }));
  m.add(pipe([[sx + 0.06, 0.36, sz - 0.3], [rx, 0.44, cz + 0.24]], 0.045, TEAL, { start: C.hullDark, flange: C.hullDark }));
  m.add(pipe([[bx - 0.2, 0.42, cz + 0.14], [tx + 0.2, 0.42, -0.1]], 0.045, TEAL, { start: C.hullDark, flange: C.hullDark }));
  // Compressor in the far corner.
  const comp = block(0.44, 0.4, 0.42, C.hullMid, { chamfer: 0.05, bevel: 0.04, top: C.hull });
  face(comp, '-z', (b) => slots(b, 4, 0.28, 0.03, 0, 0.21, 0.205, 0.065, false));
  face(comp, '-x', (b) => slots(b, 4, 0.26, 0.03, 0, 0.21, 0.215, 0.065, false));
  m.add(comp.move(-0.63, 0, -0.62), block(0.47, 0.08, 0.45, NAVY, { bevel: 0.01 }).move(-0.63, 0, -0.62));
  return m;
}

// --- Combustion generator --------------------------------------------------------------------------

function combustionGenerator(): Model {
  const m = new Model();
  const [ax, ay] = [-0.36, 0.53];
  const at = (deg: number, r: number, z: number): V3 => [ax + Math.cos((deg * Math.PI) / 180) * r, ay + Math.sin((deg * Math.PI) / 180) * r, z];
  const along = (p: [number, number, Color][], segs: number): Model => turned(p, segs).rot(90).move(ax, ay, 0);

  // Skid and cradle.
  m.add(block(0.98, 0.09, 1.7, C.hullDark, { chamfer: 0.03, bevel: 0.02, top: C.hullMid }).move(-0.37, 0, 0));
  m.add(extrude([[-0.6, 0.07], [0.62, 0.07], [0.62, 0.42], [-0.6, 0.42]], ax - 0.3, ax + 0.3, C.steelDark));
  for (const z of [0.7, -0.5]) m.add(block(0.86, 0.24, 0.16, C.hullMid, { chamfer: 0.02, bevel: 0.05 }).move(ax, 0.07, z));

  // Front ring with the fan, core and back ring.
  const R = 0.46;
  m.add(along([
    [0.3, 0.44, C.hullMid], [R - 0.05, 0.44, C.hull], [R, 0.49, C.hull], [R, 0.74, WHITE], [R - 0.035, 0.83, WHITE], [R - 0.1, 0.84, C.hullDark], [R - 0.12, 0.7, C.black], [0, 0.66, C.black],
  ], 16));
  for (let i = 0; i < 12; i++) m.add(bar(at(i * 30, 0.08, 0.72), at(i * 30 + 14, R - 0.115, 0.73), 0.035, 0.012, C.hull, at(i * 30 + 90, 0.6, 0.9)));
  m.add(along([[0.13, 0.66, C.hullMid], [0.12, 0.79, WHITE], [0.07, 0.83, WHITE], [0, 0.835, WHITE]], 10));
  m.add(along([[0.28, -0.5, C.black], [0.28, 0.5, C.black]], 10));
  const B = 0.5;
  m.add(along([
    [0, -0.78, C.hullDark], [0.2, -0.78, C.hullDark], [0.24, -0.72, C.hullMid], [0.36, -0.68, C.hullMid], [0.42, -0.58, C.hullMid], [B - 0.03, -0.54, C.hull], [B, -0.5, C.hull],
    [B, -0.3, WHITE], [B - 0.03, -0.27, C.hullDark], [B - 0.1, -0.27, C.steelDark], [B - 0.12, -0.31, C.steelDark], [0.2, -0.31, C.steelDark],
  ], 18));

  // Copper coils between the rings.
  for (let i = 0; i < 8; i++) {
    const a = -9 + i * 27;
    const [x, y] = at(a, 0.33, 0);
    const c = i % 2 ? S.copper : shade(S.copperDark, 1.15);
    m.add(turned([[0.058, -0.33, C.steel], [0.058, -0.23, C.steelDark], [0.072, -0.225, c], [0.072, 0.26, C.steelDark], [0.058, 0.265, C.steel], [0.058, 0.46, C.steel]], 6).rot(90).move(x, y, 0));
  }
  // Orange pipes bent round the coils, and one over to the exhaust box.
  const hoop = (z: number, from: number, to: number): V3[] => Array.from({ length: 11 }, (_, i) => at(from + ((to - from) * i) / 10, 0.435, z));
  m.add(tube(hoop(0.2, -18, 198), 0.032, 6, S.accent));
  m.add(tube(bend([at(112, 0.435, 0.47), at(112, 0.435, 0.02), at(112, 0.3, -0.04)], 0.05), 0.03, 6, C.wireOrange));
  m.add(pipe([[ax + 0.2, 0.8, -0.62], [ax + 0.2, 1.02, -0.62], [0.45, 1.02, -0.68], [0.45, 0.7, -0.68]], 0.036, C.wireOrange, { bend: 0.14 }));

  // Side plate with a name plate.
  const plate = extrude([[-0.26, 0.08], [0.42, 0.08], [0.42, 0.42], [0.36, 0.48], [-0.26, 0.48]], 0.03, 0.12, C.hullMid);
  face(plate, '+x', (b) => b.add(chip(0.16, 0.07, 0.02, 0.04, 0.38, 0.122, C.hull), chip(0.05, 0.05, 0.02, -0.16, 0.36, 0.122, S.accent)));
  m.add(plate);

  // Red elbow from the front ring to the ground.
  m.add(pipe([[ax + 0.38, 0.34, 0.62], [0.27, 0.34, 0.66], [0.27, 0, 0.66]], 0.078, C.wireRed, { bend: 0.15, flange: C.rockPale }));
  m.add(collar([ax + 0.46, 0.34, 0.63], [1, 0, 0.06], 0.115, 0.08, S.copperDark));

  // Exhaust box with two stacks.
  const box1 = block(0.5, 0.72, 0.62, C.hullMid, { chamfer: 0.03, bevel: 0.03, top: C.hull });
  face(box1, '+x', (b) => {
    recess(b, 0.25, [-0.14, 0.4, 0.2, 0.62], 0.03, S.copperDark);
    b.add(chip(0.12, 0.14, 0.02, -0.05, 0.51, 0.226, C.wireRed), chip(0.09, 0.12, 0.02, 0.1, 0.51, 0.226, S.fire, true));
    recess(b, 0.25, [-0.12, 0.08, 0.2, 0.34], 0.04, C.black);
    slots(b, 4, 0.03, 0.26, 0.04, 0.2, 0.225, 0.075, true, C.steel);
  });
  face(box1, '-z', (b) => {
    recess(b, 0.31, [-0.17, 0.2, 0.17, 0.56], 0.03, C.black);
    slots(b, 5, 0.32, 0.03, 0, 0.38, 0.29, 0.07, false, C.steel);
  });
  m.add(box1.move(0.6, 0, -0.52));
  const stack = (x: number, z: number, h: number, r: number, kick: number): void => {
    const top: V3 = [x + kick * 0.7, 0.7 + h, z - kick * 0.7];
    const bent = bend([[x, 0.68, z], [x, 0.7 + h * 0.62, z], top], 0.1);
    const lip = mul(norm(sub(top, bent[bent.length - 2])), 0.012);
    m.add(tube(bent, r, 10, C.hull), tube([sub(top, lip), add(top, lip)], r * 0.74, 10, C.black));
    m.add(collar([x, 0.7 + h * 0.2, z], [0, 1, 0], r * 1.28, h * 0.4, C.hullMid, 10));
  };
  stack(0.7, -0.52, 0.62, 0.078, 0.14);
  stack(0.44, -0.4, 0.42, 0.062, 0.07);
  m.add(turned([[0.05, 0.71, C.steelDark], [0.05, 0.76, C.black], [0, 0.76, C.black]], 8).move(0.56, 0, -0.28));

  // Pump box in front of it, sloping.
  const pump = extrude([[-0.22, 0], [0.12, 0], [0.12, 0.34], [0.04, 0.46], [-0.22, 0.46]], 0.38, 0.8, C.hullMid);
  face(pump, '+x', (b) => {
    recess(b, 0.8, [-0.06, 0.08, 0.12, 0.36], 0.03, C.black);
    b.add(chip(0.05, 0.24, 0.02, 0.03, 0.22, 0.778, NAVY));
  });
  m.add(pump, box(0.2, 0.03, 0.12, C.steelDark).move(0.6, 0.465, -0.09));

  // Small control box with the burner window.
  const ctl = block(0.34, 0.5, 0.4, C.hullMid, { chamfer: 0.04, bevel: 0.06, top: C.hull });
  face(ctl, '+x', (b) => {
    recess(b, 0.17, [-0.11, 0.12, 0.11, 0.36], 0.03, S.copperDark, { wall: C.wireRed });
    b.add(wheel(0.075, 0.03, 8, S.fire).move(0, 0.24, 0.15), chip(0.18, 0.035, 0.03, 0, 0.09, 0.172, C.wireRed));
  });
  face(ctl, '+z', (b) => b.add(trim(0.22, 0.2, 0.025, 0.02, C.hull).move(0, 0.26, 0.2), chip(0.14, 0.03, 0.02, 0, 0.3, 0.2, S.fire, true), chip(0.14, 0.03, 0.02, 0, 0.23, 0.2, C.black)));
  for (const [x, z] of [[-0.04, -0.07], [-0.04, 0.07], [0.07, 0]]) ctl.add(turned([[0.042, 0.49, C.black], [0.042, 0.515, S.accent], [0.03, 0.525, S.accent], [0, 0.525, S.accent]], 8).move(x, 0, z));
  for (const t of ctl.tris) if (t.color === S.fire) t.glow = true;
  m.add(ctl.move(0.62, 0, 0.42));
  m.add(pipe([[0.27, 0.1, 0.62], [0.5, 0.1, 0.5]], 0.035, C.steelDark));
  return m;
}

const group = 'Production';

export const INDUSTRY: CatalogEntry[] = [
  { name: 'recycler', folder: 'buildings', group, recipe: recycler, sheet: [250, 350, 0.75] },
  { name: 'fabricator', folder: 'buildings', group, recipe: fabricator, sheet: [785, 340, 0.72] },
  { name: 'smelter', folder: 'buildings', group, recipe: smelter, sheet: [992, 345, 0.72] },
  { name: 'o2-generator', folder: 'buildings', group, recipe: o2Generator, sheet: [1202, 345, 0.72] },
  { name: 'combustion-generator', folder: 'buildings', group, recipe: combustionGenerator, sheet: [855, 545, 0.72] },
];
