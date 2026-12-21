import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Game } from '../game/game';
import { makeTestGame, placeBuilt } from '../game/testing';
import { TileKind } from '../sim/grid/tileGrid';
import { initRapier } from '../sim/physics/rapier';
import { pickRay, rayBox, rayHit, type RayLike } from './picking';

beforeAll(async () => {
  await initRapier();
});

const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

const PITCH = (55 * Math.PI) / 180;

/** Camera-like ray (fixed pitch, given yaw) that passes through world point p. */
function rayThrough(px: number, py: number, pz: number, yaw = 0): RayLike {
  const flat = Math.cos(PITCH);
  const dir = { x: -Math.sin(yaw) * flat, y: -Math.sin(PITCH), z: -Math.cos(yaw) * flat };
  return { origin: { x: px - dir.x * 60, y: py - dir.y * 60, z: pz - dir.z * 60 }, direction: dir };
}

function groundOf(r: RayLike): { x: number; z: number } {
  const t = -r.origin.y / r.direction.y;
  return { x: r.origin.x + r.direction.x * t, z: r.origin.z + r.direction.z * t };
}

describe('ray picking', () => {
  it('rayBox returns the entry distance or Infinity', () => {
    const r: RayLike = { origin: { x: 0, y: 5, z: 0 }, direction: { x: 0, y: -1, z: 0 } };
    expect(rayBox(r, -1, 0, -1, 1, 2, 1)).toBeCloseTo(3);
    expect(rayBox(r, 2, 0, 2, 3, 2, 3)).toBe(Infinity);
  });

  it('picks the front-most box: tall 2×2 in front, 1×1 behind', () => {
    const g = makeTestGame();
    games.push(g);
    const st = g.station;
    const big = placeBuilt(g, 'fabricator', 10, 10); // 2×2, tiles 10..11
    const small = placeBuilt(g, 'storage_crate', 10, 8); // 1×1, behind it (further from the camera)
    const poses = new Map<number, { x: number; z: number }>();
    const x = st.tileCenterX(10);

    // Visible top of the 1×1: the ray passes over the 2×2.
    const a = rayThrough(x, 1.0, st.originZ + 8.5);
    expect(pickRay(g, a, groundOf(a), poses)).toEqual({ kind: 'building', eid: small });

    // Upper far edge of the 2×2: its ground point lies on the 1×1's tile, but the 2×2 is in front.
    const b = rayThrough(x, 1.9, st.originZ + 10.1);
    const gb = groundOf(b);
    expect(st.worldToTileY(gb.z)).toBe(8);
    expect(pickRay(g, b, gb, poses)).toEqual({ kind: 'building', eid: big });
    expect(rayHit(g, b, poses)?.tile).toEqual({ x: 10, y: 10 });

    // Nothing hit: falls back to the ground tile (empty space -> null).
    const c = rayThrough(st.tileCenterX(2), 0.5, st.tileCenterZ(2));
    expect(pickRay(g, c, groundOf(c), poses)).toBeNull();
  });

  it('works with the camera rotated', () => {
    const g = makeTestGame();
    games.push(g);
    const st = g.station;
    const big = placeBuilt(g, 'fabricator', 10, 10);
    // Looking along +x (yaw -90°): the top of the 2×2 at its far x edge.
    const r = rayThrough(st.originX + 11.9, 1.9, st.tileCenterZ(10), -Math.PI / 2);
    expect(r.direction.x).toBeGreaterThan(0);
    expect(pickRay(g, r, groundOf(r), new Map())).toEqual({ kind: 'building', eid: big });
  });

  it('drones in front win over the building behind them', () => {
    const g = makeTestGame();
    games.push(g);
    const st = g.station;
    placeBuilt(g, 'fabricator', 10, 10);
    const poses = new Map([[999, { x: st.originX + 11, z: st.originZ + 12.4 }]]);
    const r = rayThrough(st.originX + 11, 0.4, st.originZ + 12.4);
    expect(pickRay(g, r, groundOf(r), poses)).toEqual({ kind: 'drone', eid: 999 });
  });

  it('a drone hidden behind a tall building still wins', () => {
    const g = makeTestGame();
    games.push(g);
    const st = g.station;
    placeBuilt(g, 'fabricator', 10, 10); // 2×2 in front (nearer the camera)
    // Drone on the tile behind the building; the ray to it passes through the building first.
    const z = st.originZ + 9.85;
    const poses = new Map([[999, { x: st.tileCenterX(10), z }]]);
    const r = rayThrough(st.tileCenterX(10), 0.3, z);
    // Sanity: the ray enters the building's box (nearer the camera) before reaching the drone.
    expect(rayHit(g, { ...r }, new Map())?.pick?.kind).toBe('building');
    expect(pickRay(g, r, groundOf(r), poses)).toEqual({ kind: 'drone', eid: 999 });
  });

  it('walls never hide a building behind them; they only block when nothing selectable is hit', () => {
    const g = makeTestGame();
    games.push(g);
    const st = g.station;
    const grid = st.grid;
    const crate = placeBuilt(g, 'storage_crate', 10, 8);
    grid.setKind(grid.index(10, 9), TileKind.Wall); // between the camera and the crate
    const poses = new Map<number, { x: number; z: number }>();
    const r = rayThrough(st.tileCenterX(10), 0.3, st.tileCenterZ(8));
    // Sanity: with walls occluding (the deconstruct tool), the wall is in front.
    const front = rayHit(g, r, poses, { wallsOcclude: true });
    expect(front?.pick).toBeNull();
    expect(front?.tile).toEqual({ x: 10, y: 9 });
    // Hover / click: the crate behind the wall wins.
    expect(pickRay(g, r, groundOf(r), poses)).toEqual({ kind: 'building', eid: crate });

    // A wall alone: hit (not selectable), so nothing is picked.
    const w = rayThrough(st.tileCenterX(10), 0.5, st.tileCenterZ(9));
    expect(rayHit(g, w, poses, {})).toEqual({ pick: null, tile: { x: 10, y: 9 } });
  });

  it('front-most building still wins among buildings behind a wall', () => {
    const g = makeTestGame();
    games.push(g);
    const st = g.station;
    const grid = st.grid;
    const big = placeBuilt(g, 'fabricator', 10, 10); // 2×2, tiles 10..11
    placeBuilt(g, 'storage_crate', 10, 8);
    grid.setKind(grid.index(10, 12), TileKind.Wall); // in front of both
    const r = rayThrough(st.originX + 10.5, 0.3, st.originZ + 11.95);
    expect(rayHit(g, r, new Map(), { wallsOcclude: true })?.pick).toBeNull(); // the wall is in front
    expect(pickRay(g, r, groundOf(r), new Map())).toEqual({ kind: 'building', eid: big });
  });
});
