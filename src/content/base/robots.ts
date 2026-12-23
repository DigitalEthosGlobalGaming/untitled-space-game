import { defineRobot } from '../define';

export const ROBOTS = [
  defineRobot({
    id: 'drone',
    model: 'kenney/space-kit/models/rover.glb',
    name: 'Drone',
    description: 'A small ground robot: hauls items, builds, repairs and deconstructs. Walks on platforms only.',
    powerSource: 'battery',
    /** Tiles per second. */
    speed: 2.5,
    /** Items of one type. */
    carryCapacity: 5,
    /** Energy units. */
    batteryCapacity: 100,
    buildCost: [
      { item: 'scrap_plate', qty: 4 },
      { item: 'wire', qty: 2 },
      { item: 'gear', qty: 2 },
      { item: 'circuit', qty: 1 },
    ],
    startsUnlocked: true,
    tags: ['drone'],
    behaviours: ['drone'],
    // reach: build/repair/deconstruct range in tiles (Chebyshev, so diagonals count). Hauling and
    // charging always need contact (CONTACT_REACH in sim/drones).
    // buildSpeed: build seconds per second. repairRate: integrity per second.
    // douseRate: fire heat (0..1) taken out per second.
    // Drains are energy per second: idle (standing or queued, not charging), moving,
    // building/deconstructing/dousing, repairing. Idle drain is high enough that an idle drone heads back
    // to a charger and parks there (full -> top-up threshold in about 70 s).
    stats: {
      reach: 1,
      buildSpeed: 1,
      repairRate: 25,
      douseRate: 0.15,
      idleDrain: 0.4,
      moveDrain: 0.4,
      workDrain: 1,
      repairDrain: 2.5,
    },
  }),
];
