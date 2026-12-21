// All salvage tuning knobs in one place. Systems take a Partial<SalvageTuning> override.

export const SALVAGE_TUNING = {
  // --- tractor beam ---------------------------------------------------------
  /** Approach gain (1/s): desired pull speed = min(pullSpeed, gain * distance). Controls the
   *  gentle slow-down near the hopper (pullSpeed / gain metres out). */
  beamApproachGain: 0.8,
  /** Velocity-servo time constant (s). Spring k = m*gain/tau, damper c = m/tau. */
  beamResponseTime: 0.25,
  /** Acceleration (m/s^2) the combined beams must be able to give a target to hold it.
   *  If sum(maxForce) < mass * holdAccel the beam strains and eventually snaps. */
  beamHoldAccel: 1.5,
  /** Seconds of continuous overload before beams on a target snap. */
  beamBreakTime: 1.25,
  /** Overload timer recovery rate when not overloaded (x real time). */
  beamOverloadRecovery: 2,
  /** Beams break when the target is farther than range * (1 + slack). Lock needs <= range. */
  beamRangeSlack: 0.1,
  /** Seconds of holding for the pull to reach full speed and force. 0 = no ramp. */
  beamRampTime: 0,
  /** Fraction of pull speed available the moment a target is grabbed (ramps to 1). */
  beamRampStartSpeed: 1,
  /** Fraction of beam force applied the moment a target is grabbed (ramps to 1). Overload
   *  checks always use full force, so the ramp never snaps a beam. */
  beamRampStartForce: 1,
  /** Seconds for unheld debris to ease back to its stream velocity. 0 = off (pure inertia). */
  driftReturnTime: 0,
  /** Free debris whose drift would carry it into a station platform within this many metres
   *  (beyond its own radius) steers sideways along the platform edge (needs driftReturnTime > 0). */
  stationDeflectLookahead: 1,
  /** Damping of target spin while beamed (fraction of angular velocity removed per second). */
  beamSpinDamping: 1.5,
  /** Auto-array emitters re-evaluate targets every N ticks. */
  autoRetargetTicks: 5,
  /** Auto scoring weights (higher score wins). */
  autoScoreValue: 1,
  autoScoreDistance: 0.15,
  autoScoreHazard: 5,

  // --- hand tug (tug.ts) ----------------------------------------------------
  /** Impulse (N·s) of one tug: a piece gains tugImpulse / mass m/s toward the Core... */
  tugImpulse: 20,
  /** ...but never more than this speed toward it. */
  tugMaxSpeed: 9,
  /** Seconds a tug steers the piece before it rejoins the stream. */
  tugDuration: 1,
  /** Time constant (s) of the yank fading: distance per tug is about speed × this. */
  tugDecayTime: 0.35,
  /** Speed limit toward the ring = this × distance left (1/s), so a tug never overshoots it. */
  tugBrakeGain: 2.2,
  /** Within this distance (m) of its stop point a tugged piece settles on the ring and is caught. */
  tugCatchBand: 1.5,
  /** Time constant (s) of that settling. */
  tugBrakeTime: 0.1,

  // --- hopper / catch quality ----------------------------------------------
  /** Speed (m/s) below which debris inside a hopper is consumed. */
  hopperCaptureSpeed: 1.2,
  /** Entry (impact) speed at or below which a catch is "clean". */
  cleanCatchSpeed: 2.0,
  /** Loot quantity multiplier for clean catches. */
  cleanCatchBonus: 1.5,
  /** Loot quantity multiplier for rough catches. */
  roughCatchMultiplier: 1.0,

  // --- structure strikes ---------------------------------------------------
  /** 1: debris that hits station structure (hull walls, or a platform tile with a building) is
   *  wrecked: removed with no loot. 0: it bounces off as before. */
  wreckOnStructureHit: 1,
  /** Contact slack (m) beyond a piece's bounding radius when testing it against building tiles
   *  (platforms are solid, so free debris only ever touches their edge). */
  structureContactMargin: 0.05,

  // --- debris stream --------------------------------------------------------
  /** Extra margin outside play bounds before debris despawns. */
  despawnMargin: 4,
  /** Rare wrecks spawned via the event hook move this much faster than the stream mean. */
  wreckSpeedMultiplier: 1.3,
} as const;

export type SalvageTuning = { -readonly [K in keyof typeof SALVAGE_TUNING]: number };

export function resolveTuning(overrides?: Partial<SalvageTuning>): SalvageTuning {
  return { ...SALVAGE_TUNING, ...overrides };
}
