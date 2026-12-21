import { describe, expect, it } from 'vitest';
import { EventBus, type SimEventMap } from '../../core/events';
import { Rng } from '../../core/rng';
import { loadBaseContent } from '../../content';
import { PARENT_LINES } from '../../content/base/parentLines';
import type { ItemQty } from '../../content/types';
import { isResearchAvailable } from '../../content/research';
import { ResearchState } from '../world';
import { ParentSystem, type ParentHost, type ParentTuning } from './parent';

const TUNING: ParentTuning = {
  enabled: true,
  firstTestTick: 5,
  nextTestDelayTicks: 10,
  idleTicks: 1e9,
  voice: { minGapTicks: 0, keyCooldownTicks: 0, pendingTtlTicks: 100 },
};

/** A fake station the test drives by hand. */
function setup() {
  const { registry } = loadBaseContent();
  const research = new ResearchState();
  const world = {
    buildings: {} as Record<string, number>,
    held: {} as Record<string, number>,
    drones: 1,
    given: [] as ItemQty[],
    events: [] as { id: string; delayTicks: number }[],
    pending: new Set<string>(),
  };
  const host: ParentHost = {
    countBuildings: (d) => world.buildings[d] ?? 0,
    heldItems: (i) => world.held[i] ?? 0,
    droneCount: () => world.drones,
    isResearched: (n) => research.isUnlocked(n),
    giveItems: (items) => world.given.push(...items),
    completeResearch: (n) => void research.unlocked.add(n),
    markTestPassed: (t) => void research.passedTests.add(t),
    requestEvent: (id, delayTicks) => void world.events.push({ id, delayTicks }),
    eventPending: (id) => world.pending.has(id),
  };
  const bus = new EventBus<SimEventMap>();
  const log: { type: string; payload: unknown }[] = [];
  bus.onAny((e) => log.push({ type: e.type, payload: e.payload }));
  const parent = new ParentSystem({ registry, host, events: bus, rng: new Rng('parent'), lines: PARENT_LINES, tuning: TUNING });
  let tick = 0;
  const step = (n = 1) => {
    for (let i = 0; i < n; i++) {
      bus.tick = tick;
      parent.update(tick++);
      bus.flush();
    }
  };
  return { registry, research, world, parent, log, step, now: () => tick };
}

describe('ParentSystem (T95)', () => {
  it('runs the whole chain: conditions complete, rewards apply, gated research opens', () => {
    const s = setup();
    const { parent, world, research, registry, step, log } = s;
    step(4);
    expect(parent.active()).toBeNull();
    step(2);
    expect(parent.active()).toMatchObject({ id: 'catch_debris', goal: 'Catch debris', progress: 0, target: 3, index: 0 });
    expect(log.some((e) => e.type === 'parent.testStarted')).toBe(true);

    // catch_debris: catches after the start count.
    parent.onCatch('rubble');
    parent.onCatch('hull_chunk');
    step();
    expect(parent.active()?.progress).toBe(2);
    expect(log.some((e) => e.type === 'parent.testProgress')).toBe(true);
    parent.onCatch('rubble');
    step();
    expect(parent.history().map((h) => h.id)).toEqual(['catch_debris']);
    expect(world.given).toEqual([
      { item: 'scrap_plate', qty: 2 },
      { item: 'wire', qty: 2 },
    ]);
    expect(parent.active()).toBeNull();
    step(10);
    expect(parent.active()?.id).toBe('research_construction');

    // research_construction / build_crate / build_collector / stockpile / build_fabricator / research_power / build_solar.
    research.unlocked.add('core_uplink');
    step(11);
    world.buildings.storage_crate = 1;
    step(11);
    world.buildings.collector = 1;
    step(11);
    world.held.scrap_plate = 14;
    step();
    expect(parent.active()).toMatchObject({ id: 'stockpile_plates', progress: 14, target: 15 });
    world.held.scrap_plate = 25;
    step(11);
    world.buildings.fabricator = 1;
    step(11);
    research.unlocked.add('power_distribution');
    step(11);
    world.buildings.solar_panel = 1;
    step(11);

    // three_drones opens Sprint Actuators (gated by testPassed).
    research.unlocked.add('servo_tuning');
    const sprint = registry.research.get('sprint_actuators');
    expect(isResearchAvailable(sprint, research)).toBe(false);
    expect(parent.active()?.id).toBe('three_drones');
    world.drones = 3;
    step();
    expect(isResearchAvailable(sprint, research)).toBe(true);
    const passed = log.filter((e) => e.type === 'parent.testPassed').map((e) => e.payload as { test: string; revealed: string[] });
    expect(passed.find((p) => p.test === 'three_drones')?.revealed).toEqual(['sprint_actuators']);
    step(10);

    // survive_storm: the parent sends the storm; ending it passes; reward research is free.
    expect(parent.active()?.id).toBe('survive_storm');
    expect(world.events).toEqual([{ id: 'debris_storm', delayTicks: 20 * 30 }]);
    parent.onEventEnded('debris_storm', 'done');
    step();
    expect(research.isUnlocked('field_repair')).toBe(true);
    step(10);

    // catch_derelict: a missed derelict is re-sent after retryTicks; only the hulk counts.
    expect(parent.active()?.id).toBe('catch_derelict');
    expect(world.events.at(-1)).toEqual({ id: 'derelict_signal', delayTicks: 20 * 20 });
    parent.onCatch('derelict_wreck');
    parent.onEventEnded('derelict_signal', 'left');
    step(20 * 90 + 1);
    expect(world.events.at(-1)).toEqual({ id: 'derelict_signal', delayTicks: 0 });
    expect(parent.active()?.progress).toBe(0);
    parent.onCatch('derelict_hulk');
    step();
    expect(parent.chainComplete).toBe(true);
    expect(parent.tier).toBe(registry.tests.size);
    expect(parent.active()).toBeNull();
    expect(log.some((e) => e.type === 'parent.chainComplete')).toBe(true);
    expect(research.passedTests.size).toBe(registry.tests.size);
  });

  it('a condition already met passes as soon as its test starts', () => {
    const s = setup();
    s.step(6);
    for (let i = 0; i < 3; i++) s.parent.onCatch('rubble');
    s.research.unlocked.add('core_uplink');
    s.step(12);
    expect(s.parent.history().map((h) => h.id)).toEqual(['catch_debris', 'research_construction']);
  });

  it('says test lines and round-trips its state', () => {
    const s = setup();
    s.step(6);
    const said = s.log.filter((e) => e.type === 'parent.says').map((e) => e.payload as { key: string; text: string });
    expect(said.map((x) => x.key)).toContain('welcome');
    // The test's own start line (voice gap 0 here).
    expect(said.some((x) => x.text === 'Catch something.')).toBe(true);
    s.parent.onCatch('rubble');
    const state = structuredClone(s.parent.getState());
    const t = setup();
    t.parent.setState(state);
    expect(t.parent.getState()).toEqual(state);
    expect(t.parent.active()).toEqual(s.parent.active());
  });
});
