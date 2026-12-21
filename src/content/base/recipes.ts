import { defineRecipe } from '../define';

export const RECIPES = [
  // Smelter-free: salvage-only bootstrap.
  defineRecipe({
    id: 'press_gear',
    name: 'Press Gear',
    madeIn: { tag: 'fabricator' },
    inputs: [{ item: 'scrap_plate', qty: 2 }],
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
];
