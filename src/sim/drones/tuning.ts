/**
 * Drone AI tuning. Defaults live in src/game/config.ts (DRONE_TUNING); per-drone stats (speed,
 * reach, carry, drains, build speed) are content stats on the robot def so research can modify
 * them.
 */
export interface DroneWeights {
  /** Battery below `lowBattery`: go charge (preempts everything). */
  recharge: number;
  /** Put out a fire. */
  douse: number;
  repair: number;
  build: number;
  deconstruct: number;
  haul: number;
  /** Idle and below `topUpBelow`: top up at a charger. */
  topUp: number;
}

export interface DroneTuning {
  /** Robot def id the Core fabricates. */
  robot: string;
  startingDrones: number;
  /** Base drone cap; buildings with a `droneCapacity` stat (Drone Hubs) add to it. */
  maxDrones: number;
  /** Battery fraction below which drones drop work and recharge. */
  lowBattery: number;
  /** Idle drones below this fraction top up. */
  topUpBelow: number;
  /**
   * Idle drones with no work park at a charger: one farther than this many tiles (Chebyshev, to
   * the charger footprint) from every charger walks to one and charges to full there. Parked
   * drones only top up again below `topUpBelow` (hysteresis: no charge/idle flapping).
   */
  parkRadius: number;
  /** Stop charging at this fraction. */
  chargedAt: number;
  /** Speed multiplier with a flat battery (crawl to a charger). */
  flatSpeedFactor: number;
  /** Ticks between periodic re-thinks (idle drones look for work; busy ones check battery). */
  thinkIntervalTicks: number;
  /** Ticks a drone skips a target it failed to reach. */
  avoidTicks: number;
  /** Path searches solved per tick (PathRequestQueue cap). */
  pathRequestsPerTick: number;
  /** Utility weights: score = weight × 1 / (1 + distance / distanceFalloff). Order is tunable. */
  weights: DroneWeights;
  /** Tiles at which a target's score halves. */
  distanceFalloff: number;
  /** Nearest targets checked per category per think (bounds think cost). */
  candidatesPerCategory: number;
  /** Extra virtual tiles per drone already queued at a full charger. */
  chargerQueuePenalty: number;
  /** Give up on a charger that stayed unpowered this many ticks. */
  unpoweredChargerTicks: number;
  /** Logistics priority of the Core's drone-fabrication request (0..10). */
  droneOrderPriority: number;
}
