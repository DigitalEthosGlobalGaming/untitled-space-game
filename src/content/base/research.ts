import { defineResearch } from '../define';
import type { ModifierScope } from '../types';

/**
 * The research tree. `core_uplink` ("Construction") is the root (centre of the tree screen) and
 * the only thing a new station can research: it unlocks platforms, walls and doors. Three
 * branches grow from it: Storage, Salvage and Power. Robotics and Construction (drone
 * efficiency) hang off Storage; Efficiency hangs off Power + Salvage. A node only becomes
 * visible once all of its prerequisites are unlocked. Costs are delivered to the Core (it feeds
 * research from its own output first, so no drone is needed for the root).
 *
 * The root keeps the id `core_uplink` so saves that already researched it keep their unlocks.
 *
 * `layout.lane` nudges a node sideways inside its branch so siblings don't overlap; positions
 * come from the data, so adding a node never moves the others.
 */
const DRONE: ModifierScope = { kind: 'def', id: 'drone' };
const CORE: ModifierScope = { kind: 'def', id: 'core' };
const COLLECTOR: ModifierScope = { kind: 'def', id: 'collector' };

export const RESEARCH = [
  // ---- Root
  defineResearch({
    id: 'core_uplink',
    name: 'Construction',
    branch: 'Core',
    description: 'Wake the Core’s fabrication lattice: drones can lay platforms, walls and doors.',
    cost: [{ item: 'scrap_plate', qty: 2 }],
    unlocks: { buildings: ['platform', 'wall', 'door'] },
  }),

  // ---- Storage
  defineResearch({
    id: 'storage_crates',
    name: 'Storage Crates',
    branch: 'Storage',
    prerequisites: ['core_uplink'],
    description: 'Unlocks the Storage Crate.',
    cost: [
      { item: 'scrap_plate', qty: 4 },
      { item: 'wire', qty: 1 },
    ],
    unlocks: { buildings: ['storage_crate'] },
  }),
  defineResearch({
    id: 'bulk_storage',
    name: 'Bulk Storage',
    branch: 'Storage',
    prerequisites: ['storage_crates'],
    description: 'Unlocks the 2×2 Large Storage crate.',
    cost: [
      { item: 'data_core', qty: 2 },
      { item: 'scrap_plate', qty: 8 },
      { item: 'gear', qty: 2 },
    ],
    unlocks: { buildings: ['storage_crate_large'] },
  }),
  defineResearch({
    id: 'compressed_stacking',
    name: 'Compressed Stacking',
    branch: 'Storage',
    prerequisites: ['bulk_storage'],
    description: 'Every storage crate holds 50% more.',
    cost: [
      { item: 'data_core', qty: 3 },
      { item: 'gear', qty: 4 },
      { item: 'circuit', qty: 2 },
    ],
    modifiers: [{ stat: 'storageCapacity', op: 'pct', value: 0.5, scope: { kind: 'tag', tag: 'storage' } }],
  }),

  // ---- Salvage
  defineResearch({
    id: 'salvage_collectors',
    name: 'Salvage Collectors',
    branch: 'Salvage',
    prerequisites: ['core_uplink'],
    description: 'Unlocks the Collector, and extends the Core’s tractor beam reach.',
    cost: [
      { item: 'scrap_plate', qty: 6 },
      { item: 'wire', qty: 2 },
      { item: 'data_core', qty: 1 },
    ],
    unlocks: { buildings: ['collector'] },
    modifiers: [{ stat: 'beamRange', op: 'add', value: 2, scope: CORE }],
  }),
  defineResearch({
    id: 'tractor_tuning',
    name: 'Tractor Tuning',
    branch: 'Salvage',
    prerequisites: ['salvage_collectors'],
    layout: { lane: -0.6 },
    description: 'The Core’s beam pulls faster and harder.',
    cost: [
      { item: 'data_core', qty: 2 },
      { item: 'scrap_plate', qty: 6 },
      { item: 'wire', qty: 2 },
    ],
    modifiers: [
      { stat: 'beamSpeed', op: 'pct', value: 0.2, scope: CORE },
      { stat: 'beamStrength', op: 'pct', value: 0.2, scope: CORE },
    ],
  }),
  defineResearch({
    id: 'heavy_lift',
    name: 'Heavy Lift',
    branch: 'Salvage',
    prerequisites: ['tractor_tuning'],
    layout: { lane: -0.6 },
    description: 'Overdrive the Core’s beam emitters for wrecks and dense debris.',
    cost: [
      { item: 'data_core', qty: 3 },
      { item: 'gear', qty: 6 },
      { item: 'circuit', qty: 2 },
    ],
    modifiers: [{ stat: 'beamStrength', op: 'pct', value: 0.5, scope: CORE }],
  }),
  defineResearch({
    id: 'collector_lenses',
    name: 'Collector Lenses',
    branch: 'Salvage',
    prerequisites: ['salvage_collectors'],
    layout: { lane: 0.6 },
    description: 'Collectors reach 2 tiles further and pull 25% faster.',
    cost: [
      { item: 'data_core', qty: 3 },
      { item: 'wire', qty: 4 },
      { item: 'circuit', qty: 2 },
    ],
    modifiers: [
      { stat: 'beamRange', op: 'add', value: 2, scope: COLLECTOR },
      { stat: 'beamSpeed', op: 'pct', value: 0.25, scope: COLLECTOR },
    ],
  }),
  defineResearch({
    id: 'dual_emitters',
    // Id kept for saves; this used to raise beamCapacity, but a collector pulls one piece at a time.
    name: 'Reinforced Emitters',
    branch: 'Salvage',
    prerequisites: ['collector_lenses'],
    layout: { lane: 0.6 },
    description: 'Collector beams pull 50% harder, so heavy pieces come in without straining.',
    cost: [
      { item: 'data_core', qty: 4 },
      { item: 'gear', qty: 4 },
      { item: 'circuit', qty: 4 },
    ],
    modifiers: [{ stat: 'beamStrength', op: 'pct', value: 0.5, scope: COLLECTOR }],
  }),

  // ---- Robotics (off Storage)
  defineResearch({
    id: 'servo_tuning',
    name: 'Servo Tuning',
    branch: 'Robotics',
    prerequisites: ['storage_crates'],
    description: 'Drones move 20% faster.',
    cost: [
      { item: 'data_core', qty: 2 },
      { item: 'gear', qty: 4 },
      { item: 'wire', qty: 2 },
    ],
    modifiers: [{ stat: 'speed', op: 'pct', value: 0.2, scope: DRONE }],
  }),
  defineResearch({
    id: 'cargo_frames',
    name: 'Cargo Frames',
    branch: 'Robotics',
    prerequisites: ['servo_tuning'],
    layout: { lane: -0.6 },
    description: 'Drones carry 3 more items per trip.',
    cost: [
      { item: 'data_core', qty: 3 },
      { item: 'scrap_plate', qty: 6 },
      { item: 'gear', qty: 4 },
    ],
    modifiers: [{ stat: 'carryCapacity', op: 'add', value: 3, scope: DRONE }],
  }),
  defineResearch({
    id: 'sprint_actuators',
    name: 'Sprint Actuators',
    branch: 'Robotics',
    prerequisites: ['servo_tuning'],
    layout: { lane: 0.6 },
    description: 'Drones move another 25% faster.',
    cost: [
      { item: 'data_core', qty: 4 },
      { item: 'gear', qty: 6 },
      { item: 'circuit', qty: 3 },
    ],
    modifiers: [{ stat: 'speed', op: 'pct', value: 0.25, scope: DRONE }],
  }),

  // ---- Construction efficiency (off Storage)
  defineResearch({
    id: 'rapid_assembly',
    name: 'Rapid Assembly',
    branch: 'Construction',
    prerequisites: ['storage_crates'],
    description: 'Drones build and deconstruct 30% faster.',
    cost: [
      { item: 'data_core', qty: 2 },
      { item: 'scrap_plate', qty: 4 },
      { item: 'gear', qty: 4 },
    ],
    modifiers: [{ stat: 'buildSpeed', op: 'pct', value: 0.3, scope: DRONE }],
  }),
  defineResearch({
    id: 'extended_arms',
    name: 'Extended Arms',
    branch: 'Construction',
    prerequisites: ['rapid_assembly'],
    layout: { lane: -0.6 },
    description: 'Drones build, repair and pick up from one tile further away.',
    cost: [
      { item: 'data_core', qty: 3 },
      { item: 'gear', qty: 4 },
      { item: 'circuit', qty: 2 },
    ],
    modifiers: [{ stat: 'reach', op: 'add', value: 1, scope: DRONE }],
  }),
  defineResearch({
    id: 'field_repair',
    name: 'Field Repair',
    branch: 'Construction',
    prerequisites: ['rapid_assembly'],
    layout: { lane: 0.6 },
    description: 'Drones patch hull damage 50% faster.',
    cost: [
      { item: 'data_core', qty: 2 },
      { item: 'scrap_plate', qty: 6 },
      { item: 'wire', qty: 2 },
    ],
    modifiers: [{ stat: 'repairRate', op: 'pct', value: 0.5, scope: DRONE }],
  }),

  // ---- Power
  defineResearch({
    id: 'power_distribution',
    name: 'Power Distribution',
    branch: 'Power',
    prerequisites: ['core_uplink'],
    description: 'Unlocks the Power Node: carries power beyond the Core’s reach.',
    cost: [
      { item: 'data_core', qty: 2 },
      { item: 'scrap_plate', qty: 4 },
      { item: 'wire', qty: 4 },
    ],
    unlocks: { buildings: ['power_node'] },
  }),
  defineResearch({
    id: 'drone_chargers',
    name: 'Drone Chargers',
    branch: 'Power',
    prerequisites: ['power_distribution'],
    layout: { lane: -0.6 },
    description: 'Unlocks the 1×1 Charger, so drones can recharge away from the Core.',
    cost: [
      { item: 'data_core', qty: 2 },
      { item: 'wire', qty: 4 },
      { item: 'circuit', qty: 2 },
    ],
    unlocks: { buildings: ['charger'] },
  }),
  defineResearch({
    id: 'drone_hubs',
    name: 'Drone Hubs',
    branch: 'Power',
    prerequisites: ['drone_chargers'],
    layout: { lane: -0.6 },
    description: 'Unlocks the 2×2 Drone Hub: charges four drones at once and raises the drone limit by four.',
    cost: [
      { item: 'data_core', qty: 4 },
      { item: 'wire', qty: 6 },
      { item: 'gear', qty: 4 },
      { item: 'circuit', qty: 4 },
    ],
    unlocks: { buildings: ['drone_hub'] },
  }),
  defineResearch({
    id: 'solar_arrays',
    name: 'Solar Arrays',
    branch: 'Power',
    prerequisites: ['power_distribution'],
    layout: { lane: 0.6 },
    description: 'Unlocks the Solar Panel.',
    cost: [
      { item: 'data_core', qty: 3 },
      { item: 'wire', qty: 6 },
      { item: 'circuit', qty: 2 },
    ],
    unlocks: { buildings: ['solar_panel'] },
  }),
  defineResearch({
    id: 'battery_banks',
    name: 'Battery Banks',
    branch: 'Power',
    prerequisites: ['solar_arrays'],
    layout: { lane: 0.6 },
    description: 'Unlocks the Battery: stores surplus power for busy moments.',
    cost: [
      { item: 'data_core', qty: 4 },
      { item: 'wire', qty: 6 },
      { item: 'circuit', qty: 4 },
    ],
    unlocks: { buildings: ['battery'] },
  }),

  // ---- Efficiency (off Power + Salvage)
  defineResearch({
    id: 'efficient_collectors',
    name: 'Efficient Collectors',
    branch: 'Efficiency',
    prerequisites: ['power_distribution', 'salvage_collectors'],
    description: 'Collectors draw 25% less power while pulling.',
    cost: [
      { item: 'data_core', qty: 2 },
      { item: 'wire', qty: 4 },
      { item: 'circuit', qty: 1 },
    ],
    modifiers: [{ stat: 'beamPower', op: 'pct', value: -0.25, scope: COLLECTOR }],
  }),
  defineResearch({
    id: 'dense_cells',
    name: 'Dense Cells',
    branch: 'Efficiency',
    prerequisites: ['efficient_collectors'],
    layout: { lane: -0.6 },
    description: 'Drone batteries hold 50% more charge.',
    cost: [
      { item: 'data_core', qty: 3 },
      { item: 'wire', qty: 4 },
      { item: 'circuit', qty: 2 },
    ],
    modifiers: [{ stat: 'batteryCapacity', op: 'pct', value: 0.5, scope: DRONE }],
  }),
  defineResearch({
    id: 'low_power_motors',
    name: 'Low-Power Motors',
    branch: 'Efficiency',
    prerequisites: ['efficient_collectors'],
    layout: { lane: 0.6 },
    description: 'Drones use 25% less energy moving and idling.',
    cost: [
      { item: 'data_core', qty: 3 },
      { item: 'gear', qty: 4 },
      { item: 'circuit', qty: 2 },
    ],
    modifiers: [
      { stat: 'moveDrain', op: 'pct', value: -0.25, scope: DRONE },
      { stat: 'idleDrain', op: 'pct', value: -0.25, scope: DRONE },
    ],
  }),
  defineResearch({
    id: 'fast_charging',
    name: 'Fast Charging',
    branch: 'Efficiency',
    prerequisites: ['dense_cells'],
    layout: { lane: -0.6 },
    description: 'The Core and chargers recharge drones 50% faster.',
    cost: [
      { item: 'data_core', qty: 4 },
      { item: 'wire', qty: 6 },
      { item: 'circuit', qty: 3 },
    ],
    modifiers: [{ stat: 'chargeRate', op: 'pct', value: 0.5, scope: { kind: 'tag', tag: 'charger' } }],
  }),
];
