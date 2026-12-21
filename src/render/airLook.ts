/**
 * How a room's air looks (T101), pure so it tests headless: the floor of a room dims as its air
 * thins and a faint haze hangs in rooms that hold air. Render-only tuning.
 */

/** Standard O₂ partial pressure (air at pressure 1). */
export const O2_STANDARD = 0.21;

export const AIR_LOOK = {
  /** Floor darkening at zero air (0..1 alpha of a black wash). */
  darkMax: 0.42,
  /** Below this air level the floor starts to dim (gentle above, so small dips barely show). */
  dimFrom: 0.95,
  /** Haze strength at full air (additive, very faint). */
  hazeMax: 1,
} as const;

/**
 * Breathable air level 0..1 of a room: its pressure, capped by its O₂ share (a full room of inert
 * gas reads as thin as a half-vented one).
 */
export function airLevel(pressure: number, o2Pressure: number): number {
  if (!(pressure > 0)) return 0;
  const o2 = o2Pressure / O2_STANDARD;
  return Math.max(0, Math.min(1, pressure, o2));
}

export interface AirLook {
  /** 0..darkMax: alpha of the darkening wash on the floor. */
  dark: number;
  /** 0..hazeMax: haze brightness. */
  haze: number;
}

/** Floor wash and haze for an air level (see `airLevel`). Monotonic: less air = darker, less haze. */
export function airLook(level: number, out: AirLook = { dark: 0, haze: 0 }): AirLook {
  const l = Math.max(0, Math.min(1, level));
  // Darkness: 0 at dimFrom and above, eased up to darkMax at vacuum.
  const t = l >= AIR_LOOK.dimFrom ? 0 : 1 - l / AIR_LOOK.dimFrom;
  out.dark = AIR_LOOK.darkMax * t * (2 - t);
  // Haze: thins with the air (square: it falls away quickly once the room vents).
  out.haze = AIR_LOOK.hazeMax * l * l;
  return out;
}
