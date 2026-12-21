// Helpers over an injected rng (() => number in [0, 1)). No Math.random anywhere in the sim.
import type { Rng } from './types.ts';

export function randRange(rng: Rng, min: number, max: number): number {
  return min + (max - min) * rng();
}

/** Inclusive integer range. */
export function randInt(rng: Rng, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

/** Pick an index by weight. Returns -1 if total weight is 0. */
export function pickWeightedIndex<T extends { weight: number }>(rng: Rng, items: readonly T[]): number {
  let total = 0;
  for (let i = 0; i < items.length; i++) total += Math.max(0, items[i].weight);
  if (total <= 0) return -1;
  let r = rng() * total;
  for (let i = 0; i < items.length; i++) {
    const w = Math.max(0, items[i].weight);
    if (r < w) return i;
    r -= w;
  }
  return items.length - 1;
}

/** Round x up or down with probability equal to its fraction (deterministic given rng). */
export function stochasticRound(rng: Rng, x: number): number {
  const f = Math.floor(x);
  return rng() < x - f ? f + 1 : f;
}
