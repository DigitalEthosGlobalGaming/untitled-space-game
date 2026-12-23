/**
 * What each station level adds to the Core's model (T125), as data. Positions are in the Core's
 * local space: the pedestal is an octagon
 * on 2x2 tiles, TOP high, and the eye floats at EYE_Y. Everything stays
 * inside a tile's reach of the frame (drones walk right beside it) and under MAX_HEIGHT, below the
 * parent's holo. Render only: picking uses the Core's footprint and the beam starts at the eye.
 *
 * Looks change through CORE_STAGES.length + 1 levels; after that the Core only gets brighter and
 * busier (`coreGlow`, `coreMotes`).
 */
const DIR = 'models/buildings';

export const MAX_HEIGHT = 3;
/** Height of the pedestal's deck. */
const TOP = 0.98;
/** Middle of the glowing eye (before it bobs). */
export const EYE_Y = 1.5;

export type CorePart =
  /** A kit model, `size` = its largest horizontal extent. */
  | { kind: 'model'; model: string; size: number; at: [number, number, number]; yaw?: number }
  /** Plain box; `glow`: part of the lights instead of the metalwork. */
  | { kind: 'box'; size: [number, number, number]; at: [number, number, number]; yaw?: number; glow?: boolean }
  | { kind: 'rod'; radius: number; height: number; at: [number, number, number] }
  | { kind: 'lamp'; radius: number; at: [number, number, number] };

/** An octagonal band around the pedestal at height `y`, `r` from the middle to its sides, with a light strip on each face. */
function collar(y: number, r: number): CorePart[] {
  const side = 2 * r * Math.tan(Math.PI / 8);
  return Array.from({ length: 8 }, (_, i): CorePart[] => {
    const yaw = (i * Math.PI) / 4;
    const at = (d: number): [number, number, number] => [Math.sin(yaw) * d, y, Math.cos(yaw) * d];
    return [
      { kind: 'box', size: [side + 0.04, 0.13, 0.08], at: at(r), yaw },
      { kind: 'box', size: [side - 0.16, 0.035, 0.02], at: at(r + 0.045), yaw, glow: true },
    ];
  }).flat();
}

function mast(x: number, z: number): CorePart[] {
  return [
    { kind: 'rod', radius: 0.035, height: 1.05, at: [x, TOP, z] },
    { kind: 'box', size: [0.34, 0.03, 0.03], at: [x, TOP + 0.62, z] },
    { kind: 'box', size: [0.03, 0.03, 0.24], at: [x, TOP + 0.82, z] },
    { kind: 'lamp', radius: 0.06, at: [x, TOP + 1.1, z] },
  ];
}

/** Parts added at level 2, 3, 4… (index 0 = level 2). */
export const CORE_STAGES: readonly (readonly CorePart[])[] = [
  // 2: two dishes and a lamp on each side.
  [
    { kind: 'model', model: `${DIR}/core-dish.glb`, size: 0.42, at: [-0.56, TOP, -0.56], yaw: -Math.PI * 0.75 },
    { kind: 'model', model: `${DIR}/core-dish.glb`, size: 0.42, at: [0.56, TOP, 0.56], yaw: Math.PI * 0.25 },
    ...[0, 1, 2, 3].map((i): CorePart => ({ kind: 'lamp', radius: 0.05, at: [Math.sin((i * Math.PI) / 2) * 0.85, TOP + 0.03, Math.cos((i * Math.PI) / 2) * 0.85] })),
  ],
  // 3: a lit collar round the rim.
  collar(0.9, 1),
  // 4: a relay on each edge.
  ([
    [0, -0.68, Math.PI],
    [0.68, 0, Math.PI / 2],
    [0, 0.68, 0],
    [-0.68, 0, -Math.PI / 2],
  ] as const).map(([x, z, yaw]): CorePart => ({ kind: 'model', model: `${DIR}/core-relay.glb`, size: 0.34, at: [x, TOP, z], yaw })),
  // 5: a second collar lower down (the outer halo and its motes come with it, see below).
  collar(0.1, 1.04),
  // 6: masts on the free corners.
  [...mast(0.56, -0.56), ...mast(-0.56, 0.56)],
];

/** Level the wide halo ring and its orbiting motes appear at. */
export const HALO_LEVEL = 5;
export const MAX_MOTES = 10;

/** How many stages a level shows. */
export function coreStages(level: number): number {
  return Math.max(0, Math.min(CORE_STAGES.length, Math.floor(level) - 1));
}

/** Motes circling on the halo: more with each level. */
export function coreMotes(level: number): number {
  return level < HALO_LEVEL ? 0 : Math.min(MAX_MOTES, 3 + (level - HALO_LEVEL));
}

/** Brightness of the added lights (1 at level 2, capped). */
export function coreGlow(level: number): number {
  return Math.min(1.8, 1 + 0.08 * Math.max(0, level - 2));
}

/** Model files the stages use. */
export function coreModels(): string[] {
  const out = new Set<string>();
  for (const s of CORE_STAGES) for (const p of s) if (p.kind === 'model') out.add(p.model);
  return [...out];
}
