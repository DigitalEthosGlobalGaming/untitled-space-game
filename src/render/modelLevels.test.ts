import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { bakeParts } from './assets';
import { InstancedPiece, unitParts } from './instancedPiece';
import { DETAIL, type Level, levelsOf, linkLevels, ModelDetail, pickLevel } from './modelLevels';

const [near, far] = DETAIL.below;

/** A model with three levels; the coarser ones are smaller. */
function model(): THREE.Group {
  const levels = [1, 0.9, 0.8].map((s) => new THREE.BoxGeometry(2 * s, 2 * s, 2 * s));
  linkLevels(levels);
  return new THREE.Group().add(new THREE.Mesh(levels[0], new THREE.MeshStandardMaterial()));
}
const width = (g: THREE.BufferGeometry): number => {
  g.computeBoundingBox();
  return g.boundingBox!.max.x - g.boundingBox!.min.x;
};

describe('pickLevel', () => {
  it('goes coarser as tiles get smaller', () => {
    expect([near * 2, (near + far) / 2, far / 2].map((p) => pickLevel(p, 0))).toEqual([0, 1, 2]);
    expect([near * 2, (near + far) / 2, far / 2].map((p) => pickLevel(p, 2))).toEqual([0, 1, 2]);
  });

  it.each([near, far])('stays put while the zoom trembles around %f', (edge) => {
    for (const start of [0, 1, 2] as Level[]) {
      let level = pickLevel(edge, start);
      const settled = level;
      for (const k of [0.97, 1.03, 0.98, 1.02]) expect((level = pickLevel(edge * k, level))).toBe(settled);
    }
  });
});

describe('ModelDetail', () => {
  it('swaps every level into meshes that stay the same, and finds new ones', () => {
    const scene = new THREE.Scene();
    const piece = new InstancedPiece(scene, bakeParts(model()));
    const plain = new THREE.Mesh(new THREE.BoxGeometry());
    const own = plain.geometry;
    scene.add(plain);
    const [mesh] = piece.meshes;
    const detail = new ModelDetail(scene);
    detail.update(0.016, far / 2);
    expect(piece.meshes[0]).toBe(mesh);
    expect(width(mesh!.geometry)).toBeCloseTo(1.6);
    expect(plain.geometry).toBe(own);

    // More instances than fit: the larger mesh keeps the level.
    for (let i = 0; i < 40; i++) piece.push(new THREE.Matrix4());
    expect(piece.meshes[0]).not.toBe(mesh);
    expect(width(piece.meshes[0]!.geometry)).toBeCloseTo(1.6);

    const late = model();
    scene.add(late);
    detail.update(DETAIL.refresh, far / 2);
    expect(width((late.children[0] as THREE.Mesh).geometry)).toBeCloseTo(1.6);
    detail.fixed = 0;
    detail.update(0.016, far / 2);
    expect(width((late.children[0] as THREE.Mesh).geometry)).toBeCloseTo(2);
  });

  it('fits all levels by the bounds of the finest', () => {
    const [part] = unitParts(model());
    expect(levelsOf(part!.geometry).map((g) => +width(g).toFixed(3))).toEqual([1, 0.9, 0.8]);
  });
});
