/**
 * Deterministic maths for sim code. `Math.sin`, `cos`, `atan2`, `exp`, `pow` and `hypot` (and `**`)
 * may return different last bits in different browsers, which would make co-op peers drift apart.
 * These versions use only + - * / and sqrt, which IEEE 754 defines exactly, so every engine
 * agrees. Accurate to about 1e-15 relative over the ranges a sim uses. Use them in `src/sim` and
 * `src/game` instead of the Math versions (Math.sqrt, abs, floor, min, max, round are fine).
 */

const PIO2_HI = 1.57079632673412561417; // first 33 bits of pi/2, so n * PIO2_HI is exact
const PIO2_LO = 6.07710050650619224932e-11;

function kSin(r: number): number {
  const z = r * r;
  const p = -1.98412698298579493134e-4 + z * (2.75573137070700676789e-6 + z * (-2.50507602534068634195e-8 + z * 1.58969099521155010221e-10));
  return r + r * z * (-1.66666666666666324348e-1 + z * (8.33333333332248946124e-3 + z * p));
}

function kCos(r: number): number {
  const z = r * r;
  const p = 2.48015872894767294178e-5 + z * (-2.75573143513906633035e-7 + z * (2.0875723212981748279e-9 + z * -1.13596475577881948265e-11));
  return 1 - 0.5 * z + z * z * (4.16666666666666019037e-2 + z * (-1.38888888888741095749e-3 + z * p));
}

/** sin(x + quarter * pi/2). */
function sinQuarter(x: number, quarter: number): number {
  const n = Math.round(x / (Math.PI / 2));
  const r = x - n * PIO2_HI - n * PIO2_LO;
  const q = (((n + quarter) % 4) + 4) % 4;
  if (q === 0) return kSin(r);
  if (q === 1) return kCos(r);
  return q === 2 ? -kSin(r) : -kCos(r);
}

export function sin(x: number): number {
  return sinQuarter(x, 0);
}

export function cos(x: number): number {
  return sinQuarter(x, 1);
}

const ATAN = [
  3.33333333333329318027e-1, -1.99999999998764832476e-1, 1.42857142725034663711e-1, -1.1111110405462355788e-1, 9.09088713343650656196e-2,
  -7.69187620504482999495e-2, 6.66107313738753120669e-2, -5.83357013379057348645e-2, 4.97687799461593236017e-2, -3.6531572744216915527e-2,
  1.62858201153657823623e-2,
];
const ATAN_HALF = 4.63647609000806093515e-1;

/** atan(t) for t in [0, 1]. */
function atan01(t: number): number {
  let base = 0;
  let u = t;
  if (t > 0.6875) {
    base = Math.PI / 4;
    u = (t - 1) / (t + 1);
  } else if (t > 0.4375) {
    base = ATAN_HALF;
    u = (2 * t - 1) / (2 + t);
  }
  const z = u * u;
  let p = 0;
  for (let i = ATAN.length - 1; i >= 0; i--) p = ATAN[i]! + z * p;
  return base + (u - u * z * p);
}

/**
 * Like Math.atan2, except the sign of a zero `y` is ignored (atan2(-0, -1) is +pi): saves are
 * JSON, which has no -0, and a loaded sim must match the one that saved.
 */
export function atan2(y: number, x: number): number {
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  if (ax === 0 && ay === 0) return 0;
  let a = ay <= ax ? atan01(ay / ax) : Math.PI / 2 - atan01(ax / ay);
  if (x < 0) a = Math.PI - a;
  return y < 0 ? -a : a;
}

const LN2_HI = 6.93147180369123816490e-1;
const LN2_LO = 1.90821492927058770002e-10;

export function exp(x: number): number {
  if (x > 709.78) return Infinity;
  if (x < -745.13) return 0;
  const k = Math.round(x / Math.LN2);
  const r = x - k * LN2_HI - k * LN2_LO;
  let p = 1;
  for (let i = 14; i >= 1; i--) p = 1 + (r / i) * p;
  // Scale by 2^k in halves/doubles (exact until the subnormal range).
  for (let n = k; n > 0; n--) p *= 2;
  for (let n = k; n < 0; n++) p *= 0.5;
  return p;
}

export function log(x: number): number {
  if (x === 0) return -Infinity;
  if (!(x > 0) || x === Infinity) return x === Infinity ? Infinity : NaN;
  let k = 0;
  while (x >= Math.SQRT2) {
    x *= 0.5;
    k++;
  }
  while (x < Math.SQRT1_2) {
    x *= 2;
    k--;
  }
  const s = (x - 1) / (x + 1);
  const z = s * s;
  let p = 0;
  for (let i = 25; i >= 1; i -= 2) p = 1 / i + z * p;
  return k * LN2_HI + (2 * s * p + k * LN2_LO);
}

/** x^y for x >= 0. */
export function pow(x: number, y: number): number {
  if (y === 0) return 1;
  if (x === 0) return y > 0 ? 0 : Infinity;
  return exp(y * log(x));
}

export function hypot(x: number, y: number): number {
  return Math.sqrt(x * x + y * y);
}

/** x². */
export function sq(x: number): number {
  return x * x;
}
