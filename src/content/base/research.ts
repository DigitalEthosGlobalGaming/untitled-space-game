import { defineResearch } from '../define';

export const RESEARCH = [
  // ---- Salvage
  defineResearch({
    id: 'tractor_tuning',
    name: 'Tractor Beam Tuning',
    branch: 'Salvage',
    revealedBy: [{ kind: 'start' }],
    cost: [
      { item: 'scrap_plate', qty: 10 },
      { item: 'data_core', qty: 1 },
    ],
    modifiers: [
      { stat: 'beamSpeed', op: 'pct', value: 0.25, scope: { kind: 'def', id: 'core' } },
      { stat: 'beamRange', op: 'add', value: 4, scope: { kind: 'def', id: 'core' } },
    ],
    ui: { x: 0, y: 0 },
  }),

  // ---- Power
  defineResearch({
    id: 'power_basics',
    name: 'Power Basics',
    branch: 'Power',
    revealedBy: [{ kind: 'start' }],
    cost: [
      { item: 'scrap_plate', qty: 15 },
      { item: 'wire', qty: 5 },
      { item: 'data_core', qty: 1 },
    ],
    unlocks: { buildings: ['solar_panel', 'battery', 'charging_dock'] },
    ui: { x: 2, y: 0 },
  }),
  defineResearch({
    id: 'atmospherics',
    name: 'Atmospherics',
    branch: 'Power',
    prerequisites: ['power_basics'],
    cost: [
      { item: 'circuit', qty: 3 },
      { item: 'data_core', qty: 2 },
    ],
    unlocks: { buildings: ['o2_generator'] },
    ui: { x: 2, y: 1 },
  }),

  // ---- Smelting
  defineResearch({
    id: 'smelting',
    name: 'Smelting',
    branch: 'Smelting',
    prerequisites: ['power_basics'],
    revealedBy: [{ kind: 'prerequisiteUnlocked' }, { kind: 'itemDiscovered', item: 'circuit' }],
    cost: [
      { item: 'gear', qty: 5 },
      { item: 'wire', qty: 10 },
      { item: 'data_core', qty: 2 },
    ],
    unlocks: { buildings: ['smelter'] },
    ui: { x: 4, y: 1 },
  }),
  defineResearch({
    // Nodes beneath Smelting cost smelted materials.
    id: 'circuit_fabrication',
    name: 'Circuit Fabrication',
    branch: 'Smelting',
    prerequisites: ['smelting'],
    cost: [
      { item: 'iron', qty: 20 },
      { item: 'copper', qty: 10 },
      { item: 'data_core', qty: 3 },
    ],
    unlocks: { recipes: ['basic_circuit'] },
    ui: { x: 4, y: 2 },
  }),

  // ---- Efficiency
  defineResearch({
    id: 'efficient_machines',
    name: 'Efficient Machines',
    branch: 'Efficiency',
    prerequisites: ['power_basics'],
    cost: [
      { item: 'circuit', qty: 5 },
      { item: 'data_core', qty: 3 },
    ],
    modifiers: [{ stat: 'powerUse', op: 'pct', value: -0.15, scope: { kind: 'global' } }],
    ui: { x: 6, y: 1 },
  }),
  defineResearch({
    id: 'hot_crucibles',
    name: 'Hot Crucibles',
    branch: 'Efficiency',
    prerequisites: ['smelting', 'efficient_machines'],
    cost: [
      { item: 'iron', qty: 15 },
      { item: 'circuit', qty: 3 },
      { item: 'data_core', qty: 3 },
    ],
    modifiers: [{ stat: 'speed', op: 'pct', value: 0.25, scope: { kind: 'tag', tag: 'smelter' } }],
    ui: { x: 6, y: 2 },
  }),
];
