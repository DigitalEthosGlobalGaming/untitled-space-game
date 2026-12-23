/**
 * Station look: which models draw floors, walls, doors and collectors, where their parts go, and
 * per-surface tones. Render config only. The recipes (tools/models/station.ts) build these models at
 * their real size, so apart from floors nothing is stretched to fit.
 */

const DIR = 'models/station';

/** One floor model for every platform tile. */
export const FLOOR_MODEL = `${DIR}/platform.glb`;

/**
 * Wall pieces: a full tile run along X (now and then one with an upright), the square column of a
 * junction, and one arm to a neighbour.
 */
export const WALL_MODEL = `${DIR}/wall.glb`;
export const WALL_RIB_MODEL = `${DIR}/wall-rib.glb`;
export const WALL_CORNER_MODEL = `${DIR}/wall-corner.glb`;
export const WALL_ARM_MODEL = `${DIR}/wall-arm.glb`;
/**
 * Doors: no lintel or roof over the opening (it hid the door from the top-down camera), just two
 * low side jambs and the sliding panel between them. Airlocks have deeper, rounded jambs.
 */
export const DOOR_JAMB_MODEL = `${DIR}/door-jamb.glb`;
export const DOOR_PANEL_MODEL = `${DIR}/door-panel.glb`;
export const AIRLOCK_JAMB_MODEL = `${DIR}/airlock-jamb.glb`;
export const AIRLOCK_LEAF_MODEL = `${DIR}/airlock-leaf.glb`;
/** Everything walls and doors are put together from. */
export const HULL_MODELS = [WALL_MODEL, WALL_RIB_MODEL, WALL_CORNER_MODEL, WALL_ARM_MODEL, DOOR_JAMB_MODEL, DOOR_PANEL_MODEL, AIRLOCK_JAMB_MODEL, AIRLOCK_LEAF_MODEL] as const;

/** Floor top is at y = 0; floor models are fitted to 1 × FLOOR_THICKNESS × 1 below it. */
export const FLOOR_THICKNESS = 0.3;
/** Every wall piece is this thick; junctions are cut up by it (wallSegments). */
export const WALL_THICKNESS = 0.5;

/** Every how many tiles a run gets an upright. */
const RIB_EVERY = 3;

/** The model for a wall segment of this length (see wallSegments), at tile `along` of the axis it runs on. */
export function wallSegmentModel(length: number, along = 1): (typeof HULL_MODELS)[number] {
  if (length === 1) return along % RIB_EVERY === 0 ? WALL_RIB_MODEL : WALL_MODEL;
  return length === WALL_THICKNESS ? WALL_CORNER_MODEL : WALL_ARM_MODEL;
}

/** Jambs: distance of each one's middle from the door's middle, along the run. */
export const DOOR_JAMB_OFFSET = 0.405;
/** How far a panel slides along the run to open. */
export const DOOR_SLIDE = 0.6;
/** Door open/close speed (fraction per second). */
export const DOOR_SPEED = 4;
/**
 * Airlocks (T103): rounded, deeper jambs, two thinner panels (inner and outer leaf, `offset` from the
 * wall centre line, never both open) and a cycle light over the opening.
 */
export const AIRLOCK = { offset: 0.2, lightY: 1.05, lightSize: 0.55 };

/**
 * The collector: a base with an arm that turns on it. `pivot` is where the arm stands and `tip` its
 * emitter, from there (arm facing +Z); both match the recipes. `rest` is the arm's idle direction, over
 * the bin, and `sweep` how far it swings either side of that (radians).
 */
export const COLLECTOR = {
  base: 'models/buildings/collector-base.glb',
  arm: 'models/buildings/collector-arm.glb',
  pivot: [0.13, 0.2, -0.13],
  tip: [0, 0.44, 0.29],
  rest: -0.6,
  sweep: 0.7,
} as const;

/** Linear multipliers on the models' own colours. */
export const TONES = {
  floor: [0.46, 0.49, 0.56],
  wall: [1, 1, 1],
  /** Door panels: their own colours when closed, lit cyan-green as they open. */
  doorClosed: [1, 1, 1],
  doorOpen: [0.7, 1.7, 1.4],
  /** Airlock cycle light: amber while cycling, green when ready (HDR: blooms). */
  airlockCycling: [2.6, 1.3, 0.2],
  airlockReady: [0.35, 2.2, 0.8],
} as const satisfies Record<string, readonly [number, number, number]>;
