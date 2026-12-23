/** Row 4 of the concept sheet: asteroids, from smooth boulders to pitted ones and rubble. */
import { type Color, Model, type Rand, type V3, add, convex, dot, icosphere, lathe, len, mul, norm, rng, shade, sub } from './geom';
import { C, vary } from './palette';

function randomDir(rand: Rand): V3 {
  for (;;) {
    const p: V3 = [rand(-1, 1), rand(-1, 1), rand(-1, 1)];
    const l = len(p);
    if (l > 0.1 && l < 1) return norm(p);
  }
}

/** A boulder cut from evenly spread flat faces. */
export function gem(rand: Rand, r: number, faces: number, stretch: V3 = [1, 1, 1], color: Color = C.rock): Model {
  const planes: { n: V3; d: number }[] = [];
  const spin = rand(0, Math.PI * 2);
  for (let i = 0; i < faces; i++) {
    // Fibonacci sphere, shaken.
    const y = 1 - (2 * (i + 0.5)) / faces;
    const a = spin + i * 2.399963;
    const s = Math.sqrt(1 - y * y);
    const shake = mul(randomDir(rand), 0.28);
    planes.push({ n: norm(add([Math.cos(a) * s, y, Math.sin(a) * s], shake)), d: r * rand(0.88, 1) });
  }
  return convex(planes, () => vary(color, rand, 0.05)).map((p) => [p[0] * stretch[0], p[1] * stretch[1], p[2] * stretch[2]]);
}

interface PittedOptions {
  r: number;
  subdiv: number;
  pits: number;
  pitSize: [number, number];
  depth: number;
  rough: number;
  color: Color;
}

/** A rock with pits; the pit floors are darker. */
function pitted(rand: Rand, o: PittedOptions): Model {
  const pits = Array.from({ length: o.pits }, (_, i) => {
    const y = 1 - (2 * (i + 0.5)) / o.pits;
    const s = Math.sqrt(1 - y * y);
    const c = norm(add([Math.cos(i * 2.4) * s, y, Math.sin(i * 2.4) * s], mul(randomDir(rand), 0.3)));
    return { c, size: rand(...o.pitSize) };
  });
  const lumps = Array.from({ length: 5 }, () => ({ c: randomDir(rand), h: rand(-0.1, 0.16) }));
  const seen = new Map<string, V3>();
  const depthAt = (d: V3): number => {
    let deep = 0;
    for (const p of pits) deep = Math.max(deep, Math.min(1, (1 - len(sub(d, p.c)) / p.size) * 2.6));
    return deep;
  };
  const point = (d: V3): V3 => {
    const key = d.map((x) => x.toFixed(5)).join();
    let p = seen.get(key);
    if (!p) {
      let k = 1 + rand(-o.rough, o.rough);
      for (const l of lumps) k += l.h * Math.max(0, dot(d, l.c)) ** 2;
      k -= depthAt(d) * o.depth;
      seen.set(key, (p = mul(d, o.r * k)));
    }
    return p;
  };
  const m = new Model();
  for (const [a, b, c] of icosphere(o.subdiv)) {
    const deep = depthAt(norm(add(add(a, b), c)));
    m.tri(point(a), point(b), point(c), vary(shade(o.color, deep > 0.5 ? 0.7 : 1), rand, 0.03));
  }
  return m;
}

export const rockA = (): Model => gem(rng(61), 0.72, 18, [1.05, 0.88, 1]).ground();
export function rockB(): Model {
  const rand = rng(62);
  return new Model()
    .add(gem(rand, 0.52, 20).move(0, 0.5, -0.1), gem(rand, 0.42, 18).move(-0.32, 0.4, 0.2), gem(rand, 0.4, 18).move(0.38, 0.36, 0.3))
    .ground();
}
export const rockC = (): Model => gem(rng(63), 0.52, 20, [1, 0.92, 1]).ground();
export function rockD(): Model {
  const rand = rng(64);
  return new Model()
    .add(
      gem(rand, 0.55, 20).move(0, 0.55, 0), gem(rand, 0.42, 18).move(0.05, 0.95, -0.1),
      gem(rand, 0.4, 18).move(0.38, 0.55, -0.15), gem(rand, 0.42, 18).move(-0.12, 0.4, 0.38), gem(rand, 0.36, 16).move(-0.35, 0.65, 0.05),
    )
    .ground();
}
export function rockE(): Model {
  const rand = rng(65);
  return new Model()
    .add(gem(rand, 0.44, 20, [1, 1.15, 1]).move(0, 0.55, -0.25), gem(rand, 0.36, 18).move(-0.42, 0.34, 0.3), gem(rand, 0.28, 16).move(0.45, 0.25, 0.28))
    .ground();
}
export const rockRough = (): Model =>
  pitted(rng(66), { r: 0.6, subdiv: 2, pits: 14, pitSize: [0.2, 0.42], depth: 0.13, rough: 0.09, color: C.rockPale })
    .map((p) => [p[0] * 0.9, p[1] * 1.08, p[2]])
    .ground();
export function rockPittedA(): Model {
  const rand = rng(67);
  const o = { subdiv: 3, pitSize: [0.3, 0.5] as [number, number], depth: 0.19, rough: 0.012, color: C.rock };
  return new Model().add(pitted(rand, { ...o, r: 0.58, pits: 15 }).move(0, 0.55, 0), pitted(rand, { ...o, subdiv: 2, r: 0.3, pits: 8 }).move(0.42, 0.26, 0.3)).ground();
}
export const rockPittedB = (): Model =>
  pitted(rng(68), { r: 0.58, subdiv: 3, pits: 20, pitSize: [0.24, 0.42], depth: 0.14, rough: 0.012, color: C.rock }).ground();

export const pebbleA = (): Model => gem(rng(71), 0.32, 16).ground();
export const pebbleB = (): Model => gem(rng(72), 0.26, 14, [1.1, 0.8, 1]).ground();
export const pebbleC = (): Model =>
  pitted(rng(73), { r: 0.3, subdiv: 2, pits: 12, pitSize: [0.25, 0.42], depth: 0.16, rough: 0.02, color: C.rock }).ground();

function scatter(rand: Rand, spots: [number, number, number][], stone: (r: number) => Model): Model {
  const m = new Model();
  for (const [x, z, r] of spots) m.add(stone(r).ground().rot(0, rand(0, 360)).move(x, 0, z));
  return m.ground();
}

export function rubbleA(): Model {
  const rand = rng(74);
  return scatter(rand, [[-0.25, 0.32, 0.3], [0.05, -0.55, 0.22], [0.5, 0.25, 0.16], [-0.55, -0.4, 0.11]], (r) =>
    pitted(rand, { r, subdiv: r > 0.2 ? 2 : 1, pits: 10, pitSize: [0.25, 0.45], depth: 0.14, rough: 0.03, color: C.rock }),
  );
}
export function rubbleB(): Model {
  const rand = rng(75);
  return scatter(
    rand,
    [[0, 0, 0.28], [-0.62, 0.12, 0.11], [-0.35, -0.5, 0.13], [0.42, -0.55, 0.11], [0.2, 0.5, 0.12], [0.6, 0.35, 0.06], [-0.2, 0.55, 0.07], [0.62, -0.1, 0.07]],
    (r) => gem(rand, r, r > 0.2 ? 18 : 12),
  );
}

/** A boulder with glowing crystals growing out of it. */
function crystalRock(seed: number, count: number): Model {
  const rand = rng(seed);
  const m = gem(rand, 0.5, 18, [1.05, 0.8, 1], C.rockPale);
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2 + rand(-0.4, 0.4);
    const lean = i === 0 ? 8 : rand(28, 60);
    const h = i === 0 ? 0.62 : rand(0.28, 0.5);
    const r = h * 0.2;
    const crystal = lathe(
      [{ r: 0, y: 0, color: C.teal, glow: true }, { r, y: 0.05, color: C.teal, glow: true }, { r: r * 0.85, y: h * 0.7, color: C.teal, glow: true }, { r: 0, y: h, color: C.teal, glow: true }],
      5,
    );
    for (const t of crystal.tris) t.color = vary(C.teal, rand, 0.18);
    m.add(crystal.move(0, 0.3, 0).rot(lean, (a * 180) / Math.PI));
  }
  return m.ground();
}
export const rockCrystalA = (): Model => crystalRock(76, 6);
export const rockCrystalB = (): Model => crystalRock(77, 4);
