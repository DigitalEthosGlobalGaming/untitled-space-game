/** Parts the station's own machines share, so they look like one family: bevelled blocks, corner caps, lamps. */
import { type Color, Model, type V3, bar, box, convex, norm, shade } from './geom';
import { C } from './palette';

/** Station colours on top of `C`: cleaner and stronger than the wreckage. */
export const S = {
  /** Corner caps, buttresses, trims. */
  accent: [0.93, 0.68, 0.2] as Color,
  /** Everything that glows cyan (one colour: all glowing triangles of a model share the first one's). */
  cyan: [0.36, 0.86, 0.95] as Color,
  /** Furnace and burner glow. */
  fire: [1, 0.55, 0.16] as Color,
  copper: [0.76, 0.44, 0.27] as Color,
  copperDark: [0.52, 0.31, 0.22] as Color,
  /** Dark inset panels. */
  panel: [0.3, 0.31, 0.38] as Color,
};

/**
 * A box standing on y = 0 with its four upright edges cut by `chamfer` and its top edges by `bevel`.
 * `top` colours the upper face, and the bevel a little lighter than the sides.
 */
export function block(sx: number, sy: number, sz: number, color: Color, o: { chamfer?: number; bevel?: number; top?: Color } = {}): Model {
  const { chamfer = 0.04, bevel = 0.03, top = color } = o;
  const planes: { n: V3; d: number }[] = [
    { n: [1, 0, 0], d: sx / 2 }, { n: [-1, 0, 0], d: sx / 2 },
    { n: [0, 0, 1], d: sz / 2 }, { n: [0, 0, -1], d: sz / 2 },
    { n: [0, 1, 0], d: sy / 2 }, { n: [0, -1, 0], d: sy / 2 },
  ];
  const cut = (n: V3, reach: number, c: number) => c > 0 && planes.push({ n: norm(n), d: (reach - c) / Math.SQRT2 });
  for (const s of [-1, 1]) {
    for (const t of [-1, 1]) cut([s, 0, t], sx / 2 + sz / 2, chamfer);
    cut([s, 1, 0], sx / 2 + sy / 2, bevel);
    cut([0, 1, s], sz / 2 + sy / 2, bevel);
  }
  return convex(planes, (n) => (n[1] > 0.9 ? top : n[1] > 0.3 ? shade(color, 1.1) : color)).move(0, sy / 2, 0);
}

/** An upright prism over a convex outline of (x, z) points, counter-clockwise seen from above (+X towards -Z). */
export function prism(outline: [number, number][], y0: number, y1: number, color: Color, top: Color = color): Model {
  const m = new Model();
  const n = outline.length;
  m.poly(outline.map(([x, z]): V3 => [x, y1, z]), top);
  m.poly(outline.map(([x, z]): V3 => [x, y0, z]).toReversed(), color);
  for (let i = 0; i < n; i++) {
    const [[ax, az], [bx, bz]] = [outline[i], outline[(i + 1) % n]];
    m.poly([[ax, y0, az], [bx, y0, bz], [bx, y1, bz], [ax, y1, az]], color);
  }
  return m;
}

/** Outline of an octagon with flat sides towards X and Z, `r` from the middle to a side. */
export function octagon(r: number): [number, number][] {
  const R = r / Math.cos(Math.PI / 8);
  return Array.from({ length: 8 }, (_, i) => {
    const a = ((i + 0.5) * Math.PI) / 4;
    return [Math.cos(a) * R, -Math.sin(a) * R];
  });
}

/** Cubes over the corners of a box standing on y = 0, sticking out by `out`. `where` picks top, bottom or both. */
export function cornerCaps(sx: number, sy: number, sz: number, size: number, o: { out?: number; color?: Color; where?: 'top' | 'bottom' | 'both' } = {}): Model {
  const { out = 0.015, color = S.accent, where = 'both' } = o;
  const m = new Model();
  const k = out - size / 2;
  const ys = where === 'top' ? [sy + k] : where === 'bottom' ? [-k - out] : [-k - out, sy + k];
  for (const x of [-1, 1]) for (const z of [-1, 1]) for (const y of ys) m.add(box(size, size, size, color).move(x * (sx / 2 + k), y, z * (sz / 2 + k)));
  return m;
}

/** A frame of four bars on the +Z side: `w` x `h`, middle at the origin. Rotate it onto other faces. */
export function trim(w: number, h: number, t: number, depth: number, color: Color): Model {
  const m = new Model();
  for (const s of [-1, 1]) {
    m.add(box(w, t, depth, color).move(0, (s * (h - t)) / 2, 0));
    m.add(box(t, h - 2 * t, depth, color).move((s * (w - t)) / 2, 0, 0));
  }
  return m;
}

/** Slanted hazard stripes on the +Z side, `w` x `h`, middle at the origin, `depth` thick. */
export function hazard(w: number, h: number, n: number, depth = 0.02): Model {
  const m = box(w, h, depth, C.black);
  const [p, z] = [w / n, depth / 2 + 0.006];
  for (let i = 0; i < n; i++) {
    const x = -w / 2 + p * (i + 0.12);
    const lean = Math.min(p * 0.35, h);
    m.poly([[x, -h / 2, z], [x + p * 0.45, -h / 2, z], [x + p * 0.45 + lean, h / 2, z], [x + lean, h / 2, z]], S.accent);
  }
  return m;
}

/** A thin pole with a tip. */
export function antenna(h: number, r = 0.012, tip: Color = C.wireRed): Model {
  return new Model().add(bar([0, 0, 0], [0, h, 0], r * 2, r * 2, C.steel), box(r * 4, r * 4, r * 4, tip).move(0, h, 0));
}
