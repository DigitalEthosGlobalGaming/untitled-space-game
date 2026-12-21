import { defineRobot } from '../define';

export const ROBOTS = [
  defineRobot({
    id: 'hauler_drone',
    name: 'Hauler Drone',
    powerSource: 'battery',
    speed: 3,
    carryCapacity: 10,
    batteryCapacity: 600,
    buildCost: [
      { item: 'scrap_plate', qty: 3 },
      { item: 'wire', qty: 2 },
      { item: 'circuit', qty: 1 },
    ],
    startsUnlocked: true,
    tags: ['drone', 'logistics'],
    behaviours: ['robot_power', 'hauler'],
    stats: { powerUse: 4 },
  }),
  defineRobot({
    id: 'builder_bot',
    name: 'Builder Bot',
    powerSource: 'combustion',
    speed: 2,
    carryCapacity: 5,
    o2Use: 0.05,
    buildCost: [
      { item: 'scrap_plate', qty: 4 },
      { item: 'gear', qty: 3 },
    ],
    startsUnlocked: true,
    tags: ['bot', 'construction'],
    behaviours: ['robot_power', 'builder'],
    stats: { buildSpeed: 1 },
  }),
];
