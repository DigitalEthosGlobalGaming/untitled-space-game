/**
 * What each station level adds to the Core's model (T125), as data. Positions are in the Core's
 * local space: the frame is 2x2 tiles and 1.7 high, and the eye floats at y = 2.05. Everything stays
 * inside a tile's reach of the frame (drones walk right beside it) and under MAX_HEIGHT, below the
 * parent's holo. Render only: picking uses the Core's footprint and the beam starts at the eye.
 *
 * Looks change through CORE_STAGES.length + 1 levels; after that the Core only gets brighter and
 * busier (`coreGlow`, `coreMotes`).
 */
const SPACE = 'kenney/space-kit/models';

export const MAX_HEIGHT = 3;
/** Height of the frame's top. */
const TOP = 1.7;

export type CorePart =
  /** A kit model, `size` = its largest horizontal extent. */
  | { kind: 'model'; model: string; size: number; at: [number, number, number]; yaw?: number }
  /** Plain box; `glow`: part of the lights instead of the metalwork. */
  | { kind: 'box'; size: [number, number, number]; at: [number, number, number]; glow?: boolean }
  | { kind: 'rod'; radius: number; height: number; at: [number, number, number] }
  | { kind: 'lamp'; radius: number; at: [number, number, number] };

const corners = (r: number): [number, number][] => [
  [-r, -r],
  [r, -r],
  [r, r],
  [-r, r],
];

/** A square band around the frame at height `y`: four beams, each with a light strip on its face. */
function collar(y: number): CorePart[] {
  const out: CorePart[] = [];
  for (const s of [-1, 1]) {
    out.push(
      { kind: 'box', size: [2.2, 0.17, 0.1], at: [0, y, s * 1.05] },
      { kind: 'box', size: [0.1, 0.17, 2.2], at: [s * 1.05, y, 0] },
      { kind: 'box', size: [1.7, 0.035, 0.02], at: [0, y, s * 1.105], glow: true },
      { kind: 'box', size: [0.02, 0.035, 1.7], at: [s * 1.105, y, 0], glow: true },
    );
  }
  return out;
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
  // 2: two dishes and a lamp on each corner.
  [
    { kind: 'model', model: `${SPACE}/satelliteDish.glb`, size: 0.5, at: [-0.7, TOP, -0.7], yaw: Math.PI * 0.75 },
    { kind: 'model', model: `${SPACE}/satelliteDish.glb`, size: 0.5, at: [0.7, TOP, 0.7], yaw: -Math.PI * 0.25 },
    ...corners(0.95).map(([x, z]): CorePart => ({ kind: 'lamp', radius: 0.055, at: [x, TOP + 0.05, z] })),
  ],
  // 3: a lit collar round the frame.
  collar(0.95),
  // 4: a relay on each edge.
  ([
    [0, -0.88, 0],
    [0.88, 0, Math.PI / 2],
    [0, 0.88, Math.PI],
    [-0.88, 0, -Math.PI / 2],
  ] as const).map(([x, z, yaw]): CorePart => ({ kind: 'model', model: `${SPACE}/machine_wireless.glb`, size: 0.4, at: [x, TOP, z], yaw })),
  // 5: a second collar lower down (the outer halo and its motes come with it, see below).
  collar(0.42),
  // 6: masts on the free corners.
  [...mast(0.72, -0.72), ...mast(-0.72, 0.72)],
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
