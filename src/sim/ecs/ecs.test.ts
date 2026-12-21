import { describe, expect, it } from 'vitest';
import { loadBaseContent } from '../../content';
import { defineComponent, field } from './component';
import { SystemScheduler, type SimContext, type System } from './system';
import {
  addComponent,
  createEcsWorld,
  despawn,
  hasComponent,
  queryEntities,
  removeComponent,
  spawn,
  store,
} from './world';

const Pos = defineComponent('Pos', { x: 'f32', y: 'f32' });
const Vel = defineComponent('Vel', { x: 'f32', y: 'f32' });
const Frozen = defineComponent('Frozen', {});
const Inv = defineComponent('Inv', { items: field.object<string[]>(), kind: field.def('item') });

describe('ecs world', () => {
  it('adds, queries (with Not) and removes components', () => {
    const w = createEcsWorld({ components: [Pos, Vel, Frozen] });
    const a = spawn(w);
    const b = spawn(w);
    addComponent(w, a, Pos, { x: 1, y: 2 });
    addComponent(w, a, Vel, { x: 1 });
    addComponent(w, b, Pos);
    addComponent(w, b, Vel);
    addComponent(w, b, Frozen);
    expect([...queryEntities(w, [Pos, Vel])].sort()).toEqual([a, b].sort());
    expect([...queryEntities(w, [Pos, Vel], [Frozen])]).toEqual([a]);
    const p = store(w, Pos);
    const v = store(w, Vel);
    for (const e of queryEntities(w, [Pos, Vel], [Frozen])) p.x[e]! += v.x[e]!;
    expect(p.x[a]).toBe(2);
    removeComponent(w, b, Frozen);
    expect(hasComponent(w, b, Frozen)).toBe(false);
    despawn(w, a);
    expect([...queryEntities(w, [Pos])]).toEqual([b]);
  });

  it('resets fields when an id is recycled and grows capacity', () => {
    const { registry } = loadBaseContent();
    const w = createEcsWorld({ components: [Pos, Inv], capacity: 2, registry });
    const a = spawn(w);
    addComponent(w, a, Pos, { x: 5 });
    addComponent(w, a, Inv, { items: ['x'], kind: 'gear' });
    expect(store(w, Inv).kind[a]).toBe(registry.items.indexOf('gear'));
    despawn(w, a);
    const b = spawn(w);
    expect(b).toBe(a);
    addComponent(w, b, Pos);
    addComponent(w, b, Inv);
    expect(store(w, Pos).x[b]).toBe(0);
    expect(store(w, Inv).items[b]).toBeUndefined();
    expect(store(w, Inv).kind[b]).toBe(-1);
    for (let i = 0; i < 10; i++) addComponent(w, spawn(w), Pos, { x: i });
    expect(w.capacity).toBeGreaterThanOrEqual(11);
    expect(store(w, Pos).x.length).toBe(w.capacity);
  });
});

describe('SystemScheduler', () => {
  it('runs systems by order then id', () => {
    const log: string[] = [];
    const mk = (id: string, order: number): System => ({ id, order, update: () => log.push(id) });
    const s = new SystemScheduler();
    s.add(mk('c', 10));
    s.add(mk('b', 0));
    s.add(mk('a', 10));
    expect(() => s.add(mk('a', 1))).toThrow('already added');
    s.run({} as SimContext);
    expect(log).toEqual(['b', 'a', 'c']);
    s.remove('b');
    s.run({} as SimContext);
    expect(log.slice(3)).toEqual(['a', 'c']);
  });
});
