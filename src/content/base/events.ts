import { defineEvent } from '../define';

/**
 * Storyteller events. Each references a behaviour id; the game registers a runner for the ones it
 * runs (src/game/story.ts). Events without a runner are never picked.
 *
 * Common params read by the storyteller:
 * - `warnTicks`: lead time between the warning event and the start (UI: "storm in 10 s").
 * - `durationTicks`: how long it runs (events that end on their own, like a derelict, omit it).
 * - `minTier`: parent tests passed before the storyteller may pick it at random (the test chain
 *   sends the first one itself).
 */
export const EVENTS = [
  defineEvent({
    id: 'debris_shower',
    name: 'Debris Shower',
    weight: 5,
    cooldownTicks: 20 * 60 * 3,
    tags: ['salvage', 'positive'],
    behaviour: 'event_debris_shower',
    params: { count: 12, durationTicks: 20 * 20 },
  }),
  defineEvent({
    id: 'derelict_drift',
    name: 'Derelict Drifts By',
    weight: 2,
    minTick: 20 * 60 * 5,
    cooldownTicks: 20 * 60 * 8,
    tags: ['salvage', 'positive', 'large'],
    behaviour: 'event_derelict',
    params: { size: 'medium' },
  }),
  defineEvent({
    id: 'solar_flare',
    name: 'Solar Flare',
    weight: 2,
    minTick: 20 * 60 * 10,
    cooldownTicks: 20 * 60 * 10,
    tags: ['power', 'negative'],
    behaviour: 'event_solar_flare',
    params: { durationTicks: 20 * 30, solarMultiplier: 0.3 },
  }),
  // T97: dense, fast debris from one side, aimed at the station: hull hits and breaches.
  defineEvent({
    id: 'debris_storm',
    name: 'Debris Storm',
    weight: 4,
    minTick: 20 * 60 * 8,
    cooldownTicks: 20 * 60 * 6,
    tags: ['hull', 'air', 'negative'],
    behaviour: 'event_debris_storm',
    params: {
      warnTicks: 20 * 10,
      durationTicks: 20 * 25,
      /** Pieces per second at intensity 1 (the storyteller's escalation raises it). */
      spawnRate: 2.5,
      /** Approach speed (tiles/s) and its +/- fraction. */
      speed: 5.5,
      speedJitter: 0.15,
      /** Half-width (tiles) of the band of debris, centred on the Core. */
      spread: 5,
      /** Max angle (radians) the storm's heading turns away from the stream's drift. */
      arc: 1.0,
      /** Spawn distance (tiles) from the Core along the heading. */
      spawnDistance: 30,
      /** Debris defs, picked uniformly (repeat an id to weight it). */
      debris: 'rubble,rubble,rubble,planet_chunk,hull_chunk',
      /** Needs at least this many wall/door/airlock tiles. */
      minWalls: 12,
      minTier: 10,
    },
  }),
  // T98: a large, rare wreck drifts past for a limited time; holding it takes several beams.
  defineEvent({
    id: 'derelict_signal',
    name: 'Derelict Signal',
    weight: 2,
    minTick: 20 * 60 * 10,
    cooldownTicks: 20 * 60 * 10,
    tags: ['salvage', 'positive', 'large'],
    behaviour: 'event_derelict_signal',
    params: {
      warnTicks: 20 * 20,
      debris: 'derelict_hulk',
      /** Drift speed (tiles/s), straight along the announced path. */
      speed: 1.6,
      /** Lane distance (tiles) to either side of the Core, min..max. */
      laneMin: 7,
      laneMax: 11,
      /** Removed after this long if no beam holds it (it also leaves when it drifts out of the field). */
      lifetimeTicks: 20 * 150,
      minTier: 11,
    },
  }),
  // T99: a generator (never the Core) shuts down for a while; brownout sheds low-priority buildings.
  defineEvent({
    id: 'power_surge',
    name: 'Power Surge',
    weight: 3,
    minTick: 20 * 60 * 8,
    cooldownTicks: 20 * 60 * 6,
    tags: ['power', 'negative'],
    behaviour: 'event_power_surge',
    params: { warnTicks: 20 * 3, durationTicks: 20 * 40, minTier: 8 },
  }),
];
