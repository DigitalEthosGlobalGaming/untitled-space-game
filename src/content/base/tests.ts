import { defineTest } from '../define';

/**
 * The parent's test chain (T95), in order. One test is active at a time; passing it applies its
 * reward, opens research nodes gated by `{ kind: 'testPassed', test }` (see research.ts), may
 * send a storyteller event, and starts the next test after a short pause. After the last one the
 * game is an open sandbox; the storyteller keeps going.
 *
 * Goal text is a few words. Lines are short: the parent rarely speaks.
 *
 * Tier = tests passed. Storyteller events with `minTier` wait for the chain (events.ts).
 */
export const TESTS = [
  defineTest({
    id: 'catch_debris',
    goal: 'Catch debris',
    condition: { kind: 'catch', count: 3 },
    // Enough for Construction, and a head start on crates.
    reward: { items: [{ item: 'scrap_plate', qty: 2 }, { item: 'wire', qty: 2 }] },
    startLine: 'Catch something.',
    passLine: 'You can hold things. Good.',
  }),
  defineTest({
    id: 'research_construction',
    goal: 'Research Construction',
    condition: { kind: 'research', node: 'core_uplink' },
    // The gear is for the first crate: gears are a rare drop until a Fabricator presses them.
    reward: { items: [{ item: 'scrap_plate', qty: 4 }, { item: 'wire', qty: 1 }, { item: 'gear', qty: 1 }] },
    passLine: 'Now you can build.',
  }),
  defineTest({
    id: 'build_crate',
    goal: 'Build a crate',
    condition: { kind: 'build', building: 'storage_crate', count: 1 },
    // Toward Salvage Collectors, and the collector's rare parts.
    reward: { items: [{ item: 'data_core', qty: 1 }, { item: 'wire', qty: 2 }, { item: 'gear', qty: 2 }, { item: 'circuit', qty: 1 }] },
    passLine: 'A place for things. Sensible.',
  }),
  defineTest({
    id: 'build_collector',
    goal: 'Build a collector',
    condition: { kind: 'build', building: 'collector', count: 1 },
    // Toward Power Distribution.
    reward: { items: [{ item: 'data_core', qty: 1 }, { item: 'wire', qty: 4 }] },
    passLine: 'A second hand. Use it.',
  }),
  defineTest({
    id: 'stockpile_plates',
    goal: 'Hold 15 scrap plates',
    condition: { kind: 'hold', item: 'scrap_plate', count: 15 },
    // Toward the Fabricator, which costs four gears itself.
    reward: { items: [{ item: 'gear', qty: 4 }, { item: 'wire', qty: 2 }] },
    passLine: 'Hoarding. Promising.',
  }),
  defineTest({
    id: 'build_fabricator',
    goal: 'Build a fabricator',
    condition: { kind: 'build', building: 'fabricator', count: 1 },
    // Drones and Servo Tuning come next: the gears it presses pay for them.
    reward: { items: [{ item: 'circuit', qty: 2 }, { item: 'data_core', qty: 1 }] },
    passLine: 'Scrap into shape. Good.',
  }),
  defineTest({
    id: 'research_power',
    goal: 'Research Power Distribution',
    condition: { kind: 'research', node: 'power_distribution' },
    // Toward Solar Arrays, and platforms to stand a panel on.
    reward: { items: [{ item: 'data_core', qty: 2 }, { item: 'wire', qty: 4 }, { item: 'scrap_plate', qty: 10 }] },
    passLine: 'Current. Now find a source.',
  }),
  defineTest({
    id: 'build_solar',
    goal: 'Build a solar panel',
    condition: { kind: 'build', building: 'solar_panel', count: 1 },
    reward: { items: [{ item: 'circuit', qty: 2 }, { item: 'data_core', qty: 2 }] },
    passLine: 'Light into work. Efficient.',
  }),
  defineTest({
    id: 'three_drones',
    goal: 'Have 3 drones',
    condition: { kind: 'drones', count: 3 },
    reward: { items: [{ item: 'gear', qty: 4 }] },
    passLine: 'More hands. More mistakes.',
  }),
  defineTest({
    id: 'survive_storm',
    goal: 'Weather a debris storm',
    condition: { kind: 'survive', event: 'debris_storm' },
    // The parent sends the first storm; random ones follow only after this test (minTier).
    event: { id: 'debris_storm', delayTicks: 20 * 30 },
    reward: { items: [{ item: 'scrap_plate', qty: 10 }, { item: 'data_core', qty: 1 }], research: ['field_repair'] },
    startLine: 'Something dense approaches.',
    passLine: 'Still here. Patch the holes.',
  }),
  defineTest({
    id: 'catch_derelict',
    goal: 'Catch the derelict',
    condition: { kind: 'catch', count: 1, debris: 'derelict_hulk' },
    // The parent sends one; if it drifts away, another follows later.
    event: { id: 'derelict_signal', delayTicks: 20 * 20, retryTicks: 20 * 90 },
    reward: { items: [{ item: 'data_core', qty: 3 }] },
    startLine: 'Heavy. Use every beam.',
    passLine: 'Well held. The rest is yours.',
  }),
];
