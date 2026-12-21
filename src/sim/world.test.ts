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
    sim.enqueue(makeCommand('research.queue', { node: 'power_basics' }, 'p1', 0));
    sim.step();
    sim.step();
    expect(sim.tick).toBe(t);
    expect(ran).toBe(1);
    expect(sim.research.active).toBe('power_basics');
    sim.enqueue(makeCommand('game.resume', {}, 'p1', 0));
    sim.step();
    expect(sim.paused).toBe(false);
    expect(ran).toBe(2);
  });

  it('enforces research visibility and unlocks', () => {
    const sim = makeSim();
    sim.enqueue(makeCommand('research.queue', { node: 'smelting' }, 'p1', 0));
    sim.enqueue(makeCommand('build.place', { building: 'smelter', x: 0, y: 0, rotation: 0 }, 'p1', 0));
    sim.enqueue(makeCommand('build.place', { building: 'storage_crate', x: 0, y: 0, rotation: 0 }, 'p1', 0));
    sim.step();
    expect(sim.commandResults.map((r) => r.ok)).toEqual([false, false, true]);
    expect(sim.events.read('build.requested')).toHaveLength(1);
    expect(sim.events.read('command.rejected')).toHaveLength(2);

    sim.completeResearch('power_basics');
    expect(sim.isBuildingUnlocked('solar_panel')).toBe(true);
    sim.enqueue(makeCommand('research.queue', { node: 'smelting' }, 'p1', sim.tick));
    sim.enqueue(makeCommand('research.queue', { node: 'circuit_fabrication' }, 'p1', sim.tick));
    sim.step();
    expect(sim.research.active).toBe('smelting');
    expect(sim.commandResults[1]!.ok).toBe(false); // not yet visible
    sim.completeResearch('smelting');
    expect(sim.research.active).toBeNull();
    sim.enqueue(makeCommand('research.queue', { node: 'circuit_fabrication' }, 'p1', sim.tick));
    sim.step();
    expect(sim.research.active).toBe('circuit_fabrication');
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
