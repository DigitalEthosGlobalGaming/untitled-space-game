/**
 * Seeded, serializable PRNG (sfc32). All sim randomness must come from an Rng
 * instance owned by the sim, never Math.random(), so runs are reproducible.
 */

/** Four uint32 words of sfc32 state. JSON-serializable. */
export type RngState = [number, number, number, number];

/** Hash a string or number into a uint32 seed (xmur3-style). */
export function hashSeed(seed: string | number): number {
  const s = typeof seed === 'number' ? `n:${seed}` : `s:${seed}`;
  let h = 1779033703 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    h = Math.imul(h ^ s.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^= h >>> 16) >>> 0;
}

/** splitmix32 step, used to expand a single seed into sfc32 state. */
function splitmix32(a: number): () => number {
  return () => {
    a = (a + 0x9e3779b9) | 0;
    let t = a ^ (a >>> 16);
    t = Math.imul(t, 0x21f0aaad);
    t = t ^ (t >>> 15);
    t = Math.imul(t, 0x735a2d97);
    return (t ^ (t >>> 15)) >>> 0;
  };
}

export class Rng {
  private a = 0;
  private b = 0;
  private c = 0;
  private d = 0;

  constructor(seed: string | number | RngState = 1) {
    if (Array.isArray(seed)) {
      this.setState(seed);
    } else {
      const sm = splitmix32(hashSeed(seed));
      this.a = sm();
      this.b = sm();
      this.c = sm();
      this.d = sm();
      // Warm up to decorrelate similar seeds.
      for (let i = 0; i < 12; i++) this.nextU32();
    }
  }

  /** Next uint32. */
  nextU32(): number {
    const t = (((this.a + this.b) | 0) + this.d) | 0;
    this.d = (this.d + 1) | 0;
    this.a = this.b ^ (this.b >>> 9);
    this.b = (this.c + (this.c << 3)) | 0;
    this.c = (this.c << 21) | (this.c >>> 11);
    this.c = (this.c + t) | 0;
    return t >>> 0;
  }

  /** Float in [0, 1). */
  next(): number {
    return this.nextU32() / 4294967296;
  }

  /** Float in [min, max). */
  range(min: number, max: number): number {
    return min + (max - min) * this.next();
  }

  /** Integer in [min, max] (inclusive). */
  int(min: number, max: number): number {
    const lo = Math.ceil(min);
    const hi = Math.floor(max);
    if (hi < lo) return lo;
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }

  /** True with probability p. */
  chance(p: number): boolean {
    if (p <= 0) return false;
    if (p >= 1) return true;
    return this.next() < p;
  }

  /** Uniform pick. Throws on empty arrays. */
  pick<T>(items: readonly T[]): T {
    if (items.length === 0) throw new Error('Rng.pick: empty array');
    return items[Math.floor(this.next() * items.length)] as T;
  }

  /**
   * Weighted pick. Items with weight <= 0 are never picked.
   * Returns undefined if all weights are <= 0 or the array is empty.
   */
  weightedPick<T>(items: readonly T[], weight: (item: T) => number): T | undefined {
    let total = 0;
    for (const it of items) {
      const w = weight(it);
      if (w > 0) total += w;
    }
    if (total <= 0) return undefined;
    let r = this.next() * total;
    let last: T | undefined;
    for (const it of items) {
      const w = weight(it);
      if (w <= 0) continue;
      last = it;
      if (r < w) return it;
      r -= w;
    }
    return last;
  }

  /** In-place Fisher-Yates shuffle; returns the same array. */
  shuffle<T>(items: T[]): T[] {
    for (let i = items.length - 1; i > 0; i--) {
      const j = Math.floor(this.next() * (i + 1));
      const tmp = items[i] as T;
      items[i] = items[j] as T;
      items[j] = tmp;
    }
    return items;
  }

  /**
   * Derive an independent child stream. Advances this stream once, so forking
   * is itself deterministic. Useful to give a subsystem its own stream so that
   * adding draws in one system does not perturb another.
   */
  fork(label: string): Rng {
    return new Rng(`${label}:${this.nextU32()}`);
  }

  getState(): RngState {
    return [this.a >>> 0, this.b >>> 0, this.c >>> 0, this.d >>> 0];
  }

  setState(state: RngState): void {
    this.a = state[0] | 0;
    this.b = state[1] | 0;
    this.c = state[2] | 0;
    this.d = state[3] | 0;
  }
}
