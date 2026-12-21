import { defineItem } from '../define';

export const ITEMS = [
  // Raw materials (smelter outputs). Not smeltable themselves.
  defineItem({ id: 'iron', name: 'Iron', tags: ['raw', 'metal'], stackSize: 100 }),
  defineItem({ id: 'copper', name: 'Copper', tags: ['raw', 'metal'], stackSize: 100 }),
  defineItem({ id: 'gold', name: 'Gold', tags: ['raw', 'metal', 'precious'], stackSize: 50 }),
  defineItem({ id: 'silicon', name: 'Silicon', tags: ['raw'], stackSize: 100 }),

  // Salvaged components.
  defineItem({
    id: 'scrap_plate',
    name: 'Scrap Plate',
    tags: ['salvage', 'component'],
    stackSize: 50,
    smeltTime: 2,
    smeltsInto: [
      { item: 'iron', chance: 1, min: 1, max: 2 },
      { item: 'copper', chance: 0.15, min: 1, max: 1 },
    ],
  }),
  defineItem({
    id: 'gear',
    name: 'Gear',
    tags: ['salvage', 'component'],
    stackSize: 50,
    smeltTime: 1.5,
    smeltsInto: [{ item: 'iron', chance: 1, min: 1, max: 1 }],
  }),
  defineItem({
    id: 'wire',
    name: 'Wire',
    tags: ['salvage', 'component'],
    stackSize: 100,
    smeltTime: 1,
    smeltsInto: [{ item: 'copper', chance: 1, min: 1, max: 1 }],
  }),
  defineItem({
    id: 'circuit',
    name: 'Circuit',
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
  defineItem({ id: 'data_core', name: 'Data Core', tags: ['data', 'research'], stackSize: 20 }),
];
