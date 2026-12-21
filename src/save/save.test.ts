import { describe, expect, it } from 'vitest';
import { loadBaseContent } from '../content';
import { makeCommand } from '../net/commands';
import { defineComponent, field } from '../sim/ecs/component';
import { Debris, Position } from '../sim/ecs/components';
import { SystemOrder } from '../sim/ecs/system';
import { addComponent, queryEntities, store } from '../sim/ecs/world';
import { Sim } from '../sim/world';
import { loadSnapshot, parseSnapshot, serializeSnapshot, snapshotSim } from './serializer';

const Drift = defineComponent('Drift', { vx: 'f32', vy: 'f32', tag: field.object<{ n: number }>() });

/** Test sim with a noisy system that uses RNG, spawns and despawns. */
function makeSim(seed = 'save-test'): Sim {
  const { registry, behaviours } = loadBaseContent();
  behaviours.define(
    'event_debris_shower',
    () => ({
      id: 'event_debris_shower',
      components: [Drift],
      systems: [
        {
          id: 'test.chaos',
          order: SystemOrder.salvage,
          update(ctx) {
            const w = ctx.world;
            if (ctx.rng.chance(0.3)) {
              const id = ctx.rng.pick(ctx.registry.debris.ids());
              const e = ctx.entities.spawn('debris', id, ctx.rng.range(-10, 10), ctx.rng.range(-10, 10));
              addComponent(w, e, Drift, {
                vx: ctx.rng.range(-1, 1),
                vy: ctx.rng.range(-1, 1),
                tag: { n: ctx.tick },
              });
            }
            const pos = store(w, Position);
            const dr = store(w, Drift);
            const deb = store(w, Debris);
            for (const e of queryEntities(w, [Position, Debris])) {
              pos.x[e]! += (dr.vx[e] ?? 0) * ctx.dt;
              pos.y[e]! += (dr.vy[e] ?? 0) * ctx.dt;
              deb.hp[e]! -= ctx.dt * ctx.rng.range(0, 1);
              if (deb.hp[e]! <= 0) ctx.entities.despawn(e);
            }
          },
        },
      ],
    }),
    { replace: true },
  );
  return new Sim({ seed, registry, behaviours, think: { budgetMs: Infinity, now: () => 0 } });
}

describe('save round-trip', () => {
  it('restores identical state and continues deterministically', () => {
    const a = makeSim();
    a.spawn('building', 'core', 0, 0);
    a.enqueue(makeCommand('research.queue', { node: 'power_basics' }, 'host', 0));
    for (let i = 0; i < 60; i++) a.step();
    a.enqueue(makeCommand('beam.aim', { target: { x: 3, y: 4 } }, 'host', a.tick + 5));
    a.completeResearch('tractor_tuning');

    const json = serializeSnapshot(snapshotSim(a));
    const b = makeSim('different-seed-overwritten-by-load');
    const warnings = loadSnapshot(b, parseSnapshot(json));
    expect(warnings).toEqual([]);
    expect(b.tick).toBe(a.tick);
    expect(snapshotSim(b)).toEqual(snapshotSim(a));
    expect(b.modifiers.getStat('core', 'beamSpeed')).toBeCloseTo(8.75);

    for (let i = 0; i < 80; i++) {
      a.step();
      b.step();
    }
    expect(a.beams.host).toEqual({ target: { x: 3, y: 4 } });
    expect(snapshotSim(b)).toEqual(snapshotSim(a));
    expect(queryEntities(a.world, [Debris]).length).toBeGreaterThan(0);
  });

  it('is JSON-safe (no typed arrays / undefined leak)', () => {
    const s = makeSim();
    for (let i = 0; i < 30; i++) s.step();
    const snap = snapshotSim(s);
    expect(JSON.parse(JSON.stringify(snap))).toEqual(snap);
  });
});
