/** The station itself: floor, walls, doors, storage, the collector, the Core and the drone. */
import type { CatalogEntry } from './entry';
import { type Color, Model, type V3, bar, box, icosphere, lathe, mul, rng, shade, tube } from './geom';
import { S, antenna, block, cornerCaps, hazard, octagon, prism, trim } from './kit';
import { C, vary } from './palette';

/** The same part turned to face each of these directions (degrees about Y; 0 = +Z, 90 = +X). */
const around = (m: Model, angles: number[]): Model => new Model().add(...angles.map((a) => m.clone().rot(0, a)));
const SIDES = [0, 90, 180, 270];

// ---------------------------------------------------------------- structure
// These are stretched to the tile sizes of src/render/stationKit.ts, so they fill their box exactly.

/**
 * A plain slab whose edges meet the next one without a gap. Everything on it (plates, seams, wear) is
 * drawn over the whole floor by the floor shader (src/render/surfaceShaders.ts), so it never repeats
 * per tile.
 */
function platform(): Model {
  const m = new Model();
  const [H, lip] = [0.3, 0.09];
  const sq = (k: number, y: number): V3[] => [[-k, y, k], [k, y, k], [k, y, -k], [-k, y, -k]];
  const [low, mid, edge, top] = [sq(0.5, 0), sq(0.5, H - lip), sq(0.5, H), sq(0.5, H)];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    m.poly([low[i], low[j], mid[j], mid[i]], C.steelDark);
    m.poly([mid[i], mid[j], edge[j], edge[i]], C.hullMid);
  }
  return m.poly(low.toReversed(), C.steelDark).poly(top, C.hull);
}

const WALL_H = 1.2;

/**
 * The plating of a wall, `L` long. Only level lines, all running end to end, so any number of these in
 * a row reads as one wall.
 */
function wallBody(L: number): Model {
  const m = new Model();
  const top = WALL_H - 0.04;
  m.add(box(L, top - 0.08, 0.34, C.steelDark).move(0, (top - 0.08) / 2, 0));
  m.add(box(L, 0.13, 0.44, C.hullDark).move(0, 0.065, 0));
  // The rail: light edges with a dark channel between them.
  m.add(box(L, 0.1, 0.42, C.hullMid).move(0, top - 0.06, 0));
  for (const s of [-1, 1]) {
    m.add(box(L, 0.05, 0.1, C.hull).move(0, top - 0.015, s * 0.16));
    m.add(box(L, 0.62, 0.04, C.hull).move(0, 0.72, s * 0.18), box(L, 0.17, 0.03, C.hullMid).move(0, 0.27, s * 0.18));
  }
  return m;
}

/** A full tile of wall: the plating with a thin joint in the middle of the tile. */
function wall(): Model {
  const m = wallBody(1);
  for (const s of [-1, 1]) m.add(box(0.018, 0.62, 0.02, C.hullMid).move(0, 0.72, s * 0.193));
  return m;
}

/** Now and then along a run: a dark upright with a yellow cap. */
function wallRib(): Model {
  const m = wallBody(1);
  m.add(block(0.2, WALL_H - 0.02, 0.48, C.hullDark, { chamfer: 0.035, bevel: 0.03, top: C.hullMid }));
  m.add(box(0.1, 0.03, 0.3, S.accent).move(0, WALL_H - 0.022, 0));
  for (const s of [-1, 1]) m.add(box(0.1, 0.5, 0.02, C.steel).move(0, 0.66, s * 0.236), box(0.1, 0.1, 0.03, S.accent).move(0, 0.24, s * 0.236));
  return m;
}

/** Where walls meet or end: one solid column with a yellow band under its cap. */
function wallCorner(): Model {
  const m = block(0.48, WALL_H - 0.12, 0.48, C.hullMid, { chamfer: 0.07, bevel: 0 });
  m.add(block(0.5, 0.13, 0.5, C.hullDark, { chamfer: 0.08, bevel: 0 }));
  m.add(block(0.49, 0.06, 0.49, S.accent, { chamfer: 0.075, bevel: 0 }).move(0, WALL_H - 0.14, 0));
  m.add(block(0.5, 0.09, 0.5, C.hull, { chamfer: 0.08, bevel: 0.03 }).move(0, WALL_H - 0.08, 0));
  m.add(block(0.26, 0.02, 0.26, C.hullDark, { chamfer: 0.05, bevel: 0 }).move(0, WALL_H + 0.002, 0));
  return m.add(around(box(0.2, 0.66, 0.02, C.hullDark).move(0, 0.6, 0.234), SIDES));
}

const JAMB: V3 = [0.19, 0.95, 0.5];

/** The post beside a door; the panel slides out of its +X side. */
function doorJamb(): Model {
  const [w, h, d] = JAMB;
  const m = box(w, h - 0.05, d - 0.06, C.hull).move(0, (h - 0.05) / 2, 0);
  m.add(box(w, 0.05, d - 0.02, C.hullMid).move(0, h - 0.025, 0), box(w + 0.012, 0.17, d, S.accent).move(0, 0.085, 0));
  m.add(box(w * 0.5, 0.012, d * 0.6, C.steelDark).move(0, h - 0.001, 0));
  for (const s of [-1, 1]) {
    m.add(box(0.1, 0.24, 0.02, C.black).move(0, 0.6, s * (d / 2 - 0.025)));
    m.add(box(0.06, 0.05, 0.02, C.teal).move(0, 0.66, s * (d / 2 - 0.014)), box(0.06, 0.035, 0.02, S.accent).move(0, 0.58, s * (d / 2 - 0.014)));
    m.add(box(0.08, 0.035, 0.02, [0.9, 0.24, 0.18]).move(0, 0.83, s * (d / 2 - 0.022)));
  }
  return m;
}

/** Two dark leaves with a yellow handle; slides as one. */
function doorPanel(): Model {
  const [w, h, d] = [0.62, 0.86, 0.1];
  const m = box(w, h - 0.02, d * 0.5, C.black).move(0, h / 2 - 0.01, 0);
  for (const s of [-1, 1]) {
    m.add(box(w / 2 - 0.015, h - 0.04, d * 0.8, C.hullDark).move(s * (w / 4 + 0.0035), h / 2, 0));
    for (const y of [0.2, 0.43, 0.66]) m.add(box(w / 2 - 0.09, 0.15, d - 0.004, C.steel).move(s * (w / 4 + 0.012), y, 0));
    m.add(box(w / 2 - 0.01, 0.03, d, C.hullMid).move(s * (w / 4), h - 0.015, 0));
  }
  for (const z of [-1, 1]) m.add(box(0.05, 0.24, 0.02, S.accent).move(0.045, 0.45, z * (d / 2 - 0.002)));
  return m;
}

/** One side of an airlock: a chunky pod wall, deeper than the wall it stands in. */
function airlockJamb(): Model {
  const [w, h, d] = [0.19, 1, 0.84];
  const m = new Model();
  // Rounded pod outline seen from the side (Z, Y), extruded along X.
  const out: [number, number][] = [[-d / 2, 0.12], [-d / 2 + 0.1, 0], [d / 2 - 0.1, 0], [d / 2, 0.12], [d / 2, h - 0.17], [d / 2 - 0.17, h], [-d / 2 + 0.17, h], [-d / 2, h - 0.17]];
  // Reversed, because laying it on its side below mirrors it.
  const shell = prism(out.toReversed().map(([z, y]): [number, number] => [z, -y]), -w / 2, w / 2, C.hull);
  m.add(shell.map(([z, x, y]) => [x, -y, z]));
  for (const t of m.tris) {
    const y = (t.a[1] + t.b[1] + t.c[1]) / 3;
    if (y < 0.05) t.color = C.hullDark;
    else if (y > h - 0.1) t.color = C.hullMid;
  }
  for (const s of [-1, 1]) {
    m.add(around(hazard(0.5, 0.11, 6), [s > 0 ? 90 : -90]).move(s * (w / 2 + 0.003), 0.17, 0));
    m.add(box(0.03, 0.2, 0.34, C.black).move(s * (w / 2), 0.6, 0), box(0.034, 0.12, 0.26, C.glass).move(s * (w / 2 + 0.002), 0.6, 0));
    m.add(box(0.1, 0.05, 0.02, [0.9, 0.24, 0.18]).move(0, 0.72, s * (d / 2 + 0.004)), box(0.11, 0.26, 0.02, C.black).move(0, 0.44, s * (d / 2 + 0.001)));
    m.add(box(0.07, 0.08, 0.02, C.teal).move(0, 0.5, s * (d / 2 + 0.008)));
  }
  m.add(box(0.11, 0.03, 0.3, C.steelDark).move(0, h + 0.003, 0), box(0.06, 0.03, 0.2, S.accent).move(0, h + 0.012, 0));
  return m;
}

/** An airlock leaf with a round porthole. */
function airlockLeaf(): Model {
  const [w, h, d] = [0.62, 0.86, 0.07];
  const m = box(w, h, d * 0.55, C.hullMid).move(0, h / 2, 0);
  m.add(box(w - 0.09, h - 0.1, d * 0.8, C.hull).move(0, h / 2, 0));
  for (const s of [0, 180]) {
    const disc = (r: number, z: number, color: Color) => lathe([{ r, y: 0, color }, { r, y: z, color }, { r: 0, y: z, color }], 12).rot(90, 0, 0);
    const face = new Model().add(disc(0.17, d / 2 - 0.008, C.steelDark).move(0, 0.55, 0), disc(0.115, d / 2 - 0.002, C.glass).move(0, 0.55, 0));
    face.add(box(0.1, 0.022, 0.01, C.teal).rot(0, 0, 35).move(-0.03, 0.58, d / 2 - 0.004));
    face.add(box(0.2, 0.035, 0.014, [0.86, 0.26, 0.2]).rot(0, 0, 20).move(0.02, 0.27, d / 2 - 0.007), hazard(w - 0.09, 0.07, 7, 0.01).move(0, 0.095, d / 2 - 0.012));
    m.add(face.rot(0, s));
  }
  return m;
}

/** Only for the contact sheet and the viewer: the game puts the parts together, so the leaves can move. */
function door(): Model {
  return new Model().add(doorJamb().move(-0.405, 0, 0), doorJamb().rot(0, 180).move(0.405, 0, 0), doorPanel());
}
function airlock(): Model {
  return new Model().add(airlockJamb().move(-0.405, 0, 0), airlockJamb().move(0.405, 0, 0), airlockLeaf().move(0, 0, 0.2), airlockLeaf().move(0, 0, -0.2));
}

// ---------------------------------------------------------------- storage

function storageCrate(): Model {
  const [w, h] = [0.8, 0.62];
  const m = block(w, h, w, C.hullDark, { chamfer: 0.03, bevel: 0.03, top: C.steelDark });
  m.add(box(w + 0.012, 0.05, w + 0.012, C.black).move(0, h - 0.17, 0));
  m.add(block(w - 0.2, 0.03, w - 0.2, C.hullDark, { chamfer: 0.06, bevel: 0.015, top: C.hullMid }).move(0, h - 0.005, 0));
  const side = box(w - 0.24, h - 0.32, 0.02, C.steel).move(0, 0.24, w / 2 + 0.003);
  m.add(around(side, SIDES));
  const latch = new Model().add(box(0.17, 0.2, 0.05, S.accent).move(0, h - 0.19, w / 2 + 0.02), box(0.08, 0.07, 0.03, C.black).move(0, h - 0.21, w / 2 + 0.04));
  const handle = new Model().add(box(0.26, 0.11, 0.03, C.black).move(0, 0.29, w / 2 + 0.012), box(0.2, 0.035, 0.05, C.hull).move(0, 0.3, w / 2 + 0.022));
  m.add(around(latch, [0, 180]), around(handle, [90, 270]));
  return m.add(cornerCaps(w, h, w, 0.17));
}

function largeStorage(): Model {
  const [w, h] = [1.64, 1.35];
  const m = box(w - 0.16, h - 0.12, w - 0.16, C.black).move(0, h / 2, 0);
  const cap = 0.2;
  // The open frame.
  const k = w / 2 - 0.055;
  for (const x of [-1, 1]) for (const z of [-1, 1]) m.add(bar([x * k, 0, z * k], [x * k, h, z * k], 0.09, 0.09, C.hullDark, [1, 0, 0]));
  const face = new Model();
  for (const y of [0.05, h - 0.05]) face.add(box(w - 0.2, 0.08, 0.08, C.hullMid).move(0, y, k));
  // Three container doors a side.
  const inner = (w - 0.16) / 2;
  for (const x of [-1, 0, 1]) {
    const [dw, cx] = [0.43, x * 0.465];
    face.add(box(dw, h - 0.3, 0.04, S.panel).move(cx, h / 2, inner + 0.01));
    face.add(trim(dw, h - 0.3, 0.05, 0.05, C.hullDark).move(cx, h / 2, inner + 0.015));
    for (const y of [0.45, h - 0.45]) face.add(box(dw - 0.16, 0.36, 0.03, C.steelDark).move(cx, y, inner + 0.026));
    face.add(box(0.05, 0.13, 0.04, x === 0 ? S.accent : C.hull).move(cx + 0.15, h / 2, inner + 0.03));
  }
  m.add(around(face, SIDES));
  // Lid: four panels in a cross-shaped frame.
  for (const a of [0, 90]) m.add(box(0.12, 0.08, w - 0.2, C.hullMid).rot(0, a).move(0, h - (a ? 0.05 : 0.046), 0));
  for (const x of [-1, 1])
    for (const z of [-1, 1]) {
      m.add(block(0.56, 0.07, 0.56, C.hullDark, { chamfer: 0.1, bevel: 0.03, top: C.steel }).move(x * 0.375, h - 0.075, z * 0.375));
      m.add(box(0.2, 0.02, 0.2, C.hullMid).rot(0, 45).move(x * 0.375, h, z * 0.375));
    }
  m.add(block(0.2, 0.06, 0.2, S.accent, { chamfer: 0.05, bevel: 0.02 }).move(0, h - 0.02, 0));
  return m.add(cornerCaps(w, h, w, cap, { out: 0.02 }));
}

// ---------------------------------------------------------------- collector

/** Where the arm turns, in the collector's own space. Matched by COLLECTOR_ARM in stationKit.ts. */
const PIVOT: V3 = [0.13, 0.2, -0.13];

function collectorBase(): Model {
  const rand = rng(301);
  const m = new Model();
  m.add(prism(octagon(0.42), 0, 0.05, C.hullDark, C.steelDark));
  const [px, py, pz] = PIVOT;
  m.add(prism(octagon(0.23), 0.04, py - 0.04, C.hullMid, C.hull).move(px, 0, pz), prism(octagon(0.19), py - 0.05, py, C.black).move(px, 0, pz));
  m.add(around(box(0.12, 0.06, 0.03, S.accent).move(0, 0.1, 0.225), SIDES).move(px, 0, pz));
  // The scrap bin: a tapered tub with ribs, heaped with scrap.
  const bin = new Model();
  const ring = (w: number, d: number, y: number): V3[] => [[-w, y, d], [w, y, d], [w, y, -d], [-w, y, -d]];
  const [lo, hi, rim, floor] = [ring(0.16, 0.1, 0), ring(0.23, 0.16, 0.25), ring(0.205, 0.135, 0.25), ring(0.19, 0.12, 0.17)];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    bin.poly([lo[i], lo[j], hi[j], hi[i]], S.accent);
    bin.poly([hi[i], hi[j], rim[j], rim[i]], shade(S.accent, 1.12));
    bin.poly([rim[i], rim[j], floor[j], floor[i]], shade(S.accent, 0.6));
  }
  bin.poly(floor, C.black);
  for (const x of [-0.11, 0, 0.11]) bin.add(bar([x * 0.8, 0.02, 0.112], [x * 1.1, 0.23, 0.162], 0.03, 0.025, shade(S.accent, 0.75), [0, 0, 1]));
  for (let i = 0; i < 9; i++)
    bin.add(box(rand(0.06, 0.12), rand(0.04, 0.08), rand(0.06, 0.1), vary([C.steel, C.steelDark, C.rust, C.hullMid][i % 4], rand, 0.08)).rot(rand(-30, 30), rand(0, 90), rand(-30, 30)).move(rand(-0.13, 0.13), 0.19 + rand(0, 0.06), rand(-0.07, 0.07)));
  m.add(bin.move(-0.13, 0.045, 0.24));
  for (const [x, z] of [[0.2, 0.33], [0.28, 0.26], [0.13, 0.36]]) m.add(box(0.08, 0.06, 0.07, vary(C.steelDark, rand, 0.1)).rot(rand(-20, 20), rand(0, 90), 0).move(x, 0.07, z));
  return m;
}

/** The arm at rest, reaching towards +Z from its own pivot (the origin). */
function collectorArm(): Model {
  const m = new Model();
  const shoulder: V3 = [0, 0.16, -0.02];
  const elbow: V3 = [0, 0.62, -0.13];
  const wrist: V3 = [0, 0.66, 0.24];
  const joint = (p: V3, r: number, w: number, color: Color) =>
    lathe([{ r: 0, y: -w / 2, color }, { r, y: -w / 2, color }, { r, y: w / 2, color }, { r: 0, y: w / 2, color }], 10).rot(0, 0, 90).move(...p);
  m.add(block(0.27, 0.06, 0.27, C.hullDark, { chamfer: 0.07, bevel: 0.01 }));
  for (const s of [-1, 1]) m.add(bar([s * 0.095, 0.04, -0.02], [s * 0.095, 0.22, -0.02], 0.05, 0.17, C.hull, [0, 0, 1]));
  m.add(joint(shoulder, 0.07, 0.25, C.steelDark), bar(shoulder, elbow, 0.12, 0.13, C.hull, [0, 0, 1]));
  m.add(bar([0, 0.3, -0.13], [0, 0.55, -0.2], 0.045, 0.045, S.accent, [1, 0, 0]));
  m.add(joint(elbow, 0.095, 0.2, C.hullDark), joint(elbow, 0.05, 0.225, S.accent));
  m.add(bar([0, 0.625, -0.13], wrist, 0.1, 0.11, C.hull), box(0.115, 0.03, 0.13, C.hullDark).move(0, 0.7, 0.02));
  m.add(joint(wrist, 0.062, 0.15, C.hullDark), bar(wrist, [0, 0.5, 0.29], 0.07, 0.07, C.steel, [0, 0, 1]));
  m.add(lathe([{ r: 0, y: 0, color: C.black }, { r: 0.075, y: 0, color: C.steelDark }, { r: 0.06, y: 0.05, color: C.steelDark }, { r: 0, y: 0.05, color: C.steelDark }], 8).move(0, 0.47, 0.29));
  // Three curved fingers.
  for (const a of [0, 120, 240]) {
    const f = new Model().add(bar([0, 0.02, 0.05], [0, -0.05, 0.13], 0.045, 0.035, C.steelDark, [0, 0, 1]), bar([0, -0.05, 0.13], [0, -0.16, 0.06], 0.04, 0.03, C.hullDark, [0, 0, 1]));
    m.add(f.rot(0, a).move(0, 0.47, 0.29));
  }
  // The emitter the beam starts from.
  return m.add(lathe([{ r: 0, y: -0.03, color: S.cyan, glow: true }, { r: 0.035, y: -0.01, color: S.cyan, glow: true }, { r: 0.035, y: 0.01, color: S.cyan, glow: true }], 8).move(0, 0.47, 0.29));
}

function collector(): Model {
  return new Model().add(collectorBase(), collectorArm().rot(0, -35).move(...PIVOT));
}

// ---------------------------------------------------------------- the Core

/** The Core's pedestal. The sphere, its rings and its light are drawn by StationView, above the socket. */
function core(): Model {
  const m = new Model();
  const TOP = 1;
  m.add(prism(octagon(0.98), 0, 0.12, C.hullDark, C.steelDark), prism(octagon(0.9), 0.11, 0.2, S.accent, C.hullMid));
  m.add(prism(octagon(0.56), 0.18, 0.8, C.black));
  // Dark buttresses on the corners, consoles between them.
  const buttress = new Model();
  buttress.add(bar([0, 0.18, 0.8], [0, 0.8, 0.74], 0.3, 0.2, C.hullDark, [0, 0, 1]), bar([0, 0.2, 0.86], [0, 0.78, 0.82], 0.12, 0.12, C.steelDark, [0, 0, 1]));
  m.add(around(buttress, [45, 135, 225, 315]));
  const console = new Model();
  const [w, z0, z1] = [0.31, 0.94, 0.6];
  const wedge: V3[] = [[0, 0.19, z0], [0, 0.34, z0], [0, 0.72, z1], [0, 0.19, z1]];
  const L = wedge.map(([, y, z]): V3 => [-w, y, z]);
  const R = wedge.map(([, y, z]): V3 => [w, y, z]);
  console.poly([L[3], L[0], L[1], L[2]], shade(C.hull, 1.08)).poly([R[2], R[1], R[0], R[3]], shade(C.hull, 1.08));
  for (let i = 0; i < 3; i++) console.poly([L[i], R[i], R[i + 1], L[i + 1]], shade(C.hull, i === 1 ? 1.2 : 1));
  const tilt = (Math.atan2(z0 - z1, 0.38) * 180) / Math.PI;
  const onSlope = (part: Model, x: number, t: number) => part.rot(-tilt, 0).move(x, 0.34 + 0.38 * t, z0 + (z1 - z0) * t);
  console.add(onSlope(box(0.5, 0.36, 0.03, C.black), 0, 0.5));
  for (const x of [-0.16, 0.16]) console.add(onSlope(box(0.14, 0.27, 0.05, S.cyan, true), x, 0.5));
  console.add(onSlope(box(0.1, 0.25, 0.05, S.panel), 0, 0.5), box(0.36, 0.05, 0.03, S.accent).move(0, 0.265, z0));
  m.add(around(console, SIDES));
  // The top plate: yellow rim, grey deck, a dark socket with a glowing ring.
  m.add(prism(octagon(0.78), 0.76, 0.86, C.hullDark), prism(octagon(0.92), 0.85, 0.95, S.accent, shade(S.accent, 1.08)), prism(octagon(0.79), 0.94, TOP - 0.02, C.hullMid, C.hull));
  m.add(around(box(0.16, 0.05, 0.12, C.black).move(0, 0.965, 0.85), [45, 135, 225, 315]));
  m.add(around(box(0.34, 0.012, 0.05, C.hullDark).move(0, TOP - 0.016, 0.68), SIDES));
  const ring = (r0: number, r1: number, y0: number, y1: number, color: Color, glow = false) =>
    lathe([{ r: r0, y: y0, color, glow }, { r: r0, y: y1, color, glow }, { r: r1, y: y1, color, glow }, { r: r1, y: y0, color, glow }], 16);
  m.add(ring(0.54, 0.45, 0.96, TOP + 0.03, C.hullDark), ring(0.45, 0.39, 0.96, TOP + 0.012, S.cyan, true));
  m.add(lathe([{ r: 0.4, y: TOP - 0.01, color: C.black }, { r: 0.2, y: TOP + 0.05, color: C.steelDark }, { r: 0, y: TOP + 0.05, color: C.steelDark }], 16));
  return m;
}

/** What the Core's later levels add on top (src/render/coreLooks.ts). */
function coreDish(): Model {
  const m = new Model().add(prism(octagon(0.11), 0, 0.05, C.hullDark, C.steelDark), box(0.07, 0.2, 0.07, C.hullMid).move(0, 0.14, 0));
  const dish = lathe([{ r: 0.04, y: -0.03, color: C.steelDark }, { r: 0.16, y: 0.02, color: C.hull }, { r: 0.25, y: 0.12, color: S.accent }, { r: 0.24, y: 0.125, color: C.hull }, { r: 0.14, y: 0.045, color: C.hull }, { r: 0, y: 0.01, color: C.hull }], 12);
  dish.add(bar([0, 0, 0], [0, 0.17, 0], 0.018, 0.018, C.hullDark), box(0.045, 0.045, 0.045, S.accent).move(0, 0.18, 0));
  return m.add(dish.rot(48, 0).move(0, 0.27, 0.03));
}
function coreRelay(): Model {
  const m = block(0.36, 0.13, 0.2, C.hull, { chamfer: 0.04, bevel: 0.03, top: C.hullMid });
  m.add(box(0.2, 0.05, 0.02, C.black).move(0, 0.07, 0.1), box(0.05, 0.03, 0.02, S.accent).move(0.05, 0.07, 0.104));
  for (const s of [-1, 1]) m.add(box(0.05, 0.2, 0.09, C.hullDark).move(s * 0.12, 0.2, 0), box(0.056, 0.035, 0.096, S.accent).move(s * 0.12, 0.29, 0));
  return m;
}

/** The Core as the concept shows it, with its sphere. Contact sheet and viewer only. */
function coreLit(): Model {
  const m = core();
  const ball = new Model();
  for (const [a, b, c] of icosphere(2)) ball.tri(mul(a, 0.38), mul(b, 0.38), mul(c, 0.38), S.cyan, true);
  m.add(ball.move(0, 1.5, 0));
  for (const [r, x, z] of [[0.58, 20, 10], [0.7, -15, 25]]) {
    const path = Array.from({ length: 33 }, (_, i): V3 => [Math.cos((i / 32) * Math.PI * 2) * r, 0, Math.sin((i / 32) * Math.PI * 2) * r]);
    m.add(tube(path, 0.018, 4, S.cyan).rot(x, 0, z).move(0, 1.5, 0));
  }
  for (const t of m.tris) if (t.color === S.cyan) t.glow = true;
  return m;
}

// ---------------------------------------------------------------- the drone

/** Faces +Z. Hovers on two thrusters just above the floor; the game lifts it a little. */
function drone(): Model {
  const m = new Model();
  const white: Color = [0.88, 0.89, 0.92];
  // Head: a white shell around a dark face with two eyes.
  const head = block(0.34, 0.24, 0.28, white, { chamfer: 0.05, bevel: 0.05 });
  head.add(block(0.27, 0.15, 0.03, C.black, { chamfer: 0, bevel: 0.01 }).move(0, 0.045, 0.138));
  for (const s of [-1, 1]) {
    head.add(box(0.055, 0.07, 0.02, S.cyan, true).move(s * 0.065, 0.12, 0.158));
    head.add(lathe([{ r: 0.05, y: 0, color: C.hullDark }, { r: 0.05, y: 0.035, color: S.accent }, { r: 0, y: 0.035, color: S.accent }], 8).rot(0, 0, s * -90).move(s * 0.165, 0.12, 0));
    head.add(antenna(0.15, 0.008).rot(0, 0, s * -14).move(s * 0.09, 0.23, -0.04));
  }
  head.add(box(0.1, 0.02, 0.2, S.accent).move(0, 0.24, 0));
  m.add(head.move(0, 0.26, 0.02));
  // Body.
  m.add(box(0.12, 0.05, 0.12, C.black).move(0, 0.245, 0), block(0.25, 0.17, 0.2, C.hullMid, { chamfer: 0.05, bevel: 0.04 }).move(0, 0.06, 0));
  m.add(box(0.12, 0.07, 0.02, C.black).move(0, 0.15, 0.1), box(0.07, 0.03, 0.02, S.accent).move(0, 0.15, 0.106));
  m.add(lathe([{ r: 0, y: 0, color: C.black }, { r: 0.05, y: 0, color: C.hullDark }, { r: 0.08, y: 0.07, color: C.hullDark }], 8));
  for (const s of [-1, 1]) {
    // Arms with two-fingered claws, held forward.
    m.add(box(0.06, 0.07, 0.08, S.accent).move(s * 0.15, 0.18, 0));
    m.add(bar([s * 0.17, 0.18, 0], [s * 0.225, 0.1, 0.05], 0.04, 0.04, C.hullDark), bar([s * 0.225, 0.1, 0.04], [s * 0.2, 0.07, 0.16], 0.045, 0.045, white));
    for (const f of [-1, 1]) m.add(bar([s * 0.2 + f * 0.02, 0.07, 0.15], [s * 0.2 + f * 0.035, 0.05, 0.21], 0.018, 0.03, C.steelDark), bar([s * 0.2 + f * 0.035, 0.05, 0.2], [s * 0.2 + f * 0.012, 0.035, 0.24], 0.018, 0.03, C.steelDark));
    // Thrusters on the back.
    const jet = lathe([{ r: 0, y: 0.12, color: C.hullDark }, { r: 0.04, y: 0.11, color: C.hull }, { r: 0.05, y: 0.02, color: C.black }, { r: 0.042, y: 0, color: C.black }, { r: 0, y: 0.02, color: C.black }].toReversed(), 8);
    jet.add(lathe([{ r: 0, y: -0.1, color: S.cyan, glow: true }, { r: 0.032, y: -0.02, color: S.cyan, glow: true }, { r: 0.03, y: 0.015, color: S.cyan, glow: true }], 6));
    m.add(jet.rot(32, 0, 0).move(s * 0.085, 0.13, -0.13));
  }
  return m;
}

// `detail`: small, but seen side by side in rows, and their colours tell what they are.
// Not `grounded`: what drifts off after a breach, and what sits on the Core with a gap under it.
export const STATION: CatalogEntry[] = [
  { name: 'platform', folder: 'station', group: 'Structure', recipe: platform, sheet: [108, 170], optimize: { flush: 'xz' } },
  { name: 'wall', folder: 'station', group: 'Structure', recipe: wall, sheet: [250, 152], optimize: { flush: 'x' } },
  { name: 'wall-rib', folder: 'station', group: 'Structure', recipe: wallRib, optimize: { flush: 'x', detail: 0.4 } },
  { name: 'wall-corner', folder: 'station', group: 'Structure', recipe: wallCorner, optimize: { flush: 'xz', detail: 0.5 } },
  { name: 'wall-arm', folder: 'station', group: 'Structure', recipe: () => wallBody(0.25), optimize: { flush: 'x' } },
  { name: 'door', folder: 'station', group: 'Structure', recipe: door, sheet: [391, 152] },
  { name: 'door-jamb', folder: 'station', group: 'Structure', recipe: doorJamb, optimize: { detail: 0.5 } },
  { name: 'door-panel', folder: 'station', group: 'Structure', recipe: doorPanel, optimize: { detail: 0.5 } },
  { name: 'airlock', folder: 'station', group: 'Structure', recipe: airlock, sheet: [532, 152] },
  { name: 'airlock-jamb', folder: 'station', group: 'Structure', recipe: airlockJamb, optimize: { detail: 0.5 } },
  { name: 'airlock-leaf', folder: 'station', group: 'Structure', recipe: airlockLeaf, optimize: { detail: 0.5 } },
  { name: 'storage-crate', folder: 'buildings', group: 'Storage', recipe: storageCrate, sheet: [673, 152], optimize: { grounded: false } },
  { name: 'storage-crate-large', folder: 'buildings', group: 'Storage', recipe: largeStorage, sheet: [841, 130, 0.9], optimize: { detail: 0.5 } },
  { name: 'collector', folder: 'buildings', group: 'Salvage', recipe: collector, sheet: [108, 348] },
  { name: 'collector-base', folder: 'buildings', group: 'Salvage', recipe: collectorBase, ownOrigin: true },
  { name: 'collector-arm', folder: 'buildings', group: 'Salvage', recipe: collectorArm, ownOrigin: true },
  { name: 'core', folder: 'buildings', group: 'Core', recipe: core },
  { name: 'core-dish', folder: 'buildings', group: 'Core', recipe: coreDish, optimize: { grounded: false } },
  { name: 'core-relay', folder: 'buildings', group: 'Core', recipe: coreRelay, optimize: { grounded: false } },
  { name: 'core-lit', folder: 'buildings', group: 'Core', recipe: coreLit, sheet: [1066, 540, 0.72] },
  { name: 'drone', folder: 'robots', group: 'Robots', recipe: drone, sheet: [1240, 545, 1.5], optimize: { detail: 0.6 } },
];
