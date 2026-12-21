/**
 * Utility scoring for drone job choice. Each category's best candidate is scored as
 * `weight × falloff(distance)`; the highest score wins. Weights set the default order
 * (recharge > repair > build > deconstruct > haul > top-up) and the distance falloff lets a much
 * closer lower-priority job win when weights are close. Tune in DRONE_TUNING.weights.
 */
import type { DroneTuning, DroneWeights } from './tuning';

export type UtilityCategory = keyof DroneWeights;

/** 1 at distance 0, 0.5 at `falloff` tiles. */
export function distanceFalloff(dist: number, falloff: number): number {
  return 1 / (1 + Math.max(0, dist) / Math.max(1e-6, falloff));
}

export function utilityScore(t: DroneTuning, cat: UtilityCategory, dist: number): number {
  return t.weights[cat] * distanceFalloff(dist, t.distanceFalloff);
}

/** Battery urgency: 0 above `low`, rising to 1 at empty. */
export function batteryUrgency(frac: number, low: number): number {
  if (frac >= low) return 0;
  return Math.min(1, 1 - frac / Math.max(1e-6, low)) * 0.5 + 0.5;
}
