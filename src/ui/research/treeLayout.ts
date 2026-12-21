/**
 * Research tree layout (UI only, pure): the root sits in the centre and branches radiate outward.
 * A node's position depends only on its own def and its ancestors (branch angle, depth in the
 * prerequisite graph or `layout.ring`, sideways `layout.lane`), so adding a node never moves the
 * others.
 */
import type { ResearchDef } from '../../content/types';

/** Pixels between rings (depth levels). */
export const RING_PX = 170;
/** Sideways pixels per lane unit. */
export const LANE_PX = 120;

/** Branch directions in degrees (0 = right, -90 = up). Unknown branches get a stable hashed angle. */
export const BRANCH_ANGLES: Record<string, number> = {
  Salvage: -90,
  Robotics: -30,
  Storage: 30,
  Construction: 90,
  Power: 150,
  Efficiency: 210,
  Atmosphere: 270,
};

export interface NodeLayout {
  x: number;
  y: number;
  ring: number;
  /** Radians. */
  angle: number;
}

export function branchAngle(branch: string): number {
  const a = BRANCH_ANGLES[branch];
  if (a !== undefined) return (a * Math.PI) / 180;
  let h = 0;
  for (let i = 0; i < branch.length; i++) h = (h * 31 + branch.charCodeAt(i)) >>> 0;
  return ((h % 360) * Math.PI) / 180;
}

export function layoutResearch(defs: readonly ResearchDef[]): Map<string, NodeLayout> {
  const byId = new Map(defs.map((d) => [d.id, d]));
  const depth = new Map<string, number>();
  const depthOf = (id: string, guard = 0): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    const d = byId.get(id);
    if (!d || guard > 64) return 0;
    const v = d.prerequisites.length === 0 ? 0 : 1 + Math.max(...d.prerequisites.map((p) => depthOf(p, guard + 1)));
    depth.set(id, v);
    return v;
  };
  const out = new Map<string, NodeLayout>();
  for (const d of defs) {
    const ring = d.layout?.ring ?? depthOf(d.id);
    if (ring <= 0) {
      out.set(d.id, { x: 0, y: 0, ring: 0, angle: 0 });
      continue;
    }
    const r = ring * RING_PX;
    const angle = branchAngle(d.branch) + ((d.layout?.lane ?? 0) * LANE_PX) / r;
    out.set(d.id, { x: Math.round(Math.cos(angle) * r), y: Math.round(Math.sin(angle) * r), ring, angle });
  }
  return out;
}
