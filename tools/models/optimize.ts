/**
 * Turns a recipe's model into what the game draws: the same model without the triangles nobody can see
 * (level 0), and two coarser ones for when the camera is further away (levels 1 and 2). When each is
 * shown: src/render/modelLevels.ts.
 */
import { MeshoptSimplifier } from 'three/examples/jsm/libs/meshopt_simplifier.module.js';
import { type Color, Model, type Tri, type V3, cross, len, sub } from './geom';
import { difference, roughlyVisible, visible } from './visibility';

/**
 * What the coarser levels may change: `error` is how far a surface may move, in tiles as seen in the
 * game, and the smallest part that stays; `least` is the share of level 0 to stop at even if more could go;
 * `off` is how different it may look (see `difference`). If a level looks too different, it gets a smaller error.
 */
const LEVELS = [
  { error: 0.022, least: 0.3, off: 0.045 },
  { error: 0.05, least: 0.08, off: 0.075 },
];
/** Smaller models than this skip the coarser levels: there is nothing to win. */
const WORTH_IT = 24;
/** A coarser level must save at least this share of the one before it, or that one is used again. */
const MIN_SAVING = 0.12;
/** What glows is a landmark: it may change less (share of `error`) and is never dropped for being small. */
const GLOW_ERROR = 0.4;
/** ... and at least this share of its area must still show. */
const GLOW_KEPT = 0.4;
/** A level's bounds may be smaller by this many times its error (antennas and points go first). */
const SHRINK = 3;
/** What to multiply the error by, for a level that came out badly. */
const BACK_OFF = 0.7;
/** How much a colour difference counts as distance (tiles per full step of a channel). */
const COLOR_WEIGHT = 0.2;
/** Exact merging of triangles in one plane: only rounding noise may move. */
const EXACT = 1e-5;

export interface OptimizeOptions {
  /** Size in the game relative to the recipe: a model drawn at half size may lose twice as much. */
  scale?: number;
  /** It stands on a floor, so the faces its base rests on never show. */
  grounded?: boolean;
  /** Its ends (±X, or all four sides) meet the next piece: their outline is the same at every level. */
  flush?: 'x' | 'xz';
  /** Multiplies the error the coarser levels may make, for a model that suffers more than most. */
  detail?: number;
}

interface Mesh {
  index: Uint32Array;
  position: Float32Array;
  color: Float32Array;
}

/** Indexed by place and colour, so that surfaces of one colour are joined and edges between colours are seams. */
function mesh(tris: readonly Tri[]): Mesh {
  const seen = new Map<string, number>();
  const [index, position, color]: number[][] = [[], [], []];
  for (const t of tris)
    for (const p of [t.a, t.b, t.c]) {
      const key = [...p.map((v) => v.toFixed(5)), ...t.color.map((v) => v.toFixed(3))].join();
      let v = seen.get(key);
      if (v === undefined) {
        seen.set(key, (v = seen.size));
        position.push(...p);
        color.push(...t.color);
      }
      index.push(v);
    }
  return { index: new Uint32Array(index), position: new Float32Array(position), color: new Float32Array(color) };
}

/** The colour two corners agree on, or the one between the others: corners differ where colours were joined. */
function common(a: Color, b: Color, c: Color): Color {
  const off = (p: Color, q: Color): number => Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) + Math.abs(p[2] - q[2]);
  const [ab, bc, ca] = [off(a, b), off(b, c), off(c, a)];
  const least = Math.min(ab + ca, ab + bc, bc + ca);
  return least === ab + ca ? a : least === ab + bc ? b : c;
}

function triangles(m: Mesh, index: Uint32Array, glow: boolean): Tri[] {
  const at = (from: Float32Array, v: number): V3 => [from[v * 3], from[v * 3 + 1], from[v * 3 + 2]];
  const out: Tri[] = [];
  for (let i = 0; i < index.length; i += 3) {
    const [a, b, c] = [index[i], index[i + 1], index[i + 2]];
    const t = { a: at(m.position, a), b: at(m.position, b), c: at(m.position, c), color: common(at(m.color, a), at(m.color, b), at(m.color, c)), glow };
    if (len(cross(sub(t.b, t.a), sub(t.c, t.a))) > 1e-7) out.push(t);
  }
  return out;
}

/** Vertices that must stay where they are. */
function locked(m: Mesh, flush: OptimizeOptions['flush']): Uint8Array | null {
  if (!flush) return null;
  const lock = new Uint8Array(m.position.length / 3);
  for (const axis of flush === 'x' ? [0] : [0, 2]) {
    let reach = 0;
    for (let i = axis; i < m.position.length; i += 3) reach = Math.max(reach, Math.abs(m.position[i]));
    for (let v = 0; v < lock.length; v++) if (Math.abs(m.position[v * 3 + axis]) > reach - 1e-4) lock[v] = 1;
  }
  return lock;
}

/** Joins triangles where that changes nothing. Colour edges and open edges stay. */
function merged(tris: readonly Tri[], glow: boolean): Tri[] {
  const m = mesh(tris);
  return triangles(m, MeshoptSimplifier.simplify(m.index, m.position, 3, 0, EXACT, ['ErrorAbsolute'])[0], glow);
}

function coarser(tris: readonly Tri[], glow: boolean, error: number, least: number, o: OptimizeOptions): Tri[] {
  if (tris.length === 0) return [];
  const m = mesh(tris);
  const target = Math.ceil(tris.length * least) * 3;
  const flags = ['ErrorAbsolute', 'Permissive', ...(glow ? [] : ['Prune'])];
  const weights = [COLOR_WEIGHT, COLOR_WEIGHT, COLOR_WEIGHT];
  const [index] = MeshoptSimplifier.simplifyWithAttributes(m.index, m.position, 3, m.color, 3, weights, locked(m, o.flush), target, error, flags);
  return triangles(m, index, glow);
}

const split = (tris: readonly Tri[]): [flat: Tri[], glow: Tri[]] => [tris.filter((t) => !t.glow), tris.filter((t) => t.glow)];
const model = (...parts: Tri[][]): Model => {
  const m = new Model();
  m.tris = parts.flat();
  return m;
};

const area = (tris: readonly Tri[]): number => tris.reduce((sum, t) => sum + len(cross(sub(t.b, t.a), sub(t.c, t.a))) / 2, 0);

/** The model's levels, finest first. A level that would save too little is the one before it again. */
export async function optimize(source: Model, o: OptimizeOptions = {}): Promise<Model[]> {
  await MeshoptSimplifier.ready;
  const base = source.bounds().min[1] + 0.004;
  const standsOn = (t: Tri): boolean => !!o.grounded && Math.max(t.a[1], t.b[1], t.c[1]) < base;
  const [flat, glow] = split(visible(source.tris.filter((t) => !standsOn(t))));
  const levels = [model(merged(flat, false), merged(glow, true))];
  const [flat0, glow0] = split(levels[0].tris);
  const { min, max } = levels[0].bounds();
  /** Not good enough: it looks wrong, a surface that moved is in front of a lamp, or a whole side is gone. */
  const spoilt = (m: Model, error: number, off: number): boolean => {
    if (area(split(m.tris)[1]) < GLOW_KEPT * area(glow0)) return true;
    const b = m.bounds();
    if (!b.min.every((v, k) => v - min[k] <= error * SHRINK && max[k] - b.max[k] <= error * SHRINK)) return true;
    return difference(levels[0].tris, m.tris, error) > off;
  };
  const coarse = (level: (typeof LEVELS)[number]): Model => {
    const error = (level.error * (o.detail ?? 1)) / (o.scale ?? 1);
    for (let e = error, tries = 0; tries < 6; tries++, e *= BACK_OFF) {
      const tris = [...coarser(flat0, false, e, level.least, o), ...coarser(glow0, true, e * GLOW_ERROR, level.least, o)];
      // What has sunk to the floor would flicker with it.
      const m = model(roughlyVisible(tris.filter((t) => !standsOn(t)), error / 2));
      if (!spoilt(m, error, level.off)) return m;
    }
    return levels[0];
  };
  for (const level of LEVELS) {
    const last = levels[levels.length - 1];
    const next = levels[0].tris.length < WORTH_IT ? last : coarse(level);
    levels.push(next.tris.length > last.tris.length * (1 - MIN_SAVING) ? last : next);
  }
  return levels;
}
