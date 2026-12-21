import { defineRecipe } from '../define';

export const RECIPES = [
  // Smelter-free: salvage-only bootstrap.
  defineRecipe({
    id: 'press_gear',
    name: 'Press Gear',
    madeIn: { tag: 'fabricator' },
    inputs: [{ item: 'scrap_plate', qty: 3 }],
    outputs: [{ item: 'gear', qty: 1 }],
    time: 3,
    startsUnlocked: true,
  }),
  defineRecipe({
    id: 'basic_circuit',
    name: 'Basic Circuit',
    madeIn: { tag: 'fabricator' },
    inputs: [
      { item: 'wire', qty: 3 },
      { item: 'silicon', qty: 1 },
    ],
    outputs: [{ item: 'circuit', qty: 1 }],
    time: 5,
  }),

  // ---- Tier 2: advanced components from raw materials (unlocked by research).
  defineRecipe({
    id: 'steel_plate',
    name: 'Steel Plate',
    madeIn: { tag: 'fabricator' },
    inputs: [{ item: 'iron', qty: 2 }],
    outputs: [{ item: 'steel_plate', qty: 1 }],
    time: 4,
  }),
  defineRecipe({
    id: 'copper_coil',
    name: 'Copper Coil',
    madeIn: { tag: 'fabricator' },
    inputs: [{ item: 'copper', qty: 2 }],
    outputs: [{ item: 'copper_coil', qty: 1 }],
    time: 3,
  }),
  defineRecipe({
    id: 'fuel_cell',
    name: 'Fuel Cell',
    madeIn: { tag: 'fabricator' },
    inputs: [
      { item: 'scrap_plate', qty: 2 },
      { item: 'copper', qty: 1 },
    ],
    outputs: [{ item: 'fuel_cell', qty: 1 }],
    time: 6,
  }),
  defineRecipe({
    id: 'processor',
    name: 'Processor',
    madeIn: { tag: 'fabricator' },
    inputs: [
      { item: 'silicon', qty: 2 },
      { item: 'gold', qty: 1 },
      { item: 'copper', qty: 1 },
    ],
    outputs: [{ item: 'processor', qty: 1 }],
    time: 8,
  }),
  defineRecipe({
    id: 'solar_cell',
    name: 'Solar Cell',
    madeIn: { tag: 'fabricator' },
    inputs: [
      { item: 'silicon', qty: 2 },
      { item: 'copper', qty: 1 },
    ],
    outputs: [{ item: 'solar_cell', qty: 1 }],
    time: 5,
  }),
  defineRecipe({
    id: 'alloy_frame',
    name: 'Alloy Frame',
    madeIn: { tag: 'fabricator' },
    inputs: [
      { item: 'steel_plate', qty: 2 },
      { item: 'copper_coil', qty: 1 },
    ],
    outputs: [{ item: 'alloy_frame', qty: 1 }],
    time: 6,
  }),
];
