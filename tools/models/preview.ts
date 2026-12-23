/** A tiny software renderer (isometric, one sun with shadows) to look at the models without a browser. */
import { deflateSync } from 'node:zlib';
import { type Color, type Model, type Tri, type V3, add, cross, dot, hex, mul, norm, sub } from './geom';

const PITCH = (36 * Math.PI) / 180;
const RIGHT = norm([1, 0, -1]);
const VIEW = norm([Math.cos(PITCH) / Math.SQRT2, Math.sin(PITCH), Math.cos(PITCH) / Math.SQRT2]);
const UP = cross(VIEW, RIGHT);
const SUN = norm([-0.6, 1.05, 0.42]);
const SUN_X = norm(cross([0, 0, 1], SUN));
const SUN_Y = cross(SUN, SUN_X);
const SS = 2;

export interface Placed {
  model: Model;
  /** Where the middle of its base goes, in pixels. */
  px: number;
  py: number;
}

/** Fill a triangle given as (x, y, depth); calls `hit` for every covered pixel. */
function raster(p: V3[], w: number, h: number, hit: (i: number, z: number, x: number, y: number) => void): void {
  const [a, b, c] = p;
  const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  if (Math.abs(area) < 1e-9) return;
  const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0])));
  const x1 = Math.min(w - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
  const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1])));
  const y1 = Math.min(h - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const [px, py] = [x + 0.5, y + 0.5];
      const u = ((b[0] - px) * (c[1] - py) - (b[1] - py) * (c[0] - px)) / area;
      const v = ((c[0] - px) * (a[1] - py) - (c[1] - py) * (a[0] - px)) / area;
      const t = 1 - u - v;
      if (u < 0 || v < 0 || t < 0) continue;
      hit(y * w + x, u * a[2] + v * b[2] + t * c[2], px, py);
    }
}

export function render(items: Placed[], width: number, height: number, ppu: number): Uint8Array {
  const [w, h] = [width * SS, height * SS];
  const k = ppu * SS;
  const sinP = Math.sin(PITCH);
  const tris: Tri[] = [];
  for (const it of items) {
    // Invert the projection on the ground plane: pixel -> (x, 0, z).
    const sx = (it.px * SS - w / 2) / k;
    const sy = (it.py * SS - h / 2) / k / sinP;
    const [dx, dz] = [(sx + sy) / Math.SQRT2, (sy - sx) / Math.SQRT2];
    tris.push(...it.model.clone().move(dx, 0, dz).tris);
  }
  const project = (p: V3): V3 => [w / 2 + dot(p, RIGHT) * k, h / 2 - dot(p, UP) * k, dot(p, VIEW)];

  const SM = 4096;
  const smScale = SM / ((Math.max(w, h) / k) * 1.9);
  const toSun = (p: V3): V3 => [SM / 2 + dot(p, SUN_X) * smScale, SM / 2 + dot(p, SUN_Y) * smScale, dot(p, SUN)];
  const shadow = new Float32Array(SM * SM).fill(-Infinity);
  for (const t of tris)
    raster([toSun(t.a), toSun(t.b), toSun(t.c)], SM, SM, (i, z) => {
      if (z > shadow[i]) shadow[i] = z;
    });

  const depth = new Float32Array(w * h).fill(-Infinity);
  const owner = new Int32Array(w * h).fill(-1);
  tris.forEach((t, n) =>
    raster([project(t.a), project(t.b), project(t.c)], w, h, (i, z) => {
      if (z > depth[i]) {
        depth[i] = z;
        owner[i] = n;
      }
    }),
  );

  const lit = (p: V3, n: V3, c: Color): Color => {
    const [x, y, z] = toSun(add(p, mul(n, 0.025)));
    let light = 0;
    for (let j = -1; j <= 1; j++)
      for (let i = -1; i <= 1; i++) {
        const at = (Math.floor(y) + j) * SM + Math.floor(x) + i;
        if (z > (shadow[at] ?? -Infinity) - 0.012) light += 1 / 9;
      }
    const sun = Math.max(0, dot(n, SUN)) * light * 0.62;
    const sky = 0.4 + 0.12 * n[1];
    return [c[0] * (sky * 0.86 + sun), c[1] * (sky * 0.89 + sun * 0.97), c[2] * (sky * 1.1 + sun * 0.9)];
  };
  const normals = tris.map((t) => norm(cross(sub(t.b, t.a), sub(t.c, t.a))));
  const floor = [hex(0x36363a), hex(0x3d3d41)];
  const rgb = new Float32Array(width * height * 3);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const n = owner[i];
      const sx = (x + 0.5 - w / 2) / k;
      const sy = (h / 2 - y - 0.5) / k;
      const base: V3 = [0, 1, 2].map((a) => RIGHT[a] * sx + UP[a] * sy) as V3;
      const d = n >= 0 ? depth[i] : -base[1] / VIEW[1];
      const p: V3 = [0, 1, 2].map((a) => base[a] + VIEW[a] * d) as V3;
      let c: Color;
      if (n < 0) c = lit(p, [0, 1, 0], floor[(Math.floor(p[0] / 1.1) + Math.floor(p[2] / 1.1)) & 1]);
      else if (tris[n].glow) c = tris[n].color;
      else c = lit(p, normals[n], tris[n].color);
      const o = (Math.floor(y / SS) * width + Math.floor(x / SS)) * 3;
      for (let a = 0; a < 3; a++) rgb[o + a] += Math.min(1, c[a]) / (SS * SS);
    }
  return png(rgb, width, height);
}

function png(rgb: Float32Array, w: number, h: number): Uint8Array {
  const raw = Buffer.alloc(h * (w * 3 + 1));
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w * 3; x++) raw[y * (w * 3 + 1) + 1 + x] = Math.round(rgb[y * w * 3 + x] * 255);
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type), data]);
    let c = 0xffffffff;
    for (const b of body) c = crcTable[(c ^ b) & 255] ^ (c >>> 8);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE((c ^ 0xffffffff) >>> 0, body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
