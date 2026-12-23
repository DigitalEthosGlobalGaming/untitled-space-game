import { type Color, type Rand, hex, shade } from './geom';

export const C = {
  hull: hex(0xc3c4d0),
  hullMid: hex(0x9c9dad),
  hullDark: hex(0x6e6f80),
  inside: hex(0x5c5a66),
  steel: hex(0x9391a2),
  steelDark: hex(0x5d5c6b),
  black: hex(0x34343f),
  rust: hex(0x8d6455),
  rustDark: hex(0x6b4a43),
  blue: hex(0x40597f),
  yellow: hex(0xd9a03a),
  solar: hex(0x3d64a6),
  solarDark: hex(0x2f4d86),
  solarLine: hex(0xa9bfdf),
  teal: hex(0x62d8c6),
  glass: hex(0x2f5a62),
  amber: hex(0xf2bd4e),
  wireRed: hex(0xb5563f),
  wireOrange: hex(0xd08a4c),
  wireBlue: hex(0x4b6a8c),
  rock: hex(0xbf7257),
  rockPale: hex(0xa08478),
};

/** Slight brightness change, so neighbouring facets read apart. */
export function vary(c: Color, rand: Rand, amount = 0.05): Color {
  return shade(c, 1 + rand(-amount, amount));
}

/** Shell colouring: `base`, with rust creeping in from the torn edges. */
export function rusty(
  base: Color | ((u: number, v: number) => Color),
  rand: Rand,
  amount = 0.55,
): (u: number, v: number, ring: number) => Color {
  return (u, v, ring) => {
    const roll = rand();
    if (ring === 0 && roll < amount) return vary(roll < amount * 0.35 ? C.rustDark : C.rust, rand);
    if (ring === 1 && roll < amount * 0.3) return vary(C.rust, rand);
    return vary(typeof base === 'function' ? base(u, v) : base, rand, 0.03);
  };
}
