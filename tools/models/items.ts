/** Items as they lie on the floor: raw materials, parts and components. About half a unit wide; the game scales them. */
import type { CatalogEntry } from './entry';
import { type Color, Model, type V3, bar, box, lathe, rng, shade, tube } from './geom';
import { S, block, octagon, prism } from './kit';
import { C, vary } from './palette';
import { gem } from './rocks';

/** A small heap of ore: five lumps and one on top. */
function ore(seed: number, color: Color): Model {
  const rand = rng(seed);
  const m = new Model();
  const lump = (x: number, y: number, z: number, r: number) => {
    const g = gem(rand, r, 9, [1.1, 0.85, 1], color);
    for (const t of g.tris) t.color = vary(color, rand, 0.14);
    m.add(g.rot(0, rand(0, 360)).move(x, y, z));
  };
  for (const [x, z] of [[-0.17, 0.05], [0.02, 0.15], [0.17, 0.02], [0.03, -0.14], [-0.13, -0.13]]) lump(x * 1.05, 0.06, z * 1.05, rand(0.078, 0.092));
  lump(0.01, 0.165, 0, 0.092);
  return m;
}

function silicon(): Model {
  const rand = rng(405);
  const m = new Model();
  const dark: Color = [0.17, 0.22, 0.32];
  const spike = (x: number, z: number, h: number, r: number, lean: number, yaw: number) => {
    const c = lathe([{ r: r * 0.75, y: 0, color: dark }, { r, y: h * 0.25, color: dark }, { r: r * 0.8, y: h * 0.72, color: dark }, { r: 0, y: h, color: dark }], 6);
    for (const t of c.tris) t.color = vary(dark, rand, 0.4);
    m.add(c.rot(lean, yaw).move(x, 0, z));
  };
  spike(0, 0, 0.46, 0.075, 3, 0);
  for (let i = 0; i < 6; i++) {
    const a = i * 60 + rand(-14, 14);
    const k = (a * Math.PI) / 180;
    spike(Math.sin(k) * 0.07, Math.cos(k) * 0.07, rand(0.2, 0.33), rand(0.04, 0.06), rand(24, 46), a);
  }
  return m;
}

function plate(color: Color, w: number, d: number, bolts: Color): Model {
  const m = block(w, 0.05, d, color, { chamfer: 0.05, bevel: 0.015, top: shade(color, 1.08) });
  for (const x of [-1, 1]) for (const z of [-1, 1]) m.add(box(0.03, 0.012, 0.03, bolts).move(x * (w / 2 - 0.05), 0.053, z * (d / 2 - 0.05)));
  return m;
}

/** A bent, bitten plate. */
function scrapPlate(): Model {
  const m = new Model();
  const base: Color = [0.55, 0.54, 0.54];
  const edge: [number, number][] = [[-0.22, 0.2], [-0.05, 0.2], [0, 0.13], [0.07, 0.19], [0.24, 0.17], [0.24, -0.06], [0.17, -0.09], [0.2, -0.2], [-0.04, -0.21], [-0.1, -0.15], [-0.22, -0.18]];
  const lift = (x: number, z: number) => 0.03 + Math.max(0, x - 0.05) * 0.35 + Math.max(0, -z - 0.05) * 0.25;
  const mid = (y: number): V3 => [0, lift(0, 0) + y, 0];
  edge.forEach(([ax, az], i) => {
    const [bx, bz] = edge[(i + 1) % edge.length];
    const [a, b]: V3[] = [[ax, lift(ax, az), az], [bx, lift(bx, bz), bz]];
    const up = (p: V3): V3 => [p[0], p[1] + 0.035, p[2]];
    m.tri(mid(0.035), up(a), up(b), shade(base, i % 2 ? 1.05 : 0.97)).tri(mid(0), b, a, C.steelDark);
    m.poly([a, b, up(b), up(a)], i % 3 === 1 ? C.rust : C.hullDark);
  });
  for (const [x, z] of [[-0.16, 0.13], [-0.16, -0.12], [0.18, 0.11], [0.11, -0.14]]) m.add(box(0.04, 0.012, 0.04, C.steelDark).move(x, lift(x, z) + 0.037, z));
  m.add(box(0.12, 0.012, 0.05, C.rust).rot(0, 25).move(-0.08, 0.068, 0.02));
  return m;
}

function gear(): Model {
  const color: Color = [0.58, 0.59, 0.66];
  const h = 0.09;
  const ring = (r0: number, r1: number, y0: number, y1: number, c: Color) => lathe([{ r: r0, y: y0, color: c }, { r: r0, y: y1, color: c }, { r: r1, y: y1, color: shade(c, 0.75) }, { r: r1, y: y0, color: c }, { r: r0, y: y0, color: c }], 24);
  const m = ring(0.185, 0.075, 0, h, color).add(ring(0.115, 0.07, 0, h + 0.03, C.hullMid));
  for (let i = 0; i < 8; i++) {
    m.add(prism([[-0.036, 0.25], [0.036, 0.25], [0.055, 0.17], [-0.055, 0.17]], 0.004, h - 0.004, shade(color, 0.96)).rot(0, i * 45));
  }
  return m;
}

/** A spool standing upright, wound with wire. */
function spool(flange: Color, r: number, turns: number, wound: Color, tail: boolean): Model {
  const m = new Model();
  const h = 0.32;
  const disc = (y: number) => lathe([{ r: 0, y, color: flange }, { r: 0.2, y, color: flange }, { r: 0.2, y: y + 0.035, color: shade(flange, 1.1) }, { r: 0.07, y: y + 0.035, color: C.black }, { r: 0.06, y: y + 0.02, color: C.black }, { r: 0, y: y + 0.02, color: C.black }], 14);
  m.add(disc(0), disc(h - 0.035));
  const profile = [];
  for (let i = 0; i < turns; i++) {
    const y = 0.035 + ((h - 0.07) * i) / turns;
    const step = (h - 0.07) / turns;
    const c = shade(wound, i % 2 ? 0.88 : 1.06);
    profile.push({ r: r - 0.022, y, color: c }, { r, y: y + step * 0.3, color: c }, { r, y: y + step * 0.7, color: shade(c, 0.85) });
  }
  m.add(lathe([...profile, { r: r - 0.022, y: h - 0.035, color: wound }], 14));
  if (tail) m.add(tube([[0.1, 0.1, r - 0.02], [0.2, 0.05, r + 0.02], [0.27, 0.018, 0.08], [0.25, 0.018, -0.05]], 0.014, 5, wound));
  return m;
}

function circuit(): Model {
  const green: Color = [0.16, 0.5, 0.29];
  const m = box(0.5, 0.03, 0.38, green).move(0, 0.03, 0);
  const on = (w: number, h: number, d: number, x: number, z: number, c: Color) => m.add(box(w, h, d, c).move(x, 0.045 + h / 2 - 0.002, z));
  on(0.15, 0.04, 0.15, -0.03, 0.02, C.black);
  on(0.06, 0.006, 0.06, -0.03, 0.02, C.black);
  const line: Color = [0.42, 0.78, 0.46];
  for (const [w, d, x, z] of [[0.012, 0.09, -0.07, -0.1], [0.012, 0.09, 0.01, -0.1], [0.14, 0.012, 0.12, 0.05], [0.14, 0.012, 0.12, -0.01], [0.12, 0.012, -0.16, 0.04], [0.012, 0.08, -0.03, 0.13]]) on(w, 0.006, d, x, z, line);
  on(0.07, 0.05, 0.05, 0.17, 0.13, S.accent);
  on(0.05, 0.06, 0.05, -0.19, 0.13, C.hull);
  on(0.05, 0.06, 0.05, -0.19, -0.12, C.hull);
  on(0.09, 0.035, 0.05, 0.16, -0.12, C.black);
  for (let i = 0; i < 6; i++) on(0.028, 0.008, 0.045, -0.12 + i * 0.045, 0.165, S.accent);
  return m;
}

function dataCore(): Model {
  const m = block(0.42, 0.3, 0.36, S.panel, { chamfer: 0.05, bevel: 0.04, top: C.hullDark });
  m.add(box(0.3, 0.18, 0.02, C.black).move(0, 0.15, 0.176), box(0.25, 0.12, 0.02, S.cyan, true).move(0, 0.15, 0.182));
  // The screen's readout.
  for (const [x, y, w] of [[-0.06, 0.18, 0.07], [0.05, 0.18, 0.08], [-0.04, 0.15, 0.11], [0.06, 0.12, 0.05], [-0.05, 0.12, 0.08]]) m.add(box(w, 0.014, 0.01, C.glass).move(x, y, 0.19));
  m.add(box(0.02, 0.16, 0.2, C.black).move(0.206, 0.15, 0), box(0.02, 0.05, 0.14, S.cyan, true).move(0.21, 0.17, 0));
  m.add(prism(octagon(0.09), 0.295, 0.31, C.black), prism(octagon(0.06), 0.3, 0.316, S.cyan));
  for (const t of m.tris) if (t.color === S.cyan) t.glow = true;
  for (const x of [-1, 1]) m.add(box(0.05, 0.04, 0.3, S.accent).move(x * 0.13, 0.015, 0));
  return m;
}

function processor(): Model {
  const m = block(0.36, 0.07, 0.36, C.black, { chamfer: 0.03, bevel: 0.015, top: [0.24, 0.25, 0.3] }).move(0, 0.03, 0);
  m.add(box(0.2, 0.014, 0.2, C.hullDark).move(0, 0.104, 0), box(0.03, 0.01, 0.03, S.accent).move(-0.13, 0.102, 0.13));
  for (let a = 0; a < 360; a += 90)
    for (let i = 0; i < 6; i++) {
      const x = -0.135 + i * 0.054;
      m.add(new Model().add(box(0.026, 0.014, 0.05, C.hull).move(x, 0.06, 0.2), box(0.026, 0.06, 0.014, C.hull).move(x, 0.03, 0.225)).rot(0, a));
    }
  return m;
}

function solarCell(): Model {
  const m = box(0.46, 0.04, 0.4, C.hull).move(0, 0.03, 0);
  const cell = (x: number, z: number, i: number) => m.add(box(0.13, 0.01, 0.11, i % 2 ? C.solar : C.solarDark).move(x, 0.05, z));
  m.add(box(0.42, 0.008, 0.36, C.solarLine).move(0, 0.049, 0));
  for (let i = 0; i < 9; i++) cell((Math.floor(i / 3) - 1) * 0.137, ((i % 3) - 1) * 0.117, i);
  for (const x of [-1, 1]) m.add(box(0.05, 0.03, 0.06, S.accent).move(x * 0.225, 0.03, 0));
  return m;
}

function alloyFrame(): Model {
  const m = new Model();
  const [k, h, t] = [0.18, 0.4, 0.045];
  const light: Color = [0.7, 0.74, 0.82];
  const P = (x: number, y: number, z: number): V3 => [x * k, t / 2 + y * (h - t), z * k];
  for (const s of [-1, 1])
    for (const y of [0, 1]) m.add(bar(P(-1, y, s), P(1, y, s), t, t, light), bar(P(s, y, -1), P(s, y, 1), t, t, light));
  for (const x of [-1, 1]) for (const z of [-1, 1]) m.add(bar(P(x, 0, z), P(x, 1, z), t * 0.98, t * 0.98, C.hullMid, [1, 0, 0]), box(0.07, 0.07, 0.07, C.hullDark).move(...P(x, 0, z)), box(0.07, 0.07, 0.07, C.hullDark).move(...P(x, 1, z)));
  for (const s of [-1, 1]) {
    m.add(bar(P(-1, 0, s), P(1, 1, s), 0.024, 0.024, C.steel, [0, 0, 1]), bar(P(s, 0, 1), P(s, 1, -1), 0.024, 0.024, C.steel, [1, 0, 0]));
  }
  return m;
}

function fuelCell(): Model {
  const cap = C.hullMid;
  const m = lathe(
    [
      { r: 0, y: 0, color: C.steelDark }, { r: 0.12, y: 0, color: C.steelDark }, { r: 0.135, y: 0.02, color: cap }, { r: 0.135, y: 0.08, color: C.black },
      { r: 0.112, y: 0.085, color: S.cyan, glow: true }, { r: 0.112, y: 0.32, color: C.black }, { r: 0.135, y: 0.325, color: cap },
      { r: 0.135, y: 0.385, color: shade(cap, 1.15) }, { r: 0.11, y: 0.41, color: C.steelDark }, { r: 0.06, y: 0.41, color: C.hull },
      { r: 0.06, y: 0.44, color: C.hull }, { r: 0, y: 0.44, color: C.hull },
    ],
    12,
  );
  for (let i = 0; i < 4; i++) m.add(box(0.03, 0.25, 0.025, C.hullDark).move(0, 0.2, 0.118).rot(0, 15 + i * 90));
  m.add(box(0.07, 0.04, 0.02, S.accent).move(0, 0.05, 0.13));
  return m;
}

const GROUP = 'Items';
export const ITEMS: CatalogEntry[] = (
  [
    ['iron', () => ore(401, [0.44, 0.45, 0.51]), 85],
    ['copper', () => ore(402, [0.78, 0.38, 0.29]), 165],
    ['gold', () => ore(403, [0.94, 0.7, 0.22]), 244],
    ['silicon', silicon, 323],
    ['scrap_plate', scrapPlate, 433],
    ['gear', gear, 513],
    ['wire', () => spool(C.hullDark, 0.15, 5, S.copper, true), 592],
    ['circuit', circuit, 672],
    ['data_core', dataCore, 751],
    ['steel_plate', () => plate([0.66, 0.68, 0.75], 0.5, 0.4, C.hullDark), 861],
    ['copper_coil', () => spool(S.copperDark, 0.175, 7, [0.86, 0.5, 0.28], false), 941],
    ['processor', processor, 1020],
    ['solar_cell', solarCell, 1099],
    ['alloy_frame', alloyFrame, 1178],
    ['fuel_cell', fuelCell, 1257],
  ] as [string, () => Model, number][]
).map(([name, recipe, x]) => ({ name, folder: 'items', group: GROUP, recipe, sheet: [x, 692] }));
