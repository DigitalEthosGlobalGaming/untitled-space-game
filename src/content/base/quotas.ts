import { defineQuota } from '../define';

/**
 * The parent's quotas (T119), in order, one at a time beside the tests. Each asks for a steady rate
 * of one item at the Core; meeting it raises the station level. They start with what the Core's
 * own beam brings in and move on to machine products, so each step up asks for a longer chain.
 *
 * Keep holdSeconds above the 60 s window (QUOTA_TUNING), or one lucky catch would do.
 * A Core that is full of the item still takes deliveries (the surplus is lost), so a well stocked
 * station can always meet a quota.
 */
export const QUOTAS = [
  defineQuota({
    id: 'scrap_flow',
    item: 'scrap_plate',
    perMinute: 6,
    holdSeconds: 90,
    after: { test: 'build_crate' },
    reward: { items: [{ item: 'gear', qty: 3 }, { item: 'data_core', qty: 1 }] },
    startLine: 'Scrap. Keep it coming.',
  }),
  defineQuota({
    id: 'gear_flow',
    item: 'gear',
    perMinute: 3,
    holdSeconds: 90,
    // A new Fabricator eats every scrap plate for a few minutes: what it presses counts here.
    after: { test: 'build_fabricator' },
    reward: { items: [{ item: 'scrap_plate', qty: 15 }, { item: 'data_core', qty: 2 }] },
    startLine: 'Gears. Make them.',
  }),
  defineQuota({
    id: 'wire_flow',
    item: 'wire',
    perMinute: 2,
    holdSeconds: 90,
    reward: { items: [{ item: 'circuit', qty: 2 }, { item: 'data_core', qty: 3 }] },
  }),
  defineQuota({
    id: 'scrap_haul',
    item: 'scrap_plate',
    perMinute: 12,
    holdSeconds: 90,
    reward: { items: [{ item: 'gear', qty: 6 }, { item: 'data_core', qty: 3 }] },
  }),
  defineQuota({
    id: 'gear_line',
    item: 'gear',
    perMinute: 6,
    holdSeconds: 120,
    reward: { items: [{ item: 'circuit', qty: 4 }, { item: 'data_core', qty: 4 }] },
  }),
  defineQuota({
    id: 'iron_melt',
    item: 'iron',
    perMinute: 6,
    holdSeconds: 120,
    after: { research: 'smelting' },
    reward: { items: [{ item: 'data_core', qty: 4 }, { item: 'circuit', qty: 4 }] },
    startLine: 'Melt it. Iron.',
  }),
  defineQuota({
    id: 'steel_line',
    item: 'steel_plate',
    perMinute: 4,
    holdSeconds: 120,
    after: { research: 'fabrication' },
    reward: { items: [{ item: 'data_core', qty: 5 }, { item: 'gold', qty: 2 }] },
    startLine: 'Steel now.',
  }),
  defineQuota({
    id: 'coil_line',
    item: 'copper_coil',
    perMinute: 5,
    holdSeconds: 150,
    after: { research: 'fabrication' },
    reward: { items: [{ item: 'data_core', qty: 5 }, { item: 'silicon', qty: 6 }] },
  }),
  defineQuota({
    id: 'circuit_line',
    item: 'circuit',
    perMinute: 4,
    holdSeconds: 180,
    after: { research: 'precision_fabrication' },
    reward: { items: [{ item: 'data_core', qty: 6 }, { item: 'gold', qty: 3 }] },
  }),
  defineQuota({
    id: 'processor_line',
    item: 'processor',
    perMinute: 2,
    holdSeconds: 180,
    after: { research: 'precision_fabrication' },
    reward: { items: [{ item: 'data_core', qty: 8 }, { item: 'alloy_frame', qty: 2 }] },
    startLine: 'Now build minds.',
  }),
];
