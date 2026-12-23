/** Power and drone buildings: power node, battery, solar panels, charger and drone hub. */
import type { CatalogEntry } from './entry';
import { type Color, type LathePoint, Model, type V3, bar, box, lathe, rng, shade, tube } from './geom';
import { S, antenna, block, hazard, octagon, prism, trim } from './kit';
import { C, vary } from './palette';

/** Blue-grey of plinths, roof edges and recesses. */
const NAVY: Color = [0.32, 0.37, 0.49];
const NAVY_DARK: Color = [0.2, 0.24, 0.33];
const WHITE: Color = [0.86, 0.87, 0.92];
const WINDOW: Color = [0.42, 0.62, 0.74];
const ASPHALT: Color = [0.42, 0.43, 0.48];

type Outline = [number, number][];

/** Outline of a rectangle with cut corners; `front` cuts those towards +Z, `back` those towards -Z. */
function rect(x0: number, x1: number, z0: number, z1: number, front: number, back = front): Outline {
  return [
    [x1 - front, z1], [x1, z1 - front], [x1, z0 + back], [x1 - back, z0],
    [x0 + back, z0], [x0, z0 + back], [x0, z1 - front], [x0 + front, z1],
  ];
}

const at = ([x, z]: [number, number], y: number): V3 => [x, y, z];

/** An upright ring between two outlines with the same number of points. */
function rim(outer: Outline, inner: Outline, y0: number, y1: number, color: Color, top: Color = shade(color, 1.15)): Model {
  const m = new Model();
  const n = outer.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    m.poly([at(outer[i], y0), at(outer[j], y0), at(outer[j], y1), at(outer[i], y1)], color);
    m.poly([at(inner[j], y0), at(inner[i], y0), at(inner[i], y1), at(inner[j], y1)], color);
    m.poly([at(outer[i], y1), at(outer[j], y1), at(inner[j], y1), at(inner[i], y1)], top);
  }
  return m;
}

interface Row {
  y: number;
  /** Z of the front and of the back at this height. */
  front: number;
  back: number;
}

/** A side profile, given as rows from bottom to top, pulled out from x0 to x1. */
function profile(rows: Row[], x0: number, x1: number, color: Color, front: Color = color, glow = false): Model {
  const m = new Model();
  for (let i = 0; i + 1 < rows.length; i++) {
    const [p, q] = [rows[i], rows[i + 1]];
    m.poly([[x0, p.y, p.front], [x1, p.y, p.front], [x1, q.y, q.front], [x0, q.y, q.front]], front, glow);
    m.poly([[x1, p.y, p.back], [x0, p.y, p.back], [x0, q.y, q.back], [x1, q.y, q.back]], color, glow);
    m.poly([[x1, p.y, p.front], [x1, p.y, p.back], [x1, q.y, q.back], [x1, q.y, q.front]], color, glow);
    m.poly([[x0, p.y, p.back], [x0, p.y, p.front], [x0, q.y, q.front], [x0, q.y, q.back]], color, glow);
  }
  const [a, b] = [rows[0], rows[rows.length - 1]];
  m.poly([[x0, b.y, b.front], [x1, b.y, b.front], [x1, b.y, b.back], [x0, b.y, b.back]], color, glow);
  m.poly([[x0, a.y, a.back], [x1, a.y, a.back], [x1, a.y, a.front], [x0, a.y, a.front]], color, glow);
  return m;
}

/** The same part on all four sides (built for the +Z side). */
function around(part: Model): Model {
  return new Model().add(...[0, 90, 180, 270].map((a) => part.clone().rot(0, a, 0)));
}

/** A ring lying flat, six-sided in section. */
function torus(r: number, t: number, y: number, segs: number, color: Color, glow = false): Model {
  const pts: LathePoint[] = Array.from({ length: 7 }, (_, i) => {
    const a = ((i - 1.5) / 6) * Math.PI * 2;
    return { r: r + Math.cos(a) * t, y: y + Math.sin(a) * t, color, glow };
  });
  return lathe(pts, segs);
}

/** A glowing zigzag spark through the points. */
function spark(path: V3[], t: number): Model {
  const m = new Model();
  for (let i = 0; i + 1 < path.length; i++) m.add(bar(path[i], path[i + 1], t, t, S.cyan, [0, 1, 0], true));
  return m;
}

function glowing(m: Model): Model {
  for (const t of m.tris) t.glow = true;
  return m;
}

/** An upright cylinder with a bevelled top edge. */
function drum(r: number, y0: number, y1: number, segs: number, color: Color, top: Color = color): Model {
  const c = Math.min(r * 0.25, (y1 - y0) * 0.4);
  return lathe(
    [{ r: 0, y: y0, color }, { r, y: y0, color }, { r, y: y1 - c, color: shade(color, 1.1) }, { r: r - c, y: y1, color: top }, { r: 0, y: y1, color: top }],
    segs,
  );
}

function powerNode(): Model {
  const m = new Model();
  // The lattice tower.
  const tower = new Model();
  tower.add(block(0.54, 0.1, 0.54, C.hullDark, { top: C.steel }));
  const [y0, y1, r0, r1] = [0.09, 0.52, 0.19, 0.125];
  const foot = (x: number, z: number): V3 => [x * r0, y0, z * r0];
  const head = (x: number, z: number): V3 => [x * r1, y1, z * r1];
  for (const x of [-1, 1]) for (const z of [-1, 1]) tower.add(bar(foot(x, z), head(x, z), 0.06, 0.06, C.hullDark, [0, 0, 1]));
  tower.add(
    around(
      new Model().add(
        bar(foot(-1, 1), head(1, 1), 0.026, 0.018, C.steel, [0, 0, 1]),
        bar(foot(1, 1), head(-1, 1), 0.026, 0.03, C.steelDark, [0, 0, 1]),
      ),
    ),
    block(0.4, 0.1, 0.4, C.hullDark, { chamfer: 0.05, top: C.hullMid }).move(0, y1 - 0.01, 0),
  );
  // Insulator stack: a pale core with glowing rings, and a rounded tip.
  tower.add(
    lathe(
      [
        { r: 0.13, y: 0.6, color: NAVY }, { r: 0.11, y: 0.645, color: [0.3, 0.5, 0.63] }, { r: 0.11, y: 0.965, color: C.hullMid },
        { r: 0.05, y: 1.0, color: S.copper }, { r: 0.045, y: 1.05, color: C.steel }, { r: 0.056, y: 1.08, color: C.hull },
        { r: 0.056, y: 1.13, color: WHITE }, { r: 0.033, y: 1.17, color: WHITE }, { r: 0, y: 1.18, color: WHITE },
      ],
      12,
    ),
  );
  for (let i = 0; i < 4; i++) tower.add(torus(0.137, 0.021, 0.675 + i * 0.087, 16, S.cyan, true));
  m.add(tower.move(-0.16, 0, -0.12));
  // The transformer, with fins on the front and yellow breakers on the side.
  const [w, h, d] = [0.32, 0.42, 0.5];
  const t = new Model();
  t.add(block(w + 0.02, 0.08, d + 0.02, C.hullDark, { bevel: 0.015 }), block(w, h - 0.05, d, C.hullMid, { top: C.hull, bevel: 0.025 }).move(0, 0.05, 0));
  for (const s of [-1, 1])
    for (let i = 0; i < 4; i++) t.add(box(0.024, 0.22, 0.02, NAVY_DARK).move(-0.09 + i * 0.06, 0.24, s * (d / 2 + 0.002)));
  for (const s of [-1, 1])
    for (let i = 0; i < 6; i++) {
      const on = i > 2;
      t.add(box(on ? 0.036 : 0.02, 0.23, 0.036, on ? S.accent : NAVY_DARK).move(s * (w / 2 + (on ? 0.002 : 0)), 0.24, 0.17 - i * 0.066));
    }
  t.add(drum(0.075, h - 0.01, h + 0.035, 10, C.hullDark, C.steel).move(-0.02, 0, 0.12), drum(0.024, h + 0.02, h + 0.14, 6, C.hull, WHITE).move(-0.02, 0, 0.12));
  t.add(
    drum(0.07, h - 0.01, h + 0.03, 10, C.hull, WHITE).move(0.03, 0, -0.11),
    drum(0.04, h + 0.02, h + 0.08, 8, S.accent).move(0.03, 0, -0.11),
    drum(0.045, h + 0.07, h + 0.11, 8, NAVY, C.hullMid).move(0.03, 0, -0.11),
    drum(0.025, h + 0.1, h + 0.15, 6, S.copper).move(0.03, 0, -0.11),
  );
  m.add(t.move(0.26, 0, 0.15));
  // The cable between them, and sparks jumping off the rings.
  m.add(tube([[-0.03, 0.85, -0.1], [0.08, 0.86, -0.07], [0.19, 0.8, -0.02], [0.27, 0.68, 0.03], [0.29, 0.55, 0.04]], 0.014, 5, NAVY));
  m.add(
    spark([[-0.26, 0.94, -0.03], [-0.31, 1.03, 0.01], [-0.38, 1.0, 0.07], [-0.32, 0.93, 0.03], [-0.4, 0.86, 0.09], [-0.37, 0.78, 0.07]], 0.016),
    spark([[-0.05, 0.93, -0.2], [0.02, 1.05, -0.25], [0.0, 0.95, -0.24], [0.09, 0.99, -0.31], [0.06, 0.88, -0.29]], 0.016),
    spark([[-0.24, 0.76, -0.23], [-0.27, 0.84, -0.27], [-0.3, 0.76, -0.29], [-0.36, 0.82, -0.34], [-0.36, 0.73, -0.34]], 0.014),
  );
  return m;
}

function battery(): Model {
  const m = new Model();
  const H = 0.93;
  m.add(block(0.72, H - 0.02, 0.72, NAVY, { chamfer: 0.1, bevel: 0.05, top: C.hullDark }));
  // Corner pillars: a dark foot, a pale casing and a rounded head, with a dark groove between.
  const p = 0.29;
  const q = 0.43 - p / 2;
  const R = p / 2 / Math.cos(Math.PI / 8);
  const head = lathe(
    [
      { r: 0, y: 0.72, color: WHITE }, { r: R, y: 0.72, color: WHITE }, { r: R, y: 0.86, color: WHITE }, { r: R * 0.88, y: 0.915, color: WHITE },
      { r: R * 0.6, y: 0.945, color: WHITE }, { r: 0, y: 0.95, color: WHITE },
    ],
    8, 22.5, 382.5,
  );
  for (const x of [-1, 1])
    for (const z of [-1, 1])
      m.add(
        block(p, 0.15, p, C.hullDark, { chamfer: 0.085, bevel: 0.015 }).move(x * q, 0, z * q),
        block(p - 0.045, 0.7, p - 0.045, NAVY_DARK, { chamfer: 0.075, bevel: 0 }).move(x * q, 0.1, z * q),
        block(p - 0.02, 0.53, p - 0.02, WHITE, { chamfer: 0.08, bevel: 0.012 }).move(x * q, 0.17, z * q),
        head.clone().move(x * q, 0, z * q),
      );
  // One side: a dark window with level bars, and a yellow plate at the foot.
  const side = new Model();
  side.add(
    box(0.3, 0.15, 0.06, C.hullDark).move(0, 0.075, 0.36),
    box(0.22, 0.56, 0.03, NAVY_DARK).move(0, 0.47, 0.365),
    box(0.16, 0.026, 0.03, S.accent).move(0, 0.725, 0.375),
    trim(0.18, 0.1, 0.02, 0.03, S.accent).move(0, 0.08, 0.392),
    hazard(0.14, 0.06, 3, 0.02).move(0, 0.08, 0.392),
  );
  for (let i = 0; i < 6; i++) side.add(box(0.16, 0.046, 0.03, S.cyan, true).move(0, 0.255 + i * 0.079, 0.377));
  m.add(around(side));
  // The cap.
  m.add(
    block(0.36, 0.05, 0.36, S.accent, { chamfer: 0.05, bevel: 0.015 }).move(0, H - 0.03, 0),
    block(0.32, 0.05, 0.32, C.hullMid, { chamfer: 0.045, bevel: 0.02 }).move(0, H - 0.01, 0),
    block(0.2, 0.03, 0.2, NAVY, { chamfer: 0.03, bevel: 0.01, top: C.steel }).move(0, H + 0.025, 0),
    box(0.08, 0.02, 0.03, S.accent).move(0, H + 0.053, 0.05),
  );
  return m;
}

/** A solar panel facing +Z, middle at the origin: a pale frame, blue cells and ribs on the back. */
function panel(w: number, h: number, nx: number, ny: number, seed: number): Model {
  const rand = rng(seed);
  const m = new Model();
  const f = 0.022;
  m.add(box(w - 0.02, h - 0.02, 0.026, C.solarLine), trim(w, h, f, 0.046, WHITE));
  const [cw, ch, z, gap] = [(w - 2 * f) / nx, (h - 2 * f) / ny, 0.02, 0.0045];
  for (let i = 0; i < nx; i++)
    for (let j = 0; j < ny; j++) {
      const [x, y] = [-w / 2 + f + i * cw, -h / 2 + f + j * ch];
      m.poly([[x + gap, y + gap, z], [x + cw - gap, y + gap, z], [x + cw - gap, y + ch - gap, z], [x + gap, y + ch - gap, z]], vary(C.solar, rand, 0.07));
    }
  // The back: dark sheet and two ribs.
  m.add(box(w - 2 * f - 0.01, h - 2 * f - 0.01, 0.02, NAVY).move(0, 0, -0.012));
  for (const s of [-1, 1]) m.add(box(0.03, h - 0.1, 0.03, C.steel).move(s * w * 0.27, 0, -0.03));
  return m;
}

function solarPanel(): Model {
  const m = new Model();
  const [w, h, tilt, y] = [0.82, 0.8, -52, 0.7];
  const top = new Model();
  for (const x of [-1, 1]) {
    for (const s of [-1, 1]) top.add(panel(w, h, 6, 4, 40 + x + 2 * s).move(x * (w / 2 + 0.04), s * (h / 2 + 0.008), 0));
    top.add(box(0.05, 2 * h - 0.1, 0.04, C.steelDark).move(x * 0.42, 0, -0.062));
  }
  // Cross beams on the back and the pivot between the halves.
  for (const s of [-1, 1]) top.add(box(1.4, 0.05, 0.05, C.steel).move(0, s * 0.3, -0.095));
  top.add(
    box(0.14, 0.72, 0.05, C.hullMid).move(0, 0, -0.1),
    box(0.06, 0.2, 0.1, C.hull).move(0, 0, -0.03),
    box(0.5, 0.1, 0.1, C.hullDark).move(0, 0, -0.15),
    box(0.04, 0.05, 0.03, S.accent).move(0, 0, 0.025),
  );
  m.add(top.rot(tilt).move(0, y, 0.02));
  // The stand: a slab, a sturdy post and a strut to the lower edge.
  m.add(
    block(0.8, 0.07, 0.8, C.hullDark, { chamfer: 0.12, bevel: 0.02, top: C.steelDark }).move(0, 0, 0.06),
    block(0.5, 0.06, 0.44, C.hullMid, { chamfer: 0.08, bevel: 0.025, top: C.hull }).move(0, 0.06, -0.08),
    bar([0, 0.1, -0.12], [0, 0.6, -0.1], 0.15, 0.13, C.hull, [0, 0, 1]),
    box(0.19, 0.06, 0.17, S.accent).move(0, 0.2, -0.116),
  );
  for (const s of [-1, 1]) {
    m.add(bar([s * 0.17, 0.1, -0.24], [s * 0.17, 0.61, -0.1], 0.05, 0.05, C.steel), box(0.09, 0.08, 0.1, S.accent).move(s * 0.17, 0.14, -0.23));
    m.add(box(0.1, 0.02, 0.1, S.accent).move(s * 0.27, 0.068, 0.35));
  }
  return m;
}

function solarPanel2(): Model {
  const m = new Model();
  const [w, h, tilt, y] = [0.76, 0.74, -50, 0.86];
  const top = new Model();
  for (const x of [-1, 1])
    for (const s of [-1, 1]) {
      const [cx, cy] = [x * 0.48, s * 0.47];
      top.add(panel(w, h, 6, 5, 60 + x + 2 * s).move(cx, cy, 0.0));
      top.add(
        bar([0, 0, -0.1], [cx, cy, -0.075], 0.06, 0.05, C.hull, [0, 0, 1]),
        box(0.13, 0.13, 0.05, C.hullMid).move(cx, cy, -0.06),
        // The joint that shows in the gap between the panels.
        box(0.09, 0.09, 0.07, S.accent).move(x * 0.17, s * 0.167, -0.09),
      );
    }
  for (const s of [-1, 1]) {
    top.add(box(0.4, 0.05, 0.05, C.hull).move(s * 0.26, 0, -0.03), drum(0.05, -0.07, 0.02, 8, C.hullMid, WHITE).rot(90).move(s * 0.46, 0, 0));
    top.add(box(0.05, 0.3, 0.05, C.hull).move(0, s * 0.2, -0.03), drum(0.05, -0.07, 0.02, 8, C.hullMid, WHITE).rot(90).move(0, s * 0.4, 0));
  }
  // The hub: a drum with a bright dome, in front of the panels.
  const hub = lathe(
    [
      { r: 0, y: -0.2, color: C.hullDark }, { r: 0.1, y: -0.2, color: C.hullDark }, { r: 0.155, y: -0.13, color: C.hullMid },
      { r: 0.155, y: 0.03, color: WHITE }, { r: 0.13, y: 0.065, color: C.hull }, { r: 0.095, y: 0.065, color: NAVY },
      { r: 0.085, y: 0.045, color: WHITE }, { r: 0.075, y: 0.085, color: WHITE }, { r: 0.04, y: 0.115, color: WHITE }, { r: 0, y: 0.122, color: WHITE },
    ],
    12,
  );
  top.add(hub.rot(90));
  m.add(top.rot(tilt).move(0, y, 0.02));
  // The mast with its yoke, on a stepped round base.
  m.add(
    prism(octagon(0.46), 0, 0.1, C.hullMid, C.hull),
    prism(octagon(0.43), 0.09, 0.13, NAVY, C.hullDark),
    lathe(
      [
        { r: 0.34, y: 0.12, color: C.hull }, { r: 0.34, y: 0.16, color: WHITE }, { r: 0.29, y: 0.19, color: C.hullDark }, { r: 0.21, y: 0.19, color: C.hullMid },
        { r: 0.17, y: 0.27, color: C.steel }, { r: 0.09, y: 0.31, color: C.hull }, { r: 0.075, y: 0.7, color: C.hull }, { r: 0, y: 0.7, color: C.hull },
      ],
      16,
    ),
    drum(0.105, 0.42, 0.48, 12, S.accent),
  );
  for (const s of [-1, 1])
    m.add(bar([s * 0.13, 0.22, -0.02], [s * 0.18, 0.62, -0.08], 0.05, 0.05, C.steel, [0, 0, 1]), bar([s * 0.18, 0.6, -0.08], [s * 0.08, 0.74, -0.09], 0.05, 0.05, C.steel, [0, 0, 1]));
  // Yellow marks and dark insets round the foot.
  for (let i = 0; i < 8; i++) {
    const part = i % 2 === 0 ? box(0.2, 0.05, 0.03, NAVY).move(0, 0.05, 0.452) : new Model().add(...[-1, 1].map((s) => box(0.04, 0.075, 0.03, S.accent).move(s * 0.13, 0.05, 0.452)));
    m.add(part.rot(0, i * 45, 0));
  }
  return m;
}

/** The dark block under a charger's step. */
const foot = (z: number): Model => box(0.21, 0.09, 0.1, C.hullDark).move(0, 0.045, z - 0.07);

function charger(): Model {
  const m = new Model();
  // The pad.
  m.add(
    prism(rect(-0.42, 0.42, -0.44, 0.42, 0.2, 0.08), 0, 0.07, NAVY, C.hullDark),
    prism(rect(-0.39, 0.39, -0.4, 0.39, 0.18, 0.08), 0.06, 0.12, C.hullDark, C.hullMid),
    prism(rect(-0.28, 0.28, -0.17, 0.33, 0.07), 0.11, 0.135, NAVY, NAVY),
    glowing(trim(0.44, 0.4, 0.035, 0.02, S.cyan)).rot(-90).move(0, 0.137, 0.08),
    box(0.33, 0.02, 0.29, [0.3, 0.55, 0.66]).move(0, 0.13, 0.08),
  );
  // Yellow steps on the open sides.
  const step = (z: number): Model =>
    profile([{ y: 0, front: z, back: z - 0.14 }, { y: 0.05, front: z, back: z - 0.14 }, { y: 0.145, front: z - 0.07, back: z - 0.14 }], -0.085, 0.085, S.accent);
  m.add(step(0.45), foot(0.45));
  m.add(new Model().add(step(0.45), foot(0.45)).rot(0, 90, 0).move(0, 0, 0.08));
  // The back pillar: two pale cheeks with a dark, curved face between them.
  const curve: Row[] = [
    { y: 0.06, front: -0.02, back: -0.43 }, { y: 0.17, front: -0.06, back: -0.43 }, { y: 0.27, front: -0.16, back: -0.43 },
    { y: 0.4, front: -0.21, back: -0.43 }, { y: 0.56, front: -0.2, back: -0.43 }, { y: 0.67, front: -0.11, back: -0.43 },
    { y: 0.86, front: -0.11, back: -0.43 }, { y: 0.97, front: -0.18, back: -0.41 }, { y: 1.0, front: -0.26, back: -0.36 },
  ];
  const inset = (by: number, from = 0, to = curve.length): Row[] => curve.slice(from, to).map((r) => ({ y: r.y - (r.y > 0.9 ? 0.02 : 0), front: r.front - by, back: r.back + 0.02 }));
  m.add(profile(curve, -0.31, -0.22, WHITE), profile(curve, 0.22, 0.31, WHITE), profile(inset(0.045), -0.225, 0.225, NAVY));
  // Light strips along the inner edges, a screen at the head and one in the back rest.
  const strip = (from: number, to: number): Row[] => inset(0.033, from, to).map(({ y, front }) => ({ y, front, back: front - 0.04 }));
  for (const s of [-1, 1]) {
    const x = s * 0.195;
    m.add(profile(strip(5, 8), x - 0.02, x + 0.02, S.cyan, S.cyan, true));
    m.add(profile(strip(2, 5), x - 0.012, x + 0.012, S.cyan, S.cyan, true));
  }
  m.add(
    box(0.27, 0.14, 0.03, NAVY_DARK).move(0, 0.77, -0.158),
    box(0.1, 0.02, 0.03, S.cyan, true).move(0, 0.79, -0.15),
    box(0.06, 0.02, 0.03, S.cyan, true).move(-0.02, 0.75, -0.15),
    box(0.26, 0.19, 0.03, [0.16, 0.35, 0.42]).move(0, 0.47, -0.245),
    box(0.075, 0.12, 0.03, S.cyan, true).move(0, 0.47, -0.237),
  );
  // Outer cheeks: a yellow lamp, a dark slot and an orange button.
  for (const s of [-1, 1])
    m.add(
      box(0.02, 0.05, 0.08, S.accent).move(s * 0.31, 0.76, -0.28),
      box(0.02, 0.15, 0.035, NAVY_DARK).move(s * 0.31, 0.56, -0.31),
      box(0.02, 0.3, 0.02, C.hullMid).move(s * 0.31, 0.47, -0.37),
      drum(0.04, 0, 0.02, 8, C.wireRed, C.wireOrange).rot(0, 0, -90 * s).move(s * 0.305, 0.38, -0.3),
    );
  // The back: a dark service panel with fins and a yellow stripe.
  m.add(box(0.34, 0.5, 0.03, NAVY_DARK).move(0, 0.55, -0.41), box(0.4, 0.05, 0.03, S.accent).move(0, 0.2, -0.41));
  for (let i = 0; i < 5; i++) m.add(box(0.3, 0.03, 0.03, C.steel).move(0, 0.37 + i * 0.09, -0.418));
  // The side screen on its post.
  const post = new Model().add(
    block(0.15, 0.32, 0.1, NAVY, { chamfer: 0.02, bevel: 0.01 }),
    new Model()
      .add(block(0.21, 0.25, 0.07, C.hullDark, { chamfer: 0.02, bevel: 0.03, top: C.hullMid }), box(0.16, 0.18, 0.02, NAVY_DARK).move(0, 0.125, 0.032), box(0.115, 0.13, 0.02, S.cyan, true).move(0, 0.125, 0.036))
      .rot(-10)
      .move(0, 0.29, 0.02),
  );
  m.add(post.rot(0, 14, 0).move(-0.32, 0, 0.13));
  // The low rail between the screen and the pillar.
  m.add(block(0.08, 0.07, 0.2, WHITE, { bevel: 0.025 }).move(-0.33, 0.11, -0.06));
  return m;
}

/** A dish opening towards +Y, standing on the origin, with its feed. */
function dish(r: number, segs: number): Model {
  const d = r * 0.38;
  return new Model().add(
    lathe(
      [
        { r: 0, y: -0.02, color: C.hullMid }, { r: r * 0.55, y: d * 0.25, color: C.hull }, { r, y: d, color: WHITE },
        { r: r * 0.9, y: d + 0.008, color: C.hull }, { r: r * 0.5, y: d * 0.45, color: shade(C.hull, 0.93) }, { r: 0, y: d * 0.2, color: C.hull },
      ],
      segs,
    ),
    bar([0, 0, 0], [0, r * 0.95, 0], 0.018, 0.018, NAVY),
    box(0.04, 0.04, 0.04, NAVY).move(0, r * 0.95, 0),
  );
}

/** A yellow pipe out of the wall at height 0.33 and down to the ground, on a wall facing +Z. */
const buttress = (x: number, z: number): Model =>
  tube([[x, 0.33, z - 0.04], [x, 0.33, z + 0.045], [x, 0.28, z + 0.085], [x, 0, z + 0.085]], 0.034, 6, S.accent);

function droneHub(): Model {
  const m = new Model();
  const [x1, z0, z1, h] = [0.7, -0.79, 0.32, 0.74];
  // The bay: half its width, its height, where its back wall is, and the cut of its upper corners.
  const [bx, by, bz, cut] = [0.4, 0.53, -0.4, 0.11];
  const floor = 0.05;

  // Walls round the bay.
  const cheek = (s: number, grow: number): Outline => {
    const [e, b] = [x1 + grow, bx - grow / 3];
    return s > 0
      ? [[e - 0.07, z1 + grow], [e, z1 + grow - 0.07], [e, z0 - grow + 0.07], [e - 0.07, z0 - grow], [b, z0 - grow], [b, z1 + grow]]
      : [[-b, z1 + grow], [-b, z0 - grow], [-e + 0.07, z0 - grow], [-e, z0 - grow + 0.07], [-e, z1 + grow - 0.07], [-e + 0.07, z1 + grow]];
  };
  for (const s of [-1, 1]) m.add(prism(cheek(s, 0), 0, h, C.hull), prism(cheek(s, 0.018), 0, 0.17, NAVY));
  m.add(
    box(2 * bx, h, bz - z0, C.hull).move(0, h / 2, (z0 + bz) / 2),
    box(2 * bx, 0.17, 0.1, NAVY).move(0, 0.085, z0 + 0.032),
    box(2 * bx, h - by, z1 - bz, C.hull).move(0, (h + by) / 2, (z1 + bz) / 2),
  );
  for (const s of [-1, 1]) {
    const tri: Outline = [[s * bx, by], [s * (bx - cut), by], [s * bx, by - cut]];
    const corner = (z: number): V3[] => tri.map(([x, y]): V3 => [x, y, z]);
    m.poly(s > 0 ? corner(z1) : corner(z1).toReversed(), C.hull);
    const under: V3[] = [[s * (bx - cut), by, z1], [s * bx, by - cut, z1], [s * bx, by - cut, z1 - 0.1], [s * (bx - cut), by, z1 - 0.1]];
    m.poly(s > 0 ? under.toReversed() : under, NAVY);
    m.poly(s > 0 ? corner(z1 - 0.1).toReversed() : corner(z1 - 0.1), NAVY_DARK);
  }
  // Dark lining of the bay, a little inside the walls.
  const [lx, ly, lz] = [bx - 0.012, by - 0.012, bz + 0.012];
  const front = z1 - 0.03;
  m.poly([[-lx, floor, lz], [lx, floor, lz], [lx, ly, lz], [-lx, ly, lz]], [0.15, 0.17, 0.24]);
  m.poly([[-lx, floor, front], [-lx, floor, lz], [-lx, ly, lz], [-lx, ly, front]], NAVY_DARK);
  m.poly([[lx, floor, lz], [lx, floor, front], [lx, ly, front], [lx, ly, lz]], NAVY_DARK);
  m.poly([[-lx, ly, lz], [lx, ly, lz], [lx, ly, front], [-lx, ly, front]], NAVY_DARK);
  m.poly([[-lx, floor, front], [lx, floor, front], [lx, floor, lz], [-lx, floor, lz]], [0.26, 0.28, 0.34]);
  // In the bay: wall rails, a lit back wall and a row of docks.
  for (const s of [-1, 1]) m.add(box(0.03, 0.03, 0.56, C.hullMid).move(s * 0.375, 0.33, -0.08), box(0.03, 0.03, 0.56, S.accent).move(s * 0.375, 0.2, -0.08));
  m.add(box(0.5, 0.03, 0.03, S.cyan, true).move(0, 0.43, lz + 0.01));
  for (const x of [-0.22, 0, 0.22]) m.add(box(0.15, 0.2, 0.06, C.steelDark).move(x, 0.16, lz + 0.03), box(0.05, 0.05, 0.02, S.cyan, true).move(x, 0.2, lz + 0.06));

  // The yellow frame of the opening, a sign above it and a lamp on the post.
  const fz = z1 + 0.015;
  m.add(
    tube([[-bx, 0, fz], [-bx, by - cut, fz], [-bx + cut, by, fz], [bx - cut, by, fz], [bx, by - cut, fz], [bx, 0, fz]], 0.042, 6, S.accent),
    box(0.22, 0.045, 0.03, NAVY_DARK).move(0.02, 0.64, z1 + 0.005),
    box(0.05, 0.05, 0.03, S.cyan, true).move(bx, 0.33, fz + 0.035),
    box(0.05, 0.05, 0.03, NAVY).move(-0.57, 0.6, z1 + 0.002),
  );

  // The roof: a blue edge, a sunken deck, a landing square.
  const edge = rect(-x1 - 0.03, x1 + 0.03, z0 - 0.03, z1 + 0.03, 0.08);
  m.add(prism(edge, h - 0.08, h + 0.01, NAVY));
  m.add(prism(rect(-x1 + 0.03, x1 - 0.03, z0 + 0.03, z1 - 0.03, 0.05), h, h + 0.02, ASPHALT));
  m.add(rim(edge, rect(-x1 + 0.03, x1 - 0.03, z0 + 0.03, z1 - 0.03, 0.05), h + 0.01, h + 0.06, shade(NAVY, 1.05)));
  const deck = h + 0.02;
  m.add(
    trim(0.44, 0.44, 0.03, 0.02, S.accent).rot(-90).move(0.24, deck, -0.12),
    box(0.2, 0.05, 0.16, C.hullMid).move(-0.12, deck + 0.02, 0.12),
    box(0.14, 0.02, 0.1, NAVY_DARK).move(-0.12, deck + 0.04, 0.12),
  );
  // The big dish on its hut, the small one at the front corner, and the masts.
  const hut = new Model().add(block(0.32, 0.2, 0.3, WHITE, { chamfer: 0.05, bevel: 0.025 }));
  for (const a of [0, 90, 180, 270]) hut.add(box(0.11, 0.12, 0.02, NAVY_DARK).move(0, 0.06, a % 180 === 0 ? 0.152 : 0.162).rot(0, a, 0));
  hut.add(drum(0.06, 0.19, 0.25, 8, NAVY), dish(0.2, 12).rot(62, -20, 0).move(0, 0.3, 0.02));
  m.add(hut.move(-0.4, deck - 0.005, -0.42));
  m.add(antenna(0.5, 0.009, S.accent).move(-0.5, deck, -0.66), drum(0.035, deck - 0.01, deck + 0.04, 6, C.hullDark).move(-0.5, 0, -0.66));
  const small = new Model().add(block(0.13, 0.06, 0.13, C.hull, { chamfer: 0.03, bevel: 0.015 }), bar([0, 0.05, 0], [0, 0.18, 0], 0.045, 0.045, NAVY), dish(0.155, 12).rot(60, -50, 0).move(-0.01, 0.19, 0.01));
  m.add(small.move(-0.54, deck - 0.005, 0.15));
  for (const [x, z, l] of [[0.44, -0.66, 0.6], [0.56, -0.64, 0.45]])
    m.add(antenna(l, 0.009, S.accent).move(x, deck, z), drum(0.045, deck - 0.01, deck + 0.05, 8, WHITE).move(x, 0, z), drum(0.017, deck + 0.04, deck + l * 0.45, 6, C.hullMid).move(x, 0, z));

  // Side walls: windows, a door and yellow buttresses. Local x runs towards the back on the right side.
  const wall = new Model();
  const zm = -(z0 + z1) / 2;
  const X = x1;
  wall.add(
    box(0.22, 0.13, 0.03, NAVY).move(-0.28, 0.53, X), box(0.16, 0.08, 0.03, WINDOW).move(-0.28, 0.53, X + 0.006), box(0.09, 0.03, 0.03, C.wireRed).move(-0.28, 0.53, X + 0.013),
    box(0.34, 0.15, 0.03, NAVY).move(0.14, 0.54, X), box(0.28, 0.09, 0.03, WINDOW).move(0.14, 0.54, X + 0.006),
    box(0.22, 0.38, 0.04, NAVY).move(-0.13, 0.19, X + 0.012), box(0.15, 0.3, 0.04, NAVY_DARK).move(-0.13, 0.17, X + 0.02), box(0.03, 0.03, 0.05, S.accent).move(-0.08, 0.2, X + 0.025),
    box(0.2, 0.22, 0.05, C.hullDark).move(0.4, 0.22, X + 0.01),
    buttress(-0.36, X), buttress(0.24, X), buttress(0.5, X),
  );
  m.add(wall.clone().move(zm, 0, 0).rot(0, 90, 0));
  m.add(wall.clone().move(-zm, 0, 0).rot(0, -90, 0));
  // The back wall: a vent, a pipe and two buttresses.
  const back = new Model().add(box(0.5, 0.3, 0.03, NAVY).move(0, 0.44, -z0));
  for (let i = 0; i < 5; i++) back.add(box(0.44, 0.025, 0.03, C.steel).move(0, 0.34 + i * 0.05, -z0 + 0.012));
  for (const s of [-1, 1]) back.add(tube([[s * 0.48, 0.33, -z0 - 0.04], [s * 0.48, 0.33, -z0 + 0.02], [s * 0.48, 0.29, -z0 + 0.035], [s * 0.48, 0, -z0 + 0.035]], 0.034, 6, S.accent));
  m.add(back.rot(0, 180, 0));

  // The apron: a lane that ramps down in the middle, and a raised pad with a lamp on each side.
  const [a0, a1] = [front, 0.86];
  const lane: V3[] = [[-bx, floor, a0], [-bx, floor, a1 - 0.2], [-bx, 0.012, a1], [bx, 0.012, a1], [bx, floor, a1 - 0.2], [bx, floor, a0]];
  m.poly([lane[0], lane[1], lane[4], lane[5]], ASPHALT).poly([lane[1], lane[2], lane[3], lane[4]], shade(ASPHALT, 0.92));
  m.poly([[-bx, 0, a1], [bx, 0, a1], [bx, 0.012, a1], [-bx, 0.012, a1]], C.hullDark);
  for (const s of [-1, 1]) {
    for (let i = 0; i < 6; i++) {
      const [z, l] = [z1 + 0.07 + i * 0.078, 0.045];
      const y = (q: number): number => (q > a1 - 0.2 ? floor - ((q - a1 + 0.2) / 0.2) * 0.038 : floor) + 0.007;
      const [xa, xb] = [s * 0.345 - 0.022, s * 0.345 + 0.022];
      m.poly([[xa, y(z + 0.025), z + 0.025], [xa, y(z + 0.025 + l), z + 0.025 + l], [xb, y(z + l), z + l], [xb, y(z), z]], S.accent);
    }
    const pad = new Model().add(prism(rect(-0.23, 0.23, -0.26, 0.26, 0.03), 0, 0.055, C.hullDark), prism(rect(-0.22, 0.22, -0.25, 0.25, 0.03), 0.05, 0.085, C.hullMid, C.hull));
    pad.add(
      lathe([{ r: 0.12, y: 0.08, color: C.steelDark }, { r: 0.085, y: 0.13, color: C.steelDark }, { r: 0, y: 0.13, color: C.steelDark }], 4).rot(0, 45, 0),
      block(0.15, 0.05, 0.15, S.accent, { chamfer: 0.03, bevel: 0.015 }).move(0, 0.125, 0),
      block(0.09, 0.025, 0.09, NAVY, { chamfer: 0.02, bevel: 0.008, top: C.steel }).move(0, 0.17, 0),
      box(0.045, 0.012, 0.045, S.cyan, true).move(0, 0.197, 0),
    );
    m.add(pad.move(s * 0.63, 0, 0.6));
  }
  return m;
}

export const POWER: CatalogEntry[] = [
  { name: 'power-node', folder: 'buildings', group: 'Power', recipe: powerNode, sheet: [108, 550, 1] },
  { name: 'battery', folder: 'buildings', group: 'Power', recipe: battery, sheet: [252, 550, 1] },
  { name: 'solar-panel', folder: 'buildings', group: 'Power', recipe: solarPanel, sheet: [430, 545, 1] },
  { name: 'solar-panel-mk2', folder: 'buildings', group: 'Power', recipe: solarPanel2, sheet: [642, 545, 1] },
  { name: 'charger', folder: 'buildings', group: 'Robots', recipe: charger, sheet: [391, 345, 1] },
  { name: 'drone-hub', folder: 'buildings', group: 'Robots', recipe: droneHub, sheet: [566, 340, 1], optimize: { detail: 0.35 } },
];
