import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { describe, expect, it } from 'vitest';
import { loadBaseContent } from '../../src/content';
import { bakeParts, normalizedClone } from '../../src/render/assets';
import { levelsOf, prepareModel } from '../../src/render/modelLevels';
import {
  AIRLOCK_JAMB_MODEL,
  AIRLOCK_LEAF_MODEL,
  DOOR_JAMB_MODEL,
  DOOR_JAMB_OFFSET,
  DOOR_PANEL_MODEL,
  WALL_ARM_MODEL,
  WALL_CORNER_MODEL,
  WALL_MODEL,
  WALL_RIB_MODEL,
  WALL_THICKNESS,
} from '../../src/render/stationKit';
import { CATALOG, modelPath, optimizeOptions, source } from './catalog';
import { toGlb } from './glb';
import { optimize } from './optimize';

const assets = join(import.meta.dirname, '../../public/assets');
const paths = CATALOG.map(modelPath);

async function load(file: string): Promise<THREE.Object3D> {
  const bytes = new Uint8Array(readFileSync(join(assets, file)));
  return prepareModel(await new GLTFLoader().parseAsync(bytes.buffer, ''));
}

describe('models', () => {
  it('have unique names', () => {
    expect(new Set(CATALOG.map((e) => e.name)).size).toBe(CATALOG.length);
  });

  // The game puts these together at their real size (src/render/stationKit.ts), so they must fit.
  it.each([
    [WALL_MODEL, 1],
    [WALL_RIB_MODEL, 1],
    [WALL_CORNER_MODEL, WALL_THICKNESS],
    [WALL_ARM_MODEL, (1 - WALL_THICKNESS) / 2],
    [DOOR_JAMB_MODEL, 2 * (0.5 - DOOR_JAMB_OFFSET)],
    [AIRLOCK_JAMB_MODEL, 2 * (0.5 - DOOR_JAMB_OFFSET)],
    [DOOR_PANEL_MODEL, 2 * DOOR_JAMB_OFFSET - 2 * (0.5 - DOOR_JAMB_OFFSET)],
    [AIRLOCK_LEAF_MODEL, 2 * DOOR_JAMB_OFFSET - 2 * (0.5 - DOOR_JAMB_OFFSET)],
  ])('%s is %f long', async (file, length) => {
    const size = new THREE.Box3().setFromObject(await load(file)).getSize(new THREE.Vector3());
    expect(Math.abs(size.x - length)).toBeLessThan(0.05);
    expect(size.y).toBeLessThan(1.25);
  });

  it.each(paths)('%s bakes into instanced parts with vertex colours', async (file) => {
    const parts = bakeParts(normalizedClone(await load(file), { size: 2, anchor: 'middle' }));
    // The second part is what glows.
    expect(parts.length).toBeLessThanOrEqual(2);
    const box = new THREE.Box3();
    for (const { geometry, material } of parts) {
      expect((material as THREE.MeshStandardMaterial).vertexColors).toBe(true);
      expect(geometry.index!.count / 3).toBeLessThan(6000);
      geometry.computeBoundingBox();
      box.union(geometry.boundingBox!);
    }
    const size = box.getSize(new THREE.Vector3());
    expect(Math.max(size.x, size.z)).toBeCloseTo(2, 3);
  });

  it.each(paths)('%s has levels of detail that fit each other', async (file) => {
    const levels = bakeParts(await load(file)).map((p) => levelsOf(p.geometry));
    const box = [0, 1, 2].map((i) => {
      const b = new THREE.Box3();
      for (const family of levels) b.union(new THREE.Box3().setFromBufferAttribute((family[i] ?? family[0]!).getAttribute('position') as THREE.BufferAttribute));
      return b;
    });
    for (const family of levels)
      family.forEach((g, i) => {
        expect(g.index!.count).toBeGreaterThan(0);
        expect(g.index!.count).toBeLessThanOrEqual(family[Math.max(0, i - 1)]!.index!.count);
      });
    for (const b of box.slice(1)) {
      expect(b.min.distanceTo(box[0]!.min)).toBeLessThan(0.3);
      expect(b.max.distanceTo(box[0]!.max)).toBeLessThan(0.3);
    }
  });

  // Neighbouring tiles show the same level, so each piece must keep the outline of its ends.
  it.each([WALL_MODEL, WALL_RIB_MODEL, WALL_ARM_MODEL, WALL_CORNER_MODEL])('%s ends in the same outline at every level', async (file) => {
    const [part] = bakeParts(await load(file));
    const ends = levelsOf(part!.geometry).map((g) => {
      const p = g.getAttribute('position');
      const reach = Math.max(...Array.from({ length: p.count }, (_, i) => p.getX(i)));
      const points = Array.from({ length: p.count }, (_, i) => [p.getX(i), p.getY(i), p.getZ(i)]).filter(([x]) => Math.abs(Math.abs(x!) - reach) < 1e-4);
      return [...new Set(points.map((q) => q.map((v) => v.toFixed(4)).join()))].sort();
    });
    for (const e of ends) expect(e).toEqual(ends[0]);
  });

  it('are the same bytes every time', async () => {
    const entry = CATALOG.find((e) => e.name === 'gear')!;
    const build = async (): Promise<Uint8Array> => toGlb(entry.name, await optimize(source(entry), optimizeOptions(entry)));
    const built = await build();
    expect(built).toEqual(await build());
    expect(Buffer.from(built).equals(readFileSync(join(assets, modelPath(entry))))).toBe(true);
  });

  it('know how large the game draws them', () => {
    const wrong: string[] = [];
    const byPath = new Map(CATALOG.map((e) => [modelPath(e), e]));
    for (const def of loadBaseContent().registry.debris.all())
      for (const path of def.models ?? []) {
        const entry = byPath.get(path)!;
        const { min, max } = source(entry).bounds();
        const scale = (2 * def.radius) / Math.max(max[0] - min[0], max[2] - min[2]);
        const options = optimizeOptions(entry);
        // Debris may turn any side up, and must not lose more detail than its size allows.
        if (options.grounded || scale > 1.7 * (options.scale ?? 1)) wrong.push(entry.name);
      }
    expect(wrong).toEqual([]);
  });
});
