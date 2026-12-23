/**
 * Which triangles of a model can be seen from outside it. Two tests, because each misses what the other
 * finds: drawing the model from many sides shows small gaps over large faces, and rays from points on a
 * triangle find faces smaller than a pixel. One that passes either test stays.
 */
import { type Tri, type V3, cross, dot, norm, sub } from './geom';

/** Pictures: how many sides, and the size of a pixel (model units; the closest view in the game has 0.005). */
const PICTURES = 48;
const PIXEL = 0.008;
/** Faces this close to the front one count as seen too: which of them wins is up to rounding. */
const TIE = 5e-4;

/** Rays: spacing of the sample points on a triangle (model units), and the most steps along one edge. */
const SPACING = 0.04;
const MAX_STEPS = 4;
const RAYS = 90;
/** Rays start this far above the face, so a face lying against another part counts as covered. */
const LIFT = 2e-4;
/** How far the outermost sample points stay inside the triangle's edges (fraction). */
const INSET = 0.002;
/** Most triangles in a leaf of the tree. */
const LEAF = 3;

/** Directions spread evenly over the sphere. */
const sphere = (n: number): V3[] =>
  Array.from({ length: n }, (_, i) => {
    const y = 1 - (2 * (i + 0.5)) / n;
    const r = Math.sqrt(1 - y * y);
    const a = i * Math.PI * (3 - Math.sqrt(5));
    return [Math.cos(a) * r, y, Math.sin(a) * r];
  });
const normal = (t: Tri): V3 => norm(cross(sub(t.b, t.a), sub(t.c, t.a)));
const VIEWS = sphere(PICTURES);
const DIRS = sphere(RAYS);

/** How far the model reaches from its origin. */
function reachOf(tris: readonly Tri[]): number {
  let most = 0;
  for (const t of tris) for (const p of [t.a, t.b, t.c]) most = Math.max(most, dot(p, p));
  return Math.sqrt(most);
}

/**
 * Draws the front of the triangles, seen from `view`, as a square of `size` pixels round the origin: calls
 * `hit` with triangle, pixel and depth (larger is closer) for all they cover. Return true to skip the rest
 * of that triangle.
 */
function draw(tris: readonly Tri[], normals: readonly V3[], view: V3, size: number, pixel: number, hit: (i: number, at: number, z: number) => boolean): void {
  const right = norm(cross([0, 1, 0], view));
  const up = cross(view, right);
  const half = size / 2;
  for (let i = 0; i < tris.length; i++) {
    if (dot(normals[i], view) <= 1e-6) continue;
    const { a, b, c } = tris[i];
    const ax = dot(a, right) / pixel + half;
    const ay = dot(a, up) / pixel + half;
    const bx = dot(b, right) / pixel + half;
    const by = dot(b, up) / pixel + half;
    const cx = dot(c, right) / pixel + half;
    const cy = dot(c, up) / pixel + half;
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (area < 1e-9) continue;
    const cz = dot(c, view);
    const az = dot(a, view) - cz;
    const bz = dot(b, view) - cz;
    // How much of corners a and b one pixel to the right, and one up, adds.
    const ux = (by - cy) / area;
    const uy = (cx - bx) / area;
    const vx = (cy - ay) / area;
    const vy = (ax - cx) / area;
    const x0 = Math.floor(Math.min(ax, bx, cx));
    const x1 = Math.ceil(Math.max(ax, bx, cx));
    const y1 = Math.ceil(Math.max(ay, by, cy));
    pixels: for (let y = Math.floor(Math.min(ay, by, cy)); y < y1; y++) {
      let u = (x0 + 0.5 - cx) * ux + (y + 0.5 - cy) * uy;
      let v = (x0 + 0.5 - cx) * vx + (y + 0.5 - cy) * vy;
      for (let at = y * size + x0, end = y * size + x1; at < end; at++, u += ux, v += vx) if (u >= 0 && v >= 0 && u + v <= 1 && hit(i, at, cz + u * az + v * bz)) break pixels;
    }
  }
}

/** Marks the triangles that show in pictures of the model. */
function photograph(tris: readonly Tri[], normals: readonly V3[], pixel: number): Uint8Array {
  const seen = new Uint8Array(tris.length);
  const size = 2 * Math.ceil(reachOf(tris) / pixel + 1);
  const depth = new Float32Array(size * size);
  for (const view of VIEWS) {
    depth.fill(-Infinity);
    draw(tris, normals, view, size, pixel, (_, at, z) => {
      if (z > depth[at]) depth[at] = z;
      return false;
    });
    draw(tris, normals, view, size, pixel, (i, at, z) => {
      if (z > depth[at] - TIE) seen[i] = 1;
      return seen[i] === 1;
    });
  }
  return seen;
}

/** From where the game's camera may see a model: all round, 40 or 65 degrees up. */
const CAMERA: V3[] = Array.from({ length: 8 }, (_, i) => {
  const [turn, tilt] = [((i + 0.3) * Math.PI) / 4, ((i % 2 ? 65 : 40) * Math.PI) / 180];
  return [Math.cos(turn) * Math.cos(tilt), Math.sin(tilt), Math.sin(turn) * Math.cos(tilt)];
});
const LIGHT = norm([-0.45, 0.82, -0.35]);

/**
 * How different `b` looks from `a` to the game's camera, 0..1: the mean colour difference over the
 * pixels either covers. Where two faces of different colours fight for the same place, it counts as wrong.
 */
export function difference(a: readonly Tri[], b: readonly Tri[], pixel: number): number {
  const size = 2 * Math.ceil(Math.max(reachOf(a), reachOf(b)) / pixel + 1);
  const pictures = [a, b].map((tris) => {
    const normals = tris.map(normal);
    const light = tris.map((t, i) => (t.glow ? 1.5 : 0.5 + 0.5 * Math.max(0, dot(normals[i], LIGHT))));
    return { tris, normals, light, depth: new Float32Array(size * size), front: new Int32Array(size * size), fight: new Uint8Array(size * size) };
  });
  let sum = 0;
  let covered = 0;
  for (const view of CAMERA) {
    for (const { tris, normals, depth, front, fight } of pictures) {
      depth.fill(-Infinity);
      front.fill(-1);
      fight.fill(0);
      draw(tris, normals, view, size, pixel, (i, at, z) => {
        if (Math.abs(z - depth[at]) < 1e-3 && tris[front[at]].color.some((c, k) => Math.abs(c - tris[i].color[k]) > 0.1)) fight[at] = 1;
        else if (z > depth[at]) fight[at] = 0;
        if (z > depth[at]) {
          depth[at] = z;
          front[at] = i;
        }
        return false;
      });
    }
    const [p, q] = pictures;
    for (let at = 0; at < size * size; at++) {
      const [i, j] = [p.front[at], q.front[at]];
      if (i < 0 && j < 0) continue;
      covered++;
      if (i < 0 || j < 0 || q.fight[at] > p.fight[at]) sum += 0.5;
      else for (let k = 0; k < 3; k++) sum += Math.abs(p.tris[i].color[k] * p.light[i] - q.tris[j].color[k] * q.light[j]) / 3;
    }
  }
  return covered > 0 ? sum / covered : 0;
}

/** The triangles in a bounding volume tree, asked one thing: what blocks this ray? */
class Blockers {
  /** Per triangle: a corner, two edges and the normal. */
  private readonly tri: Float64Array;
  private readonly order: Int32Array;
  private readonly box: Float64Array;
  /** Per node: first triangle and count (leaf), or -1 and the second child (the first one follows its parent). */
  private readonly node: Int32Array;
  private readonly stack = new Int32Array(64);

  constructor(tris: readonly Tri[], normals: readonly V3[]) {
    this.tri = new Float64Array(tris.length * 12);
    tris.forEach((t, i) => this.tri.set([...t.a, ...sub(t.b, t.a), ...sub(t.c, t.a), ...normals[i]], i * 12));
    this.order = Int32Array.from(tris.keys());
    this.box = new Float64Array(tris.length * 12);
    this.node = new Int32Array(tris.length * 4);
    const middle = tris.map((t): V3 => [t.a[0] + t.b[0] + t.c[0], t.a[1] + t.b[1] + t.c[1], t.a[2] + t.b[2] + t.c[2]]);
    let nodes = 0;
    const build = (from: number, to: number): void => {
      const at = nodes++;
      const [lo, hi, midLo, midHi] = [Infinity, -Infinity, Infinity, -Infinity].map((v) => [v, v, v]);
      for (let i = from; i < to; i++) {
        const t = tris[this.order[i]];
        const m = middle[this.order[i]];
        for (let k = 0; k < 3; k++) {
          lo[k] = Math.min(lo[k], t.a[k], t.b[k], t.c[k]);
          hi[k] = Math.max(hi[k], t.a[k], t.b[k], t.c[k]);
          midLo[k] = Math.min(midLo[k], m[k]);
          midHi[k] = Math.max(midHi[k], m[k]);
        }
      }
      this.box.set([...lo, ...hi], at * 6);
      this.node.set([from, to - from], at * 2);
      if (to - from <= LEAF) return;
      const size = midHi.map((v, k) => v - midLo[k]);
      const axis = size.indexOf(Math.max(...size));
      this.order.subarray(from, to).sort((a, b) => middle[a][axis] - middle[b][axis] || a - b);
      const half = (from + to) >> 1;
      build(from, half);
      this.node[at * 2] = -1;
      this.node[at * 2 + 1] = nodes;
      build(half, to);
    };
    if (tris.length > 0) build(0, tris.length);
  }

  /** Does triangle `i` block it? Only its front does: seen from behind it isn't drawn. */
  hits(i: number, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): boolean {
    const t = this.tri;
    const k = i * 12;
    if (t[k + 9] * dx + t[k + 10] * dy + t[k + 11] * dz <= 1e-9) return false;
    const e1x = t[k + 3];
    const e1y = t[k + 4];
    const e1z = t[k + 5];
    const e2x = t[k + 6];
    const e2y = t[k + 7];
    const e2z = t[k + 8];
    const px = dy * e2z - dz * e2y;
    const py = dz * e2x - dx * e2z;
    const pz = dx * e2y - dy * e2x;
    const inv = 1 / (e1x * px + e1y * py + e1z * pz);
    const sx = ox - t[k];
    const sy = oy - t[k + 1];
    const sz = oz - t[k + 2];
    const u = (sx * px + sy * py + sz * pz) * inv;
    if (!(u >= 0 && u <= 1)) return false;
    const qx = sy * e1z - sz * e1y;
    const qy = sz * e1x - sx * e1z;
    const qz = sx * e1y - sy * e1x;
    const v = (dx * qx + dy * qy + dz * qz) * inv;
    return v >= 0 && u + v <= 1 && (e2x * qx + e2y * qy + e2z * qz) * inv > 0;
  }

  /** The first triangle found in the way, or -1. */
  find(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): number {
    const { box, node, order, stack } = this;
    const ix = 1 / dx;
    const iy = 1 / dy;
    const iz = 1 / dz;
    let top = 1;
    stack[0] = 0;
    while (top > 0) {
      const at = stack[--top];
      const b = at * 6;
      let near = (box[b] - ox) * ix;
      let far = (box[b + 3] - ox) * ix;
      if (near > far) [near, far] = [far, near];
      let n = (box[b + 1] - oy) * iy;
      let f = (box[b + 4] - oy) * iy;
      near = Math.max(near, Math.min(n, f));
      far = Math.min(far, Math.max(n, f));
      n = (box[b + 2] - oz) * iz;
      f = (box[b + 5] - oz) * iz;
      near = Math.max(near, Math.min(n, f), 0);
      far = Math.min(far, Math.max(n, f));
      // Flat boxes and rays along an axis give NaN: look inside then.
      if (near > far + 1e-9) continue;
      const from = node[at * 2];
      const count = node[at * 2 + 1];
      if (from < 0) {
        stack[top++] = count;
        stack[top++] = at + 1;
        continue;
      }
      for (let i = from; i < from + count; i++) if (this.hits(order[i], ox, oy, oz, dx, dy, dz)) return order[i];
    }
    return -1;
  }
}

/** Points all over a triangle, close to its corners and edges too. */
function samples(t: Tri): V3[] {
  const longest = Math.sqrt(Math.max(...[sub(t.b, t.a), sub(t.c, t.b), sub(t.a, t.c)].map((e) => dot(e, e))));
  const n = Math.min(MAX_STEPS, Math.max(2, Math.ceil(longest / SPACING)));
  const out: V3[] = [];
  const add = (u: number, v: number): void => {
    const [i, j, k] = [u, v, 1 - u - v].map((w) => INSET + w * (1 - 3 * INSET));
    out.push([0, 1, 2].map((x) => t.a[x] * i + t.b[x] * j + t.c[x] * k) as V3);
  };
  add(1 / 3, 1 / 3);
  for (let i = 0; i <= n; i++) for (let j = 0; i + j <= n; j++) add(i / n, j / n);
  return out;
}

/** The triangles that show from some side, give or take what is smaller than `pixel`: enough for a coarse level. */
export function roughlyVisible(tris: readonly Tri[], pixel: number): Tri[] {
  const seen = photograph(tris, tris.map(normal), pixel);
  return tris.filter((_, i) => seen[i]);
}

/** The triangles that show from some side, however little. */
export function visible(tris: readonly Tri[]): Tri[] {
  const normals = tris.map(normal);
  const seen = photograph(tris, normals, PIXEL);
  const blockers = new Blockers(tris, normals);
  // What blocked each direction last: usually still in the way of the next point.
  const last = new Int32Array(DIRS.length).fill(-1);
  return tris.filter((t, i) => {
    if (seen[i]) return true;
    const n = normals[i];
    // Straight on first: that is the likeliest way out.
    const facing = DIRS.map((d, k) => ({ d, k, c: dot(d, n) })).filter((f) => f.c > 0.03).sort((a, b) => b.c - a.c || a.k - b.k);
    for (const p of samples(t)) {
      const ox = p[0] + n[0] * LIFT;
      const oy = p[1] + n[1] * LIFT;
      const oz = p[2] + n[2] * LIFT;
      for (const { d, k } of facing) {
        if (last[k] >= 0 && blockers.hits(last[k], ox, oy, oz, d[0], d[1], d[2])) continue;
        const b = blockers.find(ox, oy, oz, d[0], d[1], d[2]);
        if (b < 0) return true;
        last[k] = b;
      }
    }
    return false;
  });
}
