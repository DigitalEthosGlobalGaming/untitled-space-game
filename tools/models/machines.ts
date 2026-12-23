/** Row 3 of the concept sheet: engines, tanks, panels, pipes, dishes, cells, crates and radiators. */
import { type Color, Model, type V3, bar, box, lathe, lerp3, rng, shell, tube } from './geom';
import { facetArc, wires } from './hull';
import { C, rusty, vary } from './palette';

/** An engine bell lying on its side, opening towards +Z, with its housing torn off behind. */
function engine(seed: number, segs: number, shards: number, band: Color): Model {
  const rand = rng(seed);
  const m = lathe(
    [
      { r: 0, y: 0.3, color: C.steelDark }, { r: 0.4, y: 0.3, color: C.hullDark }, { r: 0.42, y: 0.42, color: band },
      { r: 0.42, y: 0.52, color: C.steel }, { r: 0.3, y: 0.66, color: C.steelDark }, { r: 0.42, y: 0.92, color: C.steel },
      { r: 0.55, y: 1.22, color: C.hullMid }, { r: 0.58, y: 1.3, color: C.hullMid }, { r: 0.51, y: 1.3, color: C.black },
      { r: 0.36, y: 0.95, color: C.black }, { r: 0.2, y: 0.72, color: C.black }, { r: 0, y: 0.72, color: C.black },
    ],
    segs,
  );
  for (let i = 0; i < shards; i++) {
    const a = ((i + 0.5) / shards) * Math.PI * 2;
    const [r1, y1] = [rand(0.34, 0.5), rand(-0.12, 0.12)];
    const up: V3 = [Math.cos(a), 0, Math.sin(a)];
    m.add(bar([up[0] * 0.38, 0.36, up[2] * 0.38], [up[0] * r1, y1, up[2] * r1], 0.2, 0.05, vary(i % 3 ? C.steel : C.rust, rand), up));
  }
  m.add(box(0.3, 0.3, 0.3, C.steelDark).move(0, 0.2, 0));
  m.add(wires([0.1, 0.1, 0.1], [0, -0.9, 0.2], 3, 0.3, rand));
  return m.rot(90, 0, 0).ground();
}

export const engineA = (): Model => engine(41, 10, 9, C.yellow);
export const engineB = (): Model => engine(42, 8, 6, C.wireRed).scale(0.82);

/** A ruptured pressure tank lying on its side along Z. */
function tank(seed: number, L: number, hole: { u: number; v: number; r: number }): Model {
  const rand = rng(seed);
  const m = new Model();
  const R = 0.46;
  const prof: [number, number][] = [[0.18, 0], [0.38, 0.09], [R, 0.24], [R, L - 0.24], [0.38, L - 0.09], [0.18, L]];
  const knots = [0, 2 / 22, 4 / 22, 18 / 22, 20 / 22, 1];
  const wob = Array.from({ length: 10 }, () => rand(0.6, 1.35));
  m.add(shell({
    nu: 20, nv: 22, thickness: 0.05, rand, closedU: true, jitterV: 0.7,
    jitterAt: (_u, v) => v > 6.5 / 22 && v < 15.5 / 22,
    at: (u, v) => {
      const vv = Math.min(0.9999, Math.max(0, v));
      const i = Math.max(0, knots.findIndex((k) => k > vv) - 1);
      const t = (vv - knots[i]) / (knots[i + 1] - knots[i]);
      const r = prof[i][0] + (prof[i + 1][0] - prof[i][0]) * t;
      const y = prof[i][1] + (prof[i + 1][1] - prof[i][1]) * t;
      const [x, z] = facetArc(((u % 1) + 1) % 1, 10, 360, 0, r);
      return [x, y, z];
    },
    keep: (u, v) => {
      const du = ((((u - hole.u + 0.5) % 1) + 1) % 1) - 0.5;
      const dv = v - hole.v;
      const a = Math.floor(((Math.atan2(dv, du) / Math.PI + 1) / 2) * 9.99);
      return Math.hypot(du * 2.4, dv * 1.15) > hole.r * wob[a];
    },
    color: (_u, v, ring) => {
      if (ring === 0 && v > 0.1 && v < 0.9 && rand() < 0.6) return vary(rand() < 0.4 ? C.rust : C.hullDark, rand);
      if ((v > 4 / 22 && v < 6 / 22) || (v > 16 / 22 && v < 18 / 22)) return vary(C.yellow, rand, 0.03);
      return vary(v < 4 / 22 || v > 18 / 22 ? C.hullMid : C.hull, rand, 0.02);
    },
    inside: C.black,
    edge: C.steelDark,
  }));
  for (const [y, s] of [[0, -1], [L, 1]] as const)
    m.add(
      lathe(
        s > 0
          ? [{ r: 0.2, y: y - 0.05, color: C.steel }, { r: 0.2, y: y + 0.06, color: C.steelDark }, { r: 0.1, y: y + 0.06, color: C.black }, { r: 0, y: y + 0.03, color: C.black }]
          : [{ r: 0, y: y - 0.03, color: C.black }, { r: 0.1, y: y - 0.06, color: C.steelDark }, { r: 0.2, y: y - 0.06, color: C.steel }, { r: 0.2, y: y + 0.05, color: C.steel }],
        10,
      ),
    );
  // Something to see through the hole.
  m.add(tube([[0, 0.15, 0], [0, L - 0.15, 0]], 0.12, 6, C.steelDark));
  return m.rot(90, 0, 0).ground();
}

export const tankA = (): Model => tank(43, 1.25, { u: 0.17, v: 0.52, r: 0.2 });
export const tankB = (): Model => tank(44, 1.3, { u: 0.2, v: 0.5, r: 0.34 });

/** A folding solar wing: panels of cells, the far ones broken off. */
function solarWing(seed: number, panels: number, broken: (p: number, i: number, j: number) => boolean): Model {
  const rand = rng(seed);
  const m = new Model();
  const [cw, cl, nx, nz] = [0.2, 0.2, 3, 3];
  const [W, L] = [nx * cw, nz * cl];
  for (let p = 0; p < panels; p++) {
    const part = new Model();
    let left = 0;
    for (let i = 0; i < nx; i++)
      for (let j = 0; j < nz; j++) {
        if (broken(p, i, j)) continue;
        left++;
        const [x, z] = [(i - (nx - 1) / 2) * cw, (j - (nz - 1) / 2) * cl];
        part.add(box(cw, 0.035, cl, C.solarLine).move(x, 0, z));
        const c = vary((i + j) % 2 ? C.solar : C.solarDark, rand, 0.08);
        const [a, b, y] = [cw / 2 - 0.012, cl / 2 - 0.012, 0.0185];
        part.poly([[x - a, y, z + b], [x + a, y, z + b], [x + a, y, z - b], [x - a, y, z - b]], c);
        const torn = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => {
          const [ni, nj] = [i + dx, j + dz];
          return ni >= 0 && nj >= 0 && ni < nx && nj < nz && broken(p, ni, nj);
        });
        if (torn) {
          const e = rand(0.05, 0.14);
          part.add(box(cw * 0.7, 0.03, e, C.solarDark).rot(0, rand(-40, 40)).move(x + rand(-0.05, 0.05), 0, z + cl * 0.55));
        }
      }
    if (left === nx * nz) {
      const [x, z] = [W / 2 + 0.02, L / 2 + 0.02];
      for (const s of [-1, 1]) {
        part.add(bar([s * x, 0, -z], [s * x, 0, z], 0.05, 0.06, C.hull));
        part.add(bar([-x, 0, s * z], [x, 0, s * z], 0.05, 0.06, C.hull));
      }
    }
    m.add(part.rot(0, 0, p % 2 ? 9 : -9).move((p + 0.5) * (W + 0.09), 0.16, 0));
  }
  return m;
}

export function solarA(): Model {
  // Long axis along X; the boom runs across its near end.
  const m = solarWing(45, 3, (p, i, j) => p === 2 && (i === 2 ? j !== 0 : i === 1 && j === 2));
  m.add(bar([-0.1, 0.17, 0.75], [-0.1, 0.17, -0.55], 0.13, 0.13, C.hullMid));
  m.add(box(0.2, 0.2, 0.16, C.hull).move(-0.1, 0.17, 0.62), box(0.2, 0.2, 0.16, C.hull).move(-0.1, 0.17, -0.45));
  return m;
}

export const solarB = (): Model => solarWing(46, 3, (p, i, j) => (p === 2 && i + j > 1) || (p === 1 && i === 2 && j === 2));

function pipeRun(path: V3[], r: number, flanges: number[]): Model {
  const m = tube(path, r, 8, C.steel, C.black);
  for (const t of flanges) {
    const i = Math.min(path.length - 2, Math.floor(t));
    const p = (k: number): V3 => lerp3(path[i], path[i + 1], t - i + k);
    m.add(tube([p(-0.03), p(0.03)], r * 1.35, 8, C.hullMid));
  }
  return m;
}

export function pipesBent(): Model {
  const rand = rng(47);
  const m = new Model();
  m.add(pipeRun([[-0.85, 0.5, -0.2], [0, 0.5, -0.2], [0.18, 0.4, 0], [0.3, 0.14, 0.12], [0.95, 0.14, 0.12]], 0.1, [0.1, 0.85, 3.85]));
  m.add(pipeRun([[-0.75, 0.26, 0.22], [-0.1, 0.26, 0.22], [0.05, 0.13, 0.42], [0.8, 0.13, 0.42]], 0.09, [0.12, 0.8, 2.8]));
  m.add(pipeRun([[-0.35, 0.12, 0.62], [-0.3, 0.12, 0.62], [-0.05, 0.12, 0.75], [0.5, 0.12, 0.75]], 0.075, [2.8]));
  m.add(pipeRun([[0.42, 0.13, -0.18], [0.42, 0.13, -0.7], [0.42, 0.25, -0.85], [0.42, 0.78, -0.85]], 0.1, [0.15, 2.8]));
  m.add(wires([0.97, 0.14, 0.12], [0.9, 0, 0.1], 4, 0.3, rand, 0.02));
  m.add(wires([0.82, 0.13, 0.42], [0.9, 0, 0.1], 3, 0.25, rand, 0.02));
  m.add(wires([0.42, 0.8, -0.85], [0, 0.8, 0], 2, 0.15, rand, 0.02));
  return m;
}

/** A dish facing +Y before it is turned. */
function dish(seed: number, R: number, chip: boolean): Model {
  const rand = rng(seed);
  const m = shell({
    nu: 14, nv: 4, thickness: 0.035, rand, closedU: true,
    at: (u, v) => {
      const a = -u * Math.PI * 2;
      const r = 0.06 * R + v * R * 0.94;
      return [Math.cos(a) * r, 0.38 * R * (r / R) ** 2, Math.sin(a) * r];
    },
    keep: (u, v) => !chip || v < 0.72 || Math.abs((((u % 1) + 1) % 1) - 0.86) > 0.07,
    color: rusty(C.hull, rand, 0.14),
    inside: C.hullDark,
    edge: C.hullMid,
  });
  const tip: V3 = [0, R * 0.72, 0];
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + 0.4;
    m.add(bar([Math.cos(a) * R * 0.72, R * 0.2, Math.sin(a) * R * 0.72], tip, 0.03, 0.03, C.steel));
  }
  m.add(box(0.1, 0.13, 0.1, C.steelDark).move(...tip), box(0.18, 0.16, 0.18, C.hullDark).move(0, -0.06, 0));
  return m;
}

export function dishA(): Model {
  const m = dish(48, 0.62, false).rot(56, -8, 0).move(0, 0.78, 0);
  m.add(bar([0, 0.05, -0.18], [0, 0.72, -0.08], 0.1, 0.1, C.steel), box(0.42, 0.09, 0.42, C.hullDark).move(0, 0.045, -0.18));
  m.add(bar([0.16, 0.08, -0.3], [0.02, 0.5, -0.12], 0.05, 0.05, C.steelDark));
  return m;
}

export function dishB(): Model {
  const m = dish(49, 0.42, true).rot(35, 40, -30).move(0.1, 0.55, 0);
  const [a, b]: V3[] = [[-0.15, 0.12, 0.85], [0.1, 0.72, -0.72]];
  m.add(bar(a, b, 0.055, 0.055, C.steel));
  m.add(bar([-0.35, 0.05, 0.5], [0.22, 0.35, 0.62], 0.045, 0.045, C.steel));
  m.add(bar([0.1, 0.1, 0.8], [-0.32, 0.35, 0.45], 0.045, 0.045, C.steelDark));
  m.add(bar([-0.2, 0.78, -0.5], [0.3, 0.55, -0.72], 0.045, 0.045, C.steel));
  for (const p of [a, b]) m.add(box(0.11, 0.11, 0.11, C.hullDark).move(...p));
  return m;
}

const cellCap = (y: number): Model =>
  lathe(
    [
      { r: 0, y: 0, color: C.steelDark }, { r: 0.27, y: 0, color: C.hullMid }, { r: 0.31, y: 0.05, color: C.hull },
      { r: 0.31, y: 0.16, color: C.hullMid }, { r: 0.26, y: 0.22, color: C.hullDark }, { r: 0, y: 0.22, color: C.hullDark },
    ],
    8,
  ).move(0, y, 0);

/** A standing power cell: capped ends, corner posts, something glowing inside. */
function cell(seed: number, knob: Color): Model {
  const rand = rng(seed);
  const m = new Model().add(cellCap(0), cellCap(0.62));
  m.add(lathe([{ r: 0.235, y: 0.2, color: C.glass }, { r: 0.235, y: 0.64, color: C.glass }], 8));
  for (let i = 0; i < 8; i++) {
    const a = ((i + 0.5) / 8) * Math.PI * 2;
    const [x, z] = [Math.cos(a), Math.sin(a)];
    if (i % 2) m.add(bar([x * 0.26, 0.2, z * 0.26], [x * 0.26, 0.64, z * 0.26], 0.07, 0.05, C.steel, [x, 0, z]));
    else {
      const w = rand(0.05, 0.08);
      const [y0, y1] = [rand(0.24, 0.32), rand(0.46, 0.6)];
      m.add(bar([x * 0.222, y0, z * 0.222], [x * 0.222, y1, z * 0.222], w, 0.025, C.teal, [x, 0, z], true));
      m.add(bar([x * 0.222, y1 + 0.03, z * 0.222], [x * 0.222, 0.63, z * 0.222], w * 0.6, 0.02, C.teal, [x, 0, z], true));
    }
  }
  for (const y of [0.1, 0.72]) m.add(lathe([{ r: 0.32, y, color: C.yellow }, { r: 0.32, y: y + 0.035, color: C.yellow }], 8));
  m.add(lathe([{ r: 0.14, y: 0.84, color: C.steel }, { r: 0.14, y: 0.9, color: knob }, { r: 0.09, y: 0.94, color: knob }, { r: 0, y: 0.94, color: knob }], 8));
  return m;
}

export const cellA = (): Model => cell(50, C.teal);
export const cellB = (): Model => cell(51, C.amber);
export const cellC = (): Model => cell(52, C.hullDark).rot(90, 0, 0).ground();

/** A cargo crate: thin walls in a frame, blown open. */
function crate(seed: number, s: number, h: number, open: boolean, hole: number): Model {
  const rand = rng(seed);
  const m = new Model();
  const wall = (tornTop: number, burst: number): Model => {
    const nib = Array.from({ length: 6 }, (_, i) => tornTop * Math.max(0, 1 - Math.abs(i - 2.5) / 3) * rand(0.5, 1.2));
    return shell({
      nu: 8, nv: 8, thickness: 0.05, rand, jitterU: 0.4, jitterV: 0.4,
      at: (u, v) => [(u - 0.5) * s, v * h, 0],
      keep: (u, v) => v < 1 - nib[Math.min(5, Math.floor(u * 6))] && Math.hypot(u - 0.42, v - 0.62) > burst * rand(0.7, 1.3),
      color: (_u, _v, ring) => vary(burst + tornTop > 0 && ring === 0 && rand() < 0.35 ? C.rust : C.hullMid, rand, 0.02),
      inside: C.inside,
      edge: C.steelDark,
    });
  };
  for (let i = 0; i < 4; i++) {
    const front = i < 2;
    m.add(wall(open && front ? 0.5 : 0, !open && i === 1 ? hole : 0).move(0, 0, s / 2).rot(0, i * 90, 0));
  }
  m.add(box(s - 0.04, 0.06, s - 0.04, C.steelDark).move(0, 0.05, 0));
  if (!open)
    m.add(
      shell({
        nu: 8, nv: 8, thickness: 0.05, rand, jitterU: 0.4, jitterV: 0.4,
        at: (u, v) => [(v - 0.5) * s, h, (u - 0.5) * s],
        keep: (u, v) => Math.hypot(u - 0.7, v - 0.62) > hole * rand(0.8, 1.2),
        color: (_u, _v, ring) => vary(ring === 0 && rand() < 0.35 ? C.rust : C.hull, rand, 0.02),
        inside: C.inside,
        edge: C.steelDark,
      }),
    );
  const [e, t] = [s / 2, 0.09];
  for (const [x, z] of [[-e, -e], [e, -e], [e, e], [-e, e]]) {
    m.add(bar([x, 0, z], [x, h + 0.03, z], t, t, C.hull));
    for (const y of [0.04, h]) m.add(bar([x, y, z], [z, y, -x], t * 0.9, t * 0.9, y > 0.1 ? C.hull : C.hullDark));
  }
  return m;
}

export const crateA = (): Model => crate(53, 0.95, 0.85, false, 0.2);
export const crateB = (): Model => crate(54, 0.72, 0.68, true, 0);

export function radiator(): Model {
  const rand = rng(55);
  const m = new Model();
  const [L, H] = [1.6, 0.82];
  m.add(box(0.06, H * 0.86, L - 0.1, C.black).move(0, H / 2, 0));
  for (let i = 0; i < 22; i++) {
    const z = -L / 2 + 0.1 + ((L - 0.2) * i) / 21;
    m.add(box(0.2, H * 0.84, 0.032, vary(C.steelDark, rand, 0.1)).move(0, H / 2, z));
  }
  for (const y of [0.05, H - 0.05]) m.add(box(0.24, 0.1, L, C.hullMid).move(0, y, 0));
  for (const z of [-L / 2, -0.12, L / 2]) m.add(box(0.27, H + 0.06, 0.1, C.steel).move(0, H / 2, z));
  m.add(tube([[0, 0.2, L / 2], [0, 0.2, L / 2 + 0.16]], 0.07, 8, C.hullMid, C.black));
  m.add(tube([[0, H - 0.2, -L / 2], [0, H - 0.2, -L / 2 - 0.14]], 0.07, 8, C.hullMid, C.black));
  return m.rot(0, 90, 0);
}

export function engineBlock(): Model {
  const m = new Model();
  const L = 1.05;
  m.add(box(L, 0.3, 0.42, C.hullMid).move(0, 0.27, 0), box(L * 0.94, 0.14, 0.32, C.hull).move(0, 0.48, 0));
  for (let i = 0; i < 5; i++) {
    const x = -L / 2 + 0.14 + i * 0.19;
    m.add(box(0.09, 0.04, 0.24, C.black).move(x, 0.555, 0));
    m.add(tube([[x, 0.3, 0.18], [x, 0.26, 0.32], [x, 0.03, 0.36]], 0.055, 6, C.steel, C.black));
  }
  m.add(tube([[L / 2, 0.29, 0], [L / 2 + 0.16, 0.29, 0]], 0.13, 8, C.steel));
  m.add(tube([[L / 2 + 0.16, 0.29, 0], [L / 2 + 0.24, 0.29, 0]], 0.16, 8, C.hullMid, C.black));
  m.add(box(0.06, 0.36, 0.48, C.hullDark).move(-L / 2, 0.27, 0));
  return m;
}
