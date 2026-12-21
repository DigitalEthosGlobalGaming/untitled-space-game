import { defineItem } from '../define';

export const ITEMS = [
  // Raw materials (smelter outputs). Not smeltable themselves.
  defineItem({ id: 'iron', name: 'Iron', description: 'Smelted metal, the start of every steel part.', tags: ['raw', 'metal'], stackSize: 100 }),
  defineItem({ id: 'copper', name: 'Copper', description: 'Conducts well: goes into coils, cells and chips.', tags: ['raw', 'metal'], stackSize: 100 }),
  defineItem({ id: 'gold', name: 'Gold', description: 'Never corrodes. Processors need a little.', tags: ['raw', 'metal', 'precious'], stackSize: 50 }),
  defineItem({ id: 'silicon', name: 'Silicon', description: 'Grown into circuits, processors and solar cells.', tags: ['raw'], stackSize: 100 }),

  // Salvaged components.
  defineItem({
    id: 'scrap_plate',
    name: 'Scrap Plate',
    description: 'Torn hull plating. Almost everything starts with it.',
    tags: ['salvage', 'component'],
    stackSize: 50,
    smeltTime: 2,
    smeltsInto: [
      { item: 'iron', chance: 1, min: 1, max: 2 },
      { item: 'copper', chance: 0.15, min: 1, max: 1 },
    ],
    // Burns poorly in a combustion generator (fuel cells last six times longer).
    fuel: 20,
  }),
  defineItem({
    id: 'gear',
    name: 'Gear',
    description: 'Moving parts for machines and drones.',
    tags: ['salvage', 'component'],
    stackSize: 50,
    smeltTime: 1.5,
    smeltsInto: [{ item: 'iron', chance: 1, min: 1, max: 1 }],
  }),
  defineItem({
    id: 'wire',
    name: 'Wire',
    description: 'Salvaged cable for drones, power and electronics.',
    tags: ['salvage', 'component'],
    stackSize: 100,
    smeltTime: 1,
    smeltsInto: [{ item: 'copper', chance: 1, min: 1, max: 1 }],
  }),
  defineItem({
    id: 'circuit',
    name: 'Circuit',
    description: 'Working electronics for drones, collectors and research.',
    tags: ['salvage', 'component', 'electronic'],
    stackSize: 50,
    smeltTime: 3,
    smeltsInto: [
      { item: 'copper', chance: 0.8, min: 1, max: 1 },
      { item: 'silicon', chance: 0.5, min: 1, max: 1 },
      { item: 'gold', chance: 0.1, min: 1, max: 1 },
    ],
  }),

  // Research currency: delivered to the Core.
  defineItem({ id: 'data_core', name: 'Data Core', description: 'Stored knowledge. The Core spends it on research.', tags: ['data', 'research'], stackSize: 20 }),

  // Fabricated components (tier 2): made from raw materials in a Fabricator, never salvaged.
  // Not smeltable. Later buildings and research cost them.
  defineItem({
    id: 'steel_plate',
    name: 'Steel Plate',
    tags: ['fabricated', 'component', 'metal'],
    stackSize: 50,
    description: 'Pressed iron for airlocks, generators and heavy frames.',
  }),
  defineItem({
    id: 'copper_coil',
    name: 'Copper Coil',
    tags: ['fabricated', 'component', 'electric'],
    stackSize: 50,
    description: 'Wound copper for generators and power storage.',
  }),
  defineItem({
    id: 'processor',
    name: 'Processor',
    tags: ['fabricated', 'component', 'electronic'],
    stackSize: 30,
    description: 'Runs advanced research and drone upgrades.',
  }),
  defineItem({
    id: 'solar_cell',
    name: 'Solar Cell',
    tags: ['fabricated', 'component', 'electric'],
    stackSize: 50,
    description: 'Doped silicon wafer for improved solar panels.',
  }),
  defineItem({
    id: 'alloy_frame',
    name: 'Alloy Frame',
    tags: ['fabricated', 'component', 'metal'],
    stackSize: 30,
    description: 'Steel and copper lattice for large structures.',
  }),
  defineItem({
    id: 'fuel_cell',
    name: 'Fuel Cell',
    tags: ['fabricated', 'fuel'],
    stackSize: 30,
    description: 'Packed reactive fuel for combustion generators.',
    fuel: 120,
  }),
];
