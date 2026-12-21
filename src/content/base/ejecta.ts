import { defineDebris, defineLootTable } from '../define';

/**
 * Debris made by breaches (T102): station things blown out of a venting room. They never spawn in
 * the stream (spawnWeight 0). Their loot table rolls nothing: a caught lost drone is rebuilt at
 * the Core, and caught cargo hands back exactly the items it carried (sim/atmosphere/breach.ts).
 */
export const EJECTA_LOOT_TABLES = [
  // Rolls nothing; the entry only satisfies validation.
  defineLootTable({ id: 'ejecta_loot', rolls: { min: 0, max: 0 }, entries: [{ item: 'scrap_plate', weight: 1, min: 0, max: 0 }] }),
];

export const EJECTA_DEBRIS = [
  defineDebris({
    id: 'lost_drone',
    name: 'Lost Drone',
    mass: 0.4,
    radius: 0.35,
    lootTable: 'ejecta_loot',
    spawnWeight: 0,
    breakTime: 1,
    value: 4,
    tags: ['ejecta', 'drone'],
    models: ['kenney/space-kit/models/rover.glb'],
  }),
  defineDebris({
    id: 'ejected_cargo',
    name: 'Ejected Cargo',
    mass: 0.3,
    radius: 0.3,
    lootTable: 'ejecta_loot',
    spawnWeight: 0,
    breakTime: 1,
    value: 2,
    tags: ['ejecta', 'cargo'],
    models: ['kenney/space-station-kit/models/container.glb'],
  }),
];
