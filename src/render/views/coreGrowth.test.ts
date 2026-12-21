import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { CORE_STAGES } from '../coreLooks';
import { bakeStage, CoreGrowth } from './coreGrowth';

/** Meshes that would be drawn. */
function drawn(...roots: THREE.Object3D[]): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  for (const r of roots) r.traverseVisible((o) => void ((o as THREE.Mesh).isMesh && out.push(o as THREE.Mesh)));
  return out;
}
const vertices = (list: THREE.Mesh[]) => list.reduce((n, m) => n + (m.geometry.getAttribute('position')?.count ?? 0), 0);

describe('CoreGrowth (T125)', () => {
  it('bakes every stage into at most two coloured geometries', () => {
    for (const s of CORE_STAGES) {
      const g = bakeStage(s, new Map());
      const main = (g.metal ?? g.glow)!;
      expect(main.getAttribute('position').count).toBeGreaterThan(0);
      expect(main.getAttribute('color').count).toBe(main.getAttribute('position').count);
    }
  });

  it('shows a loaded level at once, grows the next one in, and merges it', async () => {
    // No server here: the kit models fall back to placeholders.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const c = new CoreGrowth();
    await c.load();
    warn.mockRestore();
    const run = (level: number, seconds = 0.05) => {
      let started = false;
      for (let t = 0; t < seconds; t += 0.05) started = c.update(0.05, level, 2.05, 1) || started;
      return started;
    };
    expect(run(1)).toBe(false);
    expect(drawn(c.group, c.halo)).toHaveLength(0);
    expect(run(2)).toBe(true);
    expect(drawn(c.group, c.halo)).toHaveLength(2);
    run(2, 2);
    expect(drawn(c.group, c.halo)).toHaveLength(2);
    // A second level while the first still grows: nothing is lost.
    run(3, 0.3);
    run(4, 2);
    const at4 = vertices(drawn(c.group));

    const loaded = new CoreGrowth();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await loaded.load();
    vi.restoreAllMocks();
    expect(loaded.update(0.05, 4, 2.05, 1)).toBe(false);
    expect(vertices(drawn(loaded.group))).toBe(at4);
    // Late levels stay at four draw calls and add no parts.
    loaded.update(0.05, 6, 2.05, 1);
    const at6 = vertices(drawn(loaded.group));
    expect(loaded.update(0.05, 7, 2.05, 1)).toBe(true);
    expect(vertices(drawn(loaded.group))).toBe(at6);
    expect(drawn(loaded.group, loaded.halo)).toHaveLength(4);
  });
});
