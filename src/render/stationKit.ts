/**
 * Station look: which Kenney Space Station Kit models draw floors, walls and doors, the wall
 * dimensions every piece is fitted to, and per-surface tones. Render config only (models are
 * measured at load and fitted to the 1-unit tile; nothing here is a guessed scale).
 */

const KIT = 'kenney/space-station-kit/models';

/** One floor model for every platform tile (variants looked patchy). */
export const FLOOR_MODEL = `${KIT}/floor.glb`;

/** Wall segment model: a 1-long run along X; stretched to the segment length, height and thickness. */
export const WALL_MODEL = `${KIT}/wall.glb`;
/**
 * Doors: no lintel or roof over the opening (it hid the door from the top-down camera), just two
 * low side jambs (the wall model, narrowed) and the sliding panel between them.
 */
export const DOOR_PANEL_MODEL = `${KIT}/door-double.glb`;

/** Floor top is at y = 0; floor models are fitted to 1 × FLOOR_THICKNESS × 1 below it. */
export const FLOOR_THICKNESS = 0.3;
/** Every wall piece, corner, junction and door frame shares these. */
export const WALL_HEIGHT = 1.2;
export const WALL_THICKNESS = 0.5;
/** Door panel: width (along the run), height, thickness; slides this far along the run to open. */
export const DOOR_PANEL = { width: 0.62, height: 0.86, thickness: 0.1, slide: 0.6 };
/** Door side jambs: each fills the gap beside the panel; lower than the walls so the opening reads. */
export const DOOR_JAMB = { width: (1 - DOOR_PANEL.width) / 2, height: 0.95, thickness: WALL_THICKNESS };
/** Door open/close speed (fraction per second). */
export const DOOR_SPEED = 4;
/**
 * Airlocks (T103): the door's jambs in an amber-trimmed tone, two thinner panels (inner and outer
 * leaf, `offset` from the wall centre line, never both open) and a cycle light over the opening.
 */
export const AIRLOCK = { panelThickness: 0.07, offset: 0.17, lightY: 1.05, lightSize: 0.55 };

/** Linear multipliers on the kit's colormap so surfaces read apart from the top-down camera. */
export const TONES = {
  floor: [0.42, 0.47, 0.55],
  wall: [1.05, 1.0, 0.94],
  doorFrame: [0.75, 0.78, 0.84],
  /** Door panel: closed amber, open cyan-green (> 1 so it catches the bloom a little). */
  doorClosed: [1.7, 1.05, 0.35],
  doorOpen: [0.4, 1.6, 1.2],
  airlock: [1.8, 0.55, 0.3],
  /** Airlock jambs: darker, warm (amber trim) so an airlock reads apart from a door. */
  airlockFrame: [1.15, 0.72, 0.3],
  /** Airlock cycle light: amber while cycling, green when ready (HDR: blooms). */
  airlockCycling: [2.6, 1.3, 0.2],
  airlockReady: [0.35, 2.2, 0.8],
} as const satisfies Record<string, readonly [number, number, number]>;
