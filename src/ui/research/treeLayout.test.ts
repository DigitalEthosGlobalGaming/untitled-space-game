import { describe, expect, it } from 'vitest';
import { loadBaseContent } from '../../content';
import { defineResearch } from '../../content/define';
import { layoutResearch, RING_PX } from './treeLayout';

describe('research tree layout', () => {
  it('root in the centre, deterministic, and adding a node moves nothing else', () => {
    const { registry } = loadBaseContent();
    const defs = registry.research.all();
    const a = layoutResearch(defs);
    expect(a.get('core_uplink')).toEqual({ x: 0, y: 0, ring: 0, angle: 0 });
    expect(Math.hypot(a.get('salvage_collectors')!.x, a.get('salvage_collectors')!.y)).toBeCloseTo(RING_PX, 0);
    const extra = defineResearch({ id: 'zz', name: 'ZZ', branch: 'Salvage', prerequisites: ['dual_emitters'], cost: [] });
    const b = layoutResearch([...defs, extra]);
    for (const d of defs) expect(b.get(d.id)).toEqual(a.get(d.id));
    expect(b.get('zz')!.ring).toBe(4);
    // No two nodes overlap.
    const pts = [...a.values()];
    for (let i = 0; i < pts.length; i++)
      for (let j = i + 1; j < pts.length; j++) expect(Math.hypot(pts[i]!.x - pts[j]!.x, pts[i]!.y - pts[j]!.y)).toBeGreaterThan(130);
  });
});
