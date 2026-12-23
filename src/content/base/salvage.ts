import { defineDebris, defineLootTable } from '../define';

/**
 * Model paths are render hints only (the sim never reads them), relative to the assets root.
 * Loot is limited to the base tier (scrap, wire, gear, circuit, data). Raw materials (silicon,
 * iron, copper, gold) are a later tier and must not drop yet (content.test enforces this).
 * Balance (T108): scrap is the common drop; gears are uncommon (the Fabricator presses them from scrap).
 */
const salvage = (...names: string[]): string[] => names.map((n) => `models/salvage/${n}.glb`);

export const LOOT_TABLES = [
  defineLootTable({
    id: 'rubble_loot',
    rolls: { min: 1, max: 1 },
    entries: [
      { item: 'scrap_plate', weight: 10, min: 1, max: 3 },
      { item: 'wire', weight: 2, min: 1, max: 2 },
    ],
  }),
  defineLootTable({
    id: 'hull_chunk_loot',
    rolls: { min: 1, max: 2 },
    entries: [
      { item: 'scrap_plate', weight: 14, min: 2, max: 5 },
      { item: 'gear', weight: 2, min: 1, max: 1 },
      { item: 'wire', weight: 3, min: 1, max: 3 },
    ],
  }),
  defineLootTable({
    id: 'crystal_rock_loot',
    rolls: { min: 1, max: 2 },
    entries: [
      { item: 'circuit', weight: 4, min: 1, max: 1 },
      { item: 'wire', weight: 3, min: 1, max: 2 },
      { item: 'scrap_plate', weight: 5, min: 1, max: 3 },
      { item: 'data_core', weight: 1, min: 1, max: 1 },
    ],
  }),
  defineLootTable({
    id: 'cargo_crate_loot',
    rolls: { min: 1, max: 3 },
    emptyWeight: 2,
    entries: [
      { item: 'circuit', weight: 4, min: 1, max: 2 },
      { item: 'wire', weight: 5, min: 2, max: 5 },
      { item: 'gear', weight: 2, min: 1, max: 2 },
      { item: 'scrap_plate', weight: 4, min: 2, max: 4 },
      { item: 'data_core', weight: 1, min: 1, max: 1 },
    ],
  }),
  defineLootTable({
    id: 'volatile_canister_loot',
    rolls: { min: 1, max: 2 },
    entries: [
      { item: 'scrap_plate', weight: 8, min: 1, max: 3 },
      { item: 'circuit', weight: 3, min: 1, max: 1 },
      { item: 'data_core', weight: 1, min: 1, max: 2 },
    ],
  }),
  defineLootTable({
    id: 'derelict_wreck_loot',
    rolls: { min: 3, max: 5 },
    guaranteed: [{ item: 'data_core', min: 1, max: 2 }],
    entries: [
      { item: 'circuit', weight: 4, min: 1, max: 3 },
      { item: 'gear', weight: 2, min: 1, max: 3 },
      { item: 'scrap_plate', weight: 8, min: 5, max: 10 },
    ],
  }),
  // Derelict signal (T98): the big one. Always data cores.
  defineLootTable({
    id: 'derelict_hulk_loot',
    rolls: { min: 4, max: 6 },
    guaranteed: [{ item: 'data_core', min: 3, max: 4 }],
    entries: [
      { item: 'circuit', weight: 5, min: 2, max: 3 },
      { item: 'data_core', weight: 2, min: 1, max: 2 },
      { item: 'gear', weight: 2, min: 1, max: 3 },
      { item: 'wire', weight: 3, min: 2, max: 4 },
      { item: 'scrap_plate', weight: 7, min: 5, max: 10 },
    ],
  }),
];

export const DEBRIS = [
  defineDebris({
    id: 'rubble',
    name: 'Rubble',
    mass: 2,
    radius: 0.45,
    lootTable: 'rubble_loot',
    spawnWeight: 10,
    value: 1,
    tags: ['rock'],
    models: salvage('pebble-a', 'pebble-b', 'pebble-c', 'rock-c', 'rubble-a', 'rubble-b'),
  }),
  defineDebris({
    id: 'hull_chunk',
    name: 'Hull Chunk',
    mass: 5,
    radius: 0.85,
    shape: { kind: 'box', halfX: 0.8, halfZ: 0.45, halfY: 0.2 },
    lootTable: 'hull_chunk_loot',
    spawnWeight: 6,
    breakTime: 3,
    value: 2,
    tags: ['metal'],
    models: salvage(
      'hull-panel-a', 'hull-sheet', 'plate-shard-a', 'grate', 'beams-crossed',
      'beams-star', 'truss-bent', 'truss-broken', 'solar-a', 'engine-block',
    ),
  }),
  defineDebris({
    id: 'planet_chunk',
    name: 'Planet Chunk',
    mass: 8,
    radius: 0.8,
    lootTable: 'hull_chunk_loot',
    spawnWeight: 3,
    breakTime: 4,
    value: 2.5,
    tags: ['rock'],
    models: salvage('rock-a', 'rock-b', 'rock-d', 'rock-e', 'rock-rough', 'rock-pitted-a', 'rock-pitted-b'),
  }),
  defineDebris({
    id: 'crystal_rock',
    name: 'Crystal Rock',
    mass: 3,
    radius: 0.55,
    lootTable: 'crystal_rock_loot',
    spawnWeight: 3,
    value: 3,
    tags: ['rock', 'crystal'],
    models: salvage('rock-crystal-a', 'rock-crystal-b'),
  }),
  defineDebris({
    id: 'cargo_crate',
    name: 'Cargo Crate',
    mass: 2,
    radius: 0.6,
    lootTable: 'cargo_crate_loot',
    spawnWeight: 3,
    breakTime: 2,
    value: 3,
    tags: ['container'],
    models: salvage('crate-a', 'crate-b'),
  }),
  defineDebris({
    id: 'volatile_canister',
    name: 'Volatile Canister',
    mass: 1.5,
    radius: 0.35,
    lootTable: 'volatile_canister_loot',
    hazards: ['volatile', 'pressurized'],
    spawnWeight: 1.5,
    breakTime: 1.5,
    value: 4,
    volatile: { maxPullSpeed: 3, impactImpulse: 6, radius: 4, impulse: 25, wallDamage: 30, fuse: 0.7 },
    tags: ['container', 'hazard'],
    models: salvage('power-cell-a', 'power-cell-b', 'power-cell-c', 'tank-a', 'tank-b'),
  }),
  defineDebris({
    id: 'derelict_wreck',
    name: 'Derelict Wreck',
    mass: 60,
    radius: 1.9,
    shape: { kind: 'box', halfX: 1.6, halfZ: 1.0, halfY: 0.6 },
    lootTable: 'derelict_wreck_loot',
    spawnWeight: 0,
    breakTime: 10,
    value: 25,
    wreck: true,
    restitution: 0.1,
    tags: ['wreck', 'large'],
    models: salvage('clump-engine', 'clump-hull', 'clump-plates', 'clump-rock', 'clump-tanks', 'clump-truss'),
  }),
  // Derelict signal wreck: too heavy for the Core beam alone (mass × beamHoldAccel > one beam's
  // force), so collectors in range must assist (or research must raise beam strength).
  defineDebris({
    id: 'derelict_hulk',
    name: 'Derelict Hulk',
    mass: 90,
    radius: 2.4,
    shape: { kind: 'box', halfX: 2.1, halfZ: 1.2, halfY: 0.7 },
    lootTable: 'derelict_hulk_loot',
    spawnWeight: 0,
    breakTime: 14,
    value: 40,
    wreck: true,
    restitution: 0.05,
    tags: ['wreck', 'large'],
    models: salvage('hull-barrel', 'clump-engine', 'clump-hull', 'clump-plates'),
  }),
];
