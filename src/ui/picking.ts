/**
 * Screen picking: what the cursor actually points at, not just the floor tile under it. The
 * camera ray is tested against a cheap pick box per object (footprint × model height for
 * buildings, the Core and blueprints; a small box for piles and drones) and the front-most hit
 * wins (drones excepted: a drone on the ray always wins; walls / doors never hide a selectable
 * thing behind them, see rayHit), so the visible top of a tall building picks it, while a short building peeking out in
 * front of / beside it still picks itself. Falls back to the ground tile when nothing is hit.
 *
 * Only tiles the ray passes over below MAX_PICK_HEIGHT can hold a hit, so candidates come from a
 * short walk along the ray's ground projection (a handful of tiles), plus every drone.
 * Read-only over sim state.
 */
import type { Game } from '../game/game';
import { footprintBox } from '../render/footprints';
import { NO_BUILDING, TileKind } from '../sim/grid/tileGrid';
import { pileAt } from '../sim/logistics/piles';
import { pickAt, type Pick } from './menus/inspect';

/** Tallest pick box (world units); boxes taller than this are clipped for picking. */
export const MAX_PICK_HEIGHT = 4;
/** Ground-projection sample step (tiles). */
const STEP = 0.1;
const PILE_H = 0.35;
const DRONE_HALF = 0.3;
const DRONE_H = 0.65;

export interface RayLike {
  origin: { x: number; y: number; z: number };
  direction: { x: number; y: number; z: number };
}

/** Entry distance of a ray into an axis-aligned box, or Infinity on a miss. */
export function rayBox(r: RayLike, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): number {
  const o = r.origin;
  const d = r.direction;
  let tmin = 0;
  let tmax = Infinity;
  const axes: [number, number, number, number][] = [
    [o.x, d.x, x0, x1],
    [o.y, d.y, y0, y1],
    [o.z, d.z, z0, z1],
  ];
  for (const [p, v, lo, hi] of axes) {
    if (Math.abs(v) < 1e-9) {
      if (p < lo || p > hi) return Infinity;
      continue;
    }
    let t0 = (lo - p) / v;
    let t1 = (hi - p) / v;
    if (t0 > t1) [t0, t1] = [t1, t0];
    if (t0 > tmin) tmin = t0;
    if (t1 < tmax) tmax = t1;
    if (tmin > tmax) return Infinity;
  }
  return tmin;
}

export interface RayHit {
  /** What was hit (null for a bare wall / door tile, which occludes but isn't selectable). */
  pick: Pick | null;
  /** A tile of what was hit (the footprint origin for buildings / blueprints). */
  tile: { x: number; y: number };
}

export interface RayHitOptions {
  /**
   * Walls / doors occlude what stands behind them (front-most box of any kind wins). Default
   * false: selectable things win over walls anywhere along the ray, and a wall is only returned
   * when nothing selectable is hit. The deconstruct tool sets this so a click on a wall marks it.
   */
  wallsOcclude?: boolean;
}

/**
 * What the ray picks, or null when it hits nothing. Order: a drone anywhere on the ray; then the
 * front-most building / blueprint / pile (walls don't hide them unless `wallsOcclude`); then the
 * front-most wall / door tile (pick null: not selectable).
 */
export function rayHit(game: Game, ray: RayLike, dronePoses: ReadonlyMap<number, { x: number; z: number }>, opts: RayHitOptions = {}): RayHit | null {
  const o = ray.origin;
  const d = ray.direction;
  if (d.y >= -1e-6) return null;
  const st = game.station;
  const grid = st.grid;
  const c = game.construction;
  const tGround = -o.y / d.y;
  const tTop = Math.max(0, (MAX_PICK_HEIGHT - o.y) / d.y);
  const ax = o.x + d.x * tTop;
  const az = o.z + d.z * tTop;
  const bx = o.x + d.x * tGround;
  const bz = o.z + d.z * tGround;
  const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / STEP));

  let best: RayHit | null = null;
  let bestT = Infinity;
  let wall: RayHit | null = null;
  let wallT = Infinity;
  const consider = (t: number, pick: Pick | null, x: number, y: number) => {
    if (t < bestT) {
      bestT = t;
      best = { pick, tile: { x, y } };
    }
  };
  const considerWall = (t: number, x: number, y: number) => {
    if (opts.wallsOcclude) consider(t, null, x, y);
    else if (t < wallT) {
      wallT = t;
      wall = { pick: null, tile: { x, y } };
    }
  };
  const seen = new Set<number>();
  const seenTile = new Set<number>();
  for (let k = 0; k <= n; k++) {
    const f = k / n;
    const tx = st.worldToTileX(ax + (bx - ax) * f);
    const ty = st.worldToTileY(az + (bz - az) * f);
    if (!grid.inBounds(tx, ty)) continue;
    const i = grid.index(tx, ty);
    if (seenTile.has(i)) continue;
    seenTile.add(i);
    const b = grid.buildingAt[i]!;
    if (b !== NO_BUILDING) {
      if (seen.has(b)) continue;
      seen.add(b);
      const fp = grid.getBuilding(b);
      if (!fp) continue;
      const box = footprintBox(game, fp, 0, b, 0);
      consider(hitBox(ray, box.x, box.z, box.w, box.d, box.height), b === game.coreEid ? { kind: 'core', eid: b } : { kind: 'building', eid: b }, fp.x, fp.y);
      continue;
    }
    const site = c.siteAt(i);
    if (site >= 0) {
      if (seen.has(site)) continue;
      seen.add(site);
      const fp = c.siteFootprint(site);
      const box = footprintBox(game, fp, 0, c.siteDef(site), 0);
      consider(hitBox(ray, box.x, box.z, box.w, box.d, box.height), { kind: 'site', eid: site }, fp.x, fp.y);
      continue;
    }
    const pile = pileAt(game.sim, i);
    if (pile >= 0) {
      consider(hitBox(ray, st.tileCenterX(tx), st.tileCenterZ(ty), 1, 1, PILE_H), { kind: 'pile', eid: pile }, tx, ty);
      continue;
    }
    const k2 = grid.kinds[i];
    if (k2 === TileKind.Wall || k2 === TileKind.Door || k2 === TileKind.Airlock) {
      const box = footprintBox(game, { x: tx, y: ty, w: 1, h: 1 }, 0, -1, 0);
      considerWall(hitBox(ray, box.x, box.z, box.w, box.d, box.height), tx, ty);
    }
  }
  // Drones (mobile entities) win over structures: a drone anywhere along the ray is picked even
  // when a building stands in front of it, so drones behind tall buildings stay selectable.
  let drone: RayHit | null = null;
  let droneT = Infinity;
  for (const [eid, p] of dronePoses) {
    const t = rayBox(ray, p.x - DRONE_HALF, 0, p.z - DRONE_HALF, p.x + DRONE_HALF, DRONE_H, p.z + DRONE_HALF);
    if (t < droneT) {
      droneT = t;
      drone = { pick: { kind: 'drone', eid }, tile: { x: st.worldToTileX(p.x), y: st.worldToTileY(p.z) } };
    }
  }
  return drone ?? best ?? wall;
}

/**
 * Hover / click pick: the front-most object along the ray; when nothing is hit, whatever stands
 * on the ground tile under the cursor (`ground` = the ray's hit on y = 0).
 */
export function pickRay(game: Game, ray: RayLike, ground: { x: number; z: number }, dronePoses: ReadonlyMap<number, { x: number; z: number }>): Pick | null {
  const hit = rayHit(game, ray, dronePoses);
  return hit ? hit.pick : pickAt(game, ground.x, ground.z, dronePoses);
}

function hitBox(ray: RayLike, cx: number, cz: number, w: number, d: number, h: number): number {
  return rayBox(ray, cx - w / 2, 0, cz - d / 2, cx + w / 2, Math.min(h, MAX_PICK_HEIGHT), cz + d / 2);
}
