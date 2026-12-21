import { describe, expect, it } from 'vitest';
import { loadBaseContent } from '../content';
import { makeCommand } from '../net/commands';
import { Building, Slots } from './ecs/components';
import { store } from './ecs/world';
import { Sim } from './world';

function makeSim() {
  const { registry, behaviours } = loadBaseContent();
  return new Sim({ seed: 1, registry, behaviours });
}

describe('Sim', () => {
  it('pauses: commands still apply, systems and tick do not advance', () => {
    const sim = makeSim();
    let ran = 0;
    sim.systems.add({ id: 'count', order: 0, update: () => ran++ });
    sim.step();
    sim.enqueue(makeCommand('game.pause', {}, 'p1', sim.tick));
    sim.step();
    expect(sim.paused).toBe(true);
    const t = sim.tick;
    sim.enqueue(makeCommand('research.queue', { node: 'core_uplink' }, 'p1', 0));
    sim.step();
    sim.step();
    expect(sim.tick).toBe(t);
    expect(ran).toBe(1);
    expect(sim.research.active).toBe('core_uplink');
    sim.enqueue(makeCommand('game.resume', {}, 'p1', 0));
    sim.step();
    expect(sim.paused).toBe(false);
    expect(ran).toBe(2);
  });

  it('enforces research visibility and unlocks', () => {
    const sim = makeSim();
    // A new game has nothing constructible; the root node unlocks the structure palette.
    expect(sim.isBuildingUnlocked('platform')).toBe(false);
    sim.completeResearch('core_uplink');
    sim.enqueue(makeCommand('research.queue', { node: 'drone_chargers' }, 'p1', 0));
    sim.enqueue(makeCommand('build.place', { building: 'charger', x: 0, y: 0, rotation: 0 }, 'p1', 0));
    sim.enqueue(makeCommand('build.place', { building: 'platform', x: 0, y: 0, rotation: 0 }, 'p1', 0));
    sim.step();
    expect(sim.commandResults.map((r) => r.ok)).toEqual([false, false, true]);
    expect(sim.events.read('build.requested')).toHaveLength(1);
    expect(sim.events.read('command.rejected')).toHaveLength(2);

    sim.completeResearch('core_uplink');
    sim.completeResearch('power_distribution');
    expect(sim.isBuildingUnlocked('power_node')).toBe(true);
    expect(sim.isBuildingUnlocked('charger')).toBe(false);
    sim.enqueue(makeCommand('research.queue', { node: 'drone_chargers' }, 'p1', sim.tick));
    sim.enqueue(makeCommand('research.queue', { node: 'battery_banks' }, 'p1', sim.tick));
    sim.step();
    expect(sim.research.active).toBe('drone_chargers');
    expect(sim.commandResults[1]!.ok).toBe(false); // not yet visible
    sim.completeResearch('drone_chargers');
    expect(sim.isBuildingUnlocked('charger')).toBe(true);
    expect(sim.research.active).toBeNull();
    sim.completeResearch('solar_arrays');
    sim.enqueue(makeCommand('research.queue', { node: 'battery_banks' }, 'p1', sim.tick));
    sim.step();
    expect(sim.research.active).toBe('battery_banks');
  });

  it('spawns buildings from defs with slots and handles priority', () => {
    const sim = makeSim();
    const e = sim.spawn('building', 'fabricator', 4, 4);
    expect(sim.defOf(e)?.id).toBe('fabricator');
    expect(store(sim.world, Slots).input[e]).toHaveLength(3);
    sim.enqueue(makeCommand('building.setPriority', { entity: e, priority: 9 }, 'p', 0));
    sim.step();
    expect(store(sim.world, Building).priority[e]).toBe(9);
  });
});
