import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { InstancedSet } from './instancedSet';

const parts = () => [
  { geometry: new THREE.BoxGeometry(), material: new THREE.MeshBasicMaterial() },
  { geometry: new THREE.SphereGeometry(), material: new THREE.MeshBasicMaterial() },
];
const at = (x: number) => new THREE.Matrix4().makeTranslation(x, 0, 0);
const xOf = (set: InstancedSet, owner: number) => {
  const m = new THREE.Matrix4();
  return set.getMatrix(owner, m) ? m.elements[12] : NaN;
};

describe('InstancedSet', () => {
  it('draws exactly its owners, one mesh per part, hidden when empty', () => {
    const parent = new THREE.Group();
    const set = new InstancedSet(parent, parts(), { castShadow: true });
    expect(parent.children.length).toBe(2);
    expect(set.meshes.every((m) => !m.visible)).toBe(true);
    set.add(5, at(5));
    set.add(6, at(6));
    expect(set.meshes.every((m) => m.visible && m.count === 2 && m.castShadow)).toBe(true);
    set.remove(5);
    set.remove(6);
    expect(set.meshes.every((m) => !m.visible && m.count === 0)).toBe(true);
  });

  it('keeps each owner’s matrix and colour through removals and growth', () => {
    const parent = new THREE.Group();
    const set = new InstancedSet(parent, parts(), {}, 2);
    for (let o = 0; o < 20; o++) set.add(o, at(o), new THREE.Color(o / 20, 0, 0));
    expect(parent.children.length).toBe(2); // grown meshes replace the old ones
    for (const o of [3, 0, 19, 7]) set.remove(o);
    expect(set.count).toBe(16);
    const gone = [3, 0, 19, 7];
    expect(gone.map((o) => set.has(o))).toEqual([false, false, false, false]);
    const kept = Array.from({ length: 20 }, (_, o) => o).filter((o) => !gone.includes(o));
    expect(kept.map((o) => xOf(set, o))).toEqual(kept);
    set.setMatrix(12, at(42));
    expect(xOf(set, 12)).toBe(42);
    const mesh = set.meshes[1]!;
    const c = new THREE.Color();
    for (let i = 0; i < set.count; i++) {
      mesh.getColorAt(i, c);
      const m = new THREE.Matrix4();
      mesh.getMatrixAt(i, m);
      const owner = m.elements[12] === 42 ? 12 : m.elements[12];
      expect(c.r).toBeCloseTo(owner / 20);
    }
  });
});
