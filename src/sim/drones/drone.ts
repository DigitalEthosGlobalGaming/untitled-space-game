/**
 * Drone component: previous position (render interpolation) and the drone's mind, a small
 * JSON blob saved with the ECS snapshot.
 */
import { defineComponent, field } from '../ecs/component';
import type { DeconTarget } from '../construction/construction';

export type DroneTask =
  /** go -> wait (charger full) -> charge. `low` = forced by a low battery (vs an idle top-up). */
  | { kind: 'recharge'; charger: number; phase: 'go' | 'wait' | 'charge'; low: boolean; unpowered: number }
  | { kind: 'repair'; tile: number; phase: 'go' | 'work' }
  /** Repair a building damaged by fire. */
  | { kind: 'mend'; building: number; phase: 'go' | 'work' }
  /** Put out a burning building. */
  | { kind: 'douse'; building: number; phase: 'go' | 'work' }
  | { kind: 'build'; site: number; phase: 'go' | 'work' }
  | { kind: 'deconstruct'; target: DeconTarget; phase: 'go' | 'work'; progress: number }
  /** Haul follows the logistics job's stage (pickup, then dropoff). */
  | { kind: 'haul'; job: number };

export type DroneTaskKind = DroneTask['kind'];

export interface DroneNav {
  /** Goal tile (a stand tile in reach of the target). */
  goal: number;
  /** Tile indices start..goal (null while pending or after a failure). */
  path: number[] | null;
  /** Next path index to walk to. */
  idx: number;
  pending: boolean;
  failed: boolean;
}

export type DroneActivity = 'idle' | 'move' | 'build' | 'douse' | 'repair' | 'deconstruct' | 'charge' | 'wait';

export interface DroneMind {
  task: DroneTask | null;
  carry: { item: string; qty: number } | null;
  nav: DroneNav | null;
  /** Target key ('e:<eid>' / 't:<tile>') -> tick until which this drone skips it. */
  avoid: Record<string, number>;
  activity: DroneActivity;
  /** World point being worked on (render effects). */
  wx: number;
  wy: number;
  /** Facing (radians, atan2(dx, dz) convention like the renderer). */
  heading: number;
  /**
   * Airlock being cycled through (T103): the drone waits on `tile` until `until` (tick), then walks
   * on. Kept until it leaves the tile so it cycles once per pass. Absent in older saves.
   */
  airlock?: { tile: number; until: number };
}

export const Drone = defineComponent('Drone', {
  prevX: 'f32',
  prevY: 'f32',
  mind: field.object<DroneMind>(),
});

export function newMind(): DroneMind {
  return { task: null, carry: null, nav: null, avoid: {}, activity: 'idle', wx: 0, wy: 0, heading: 0 };
}
