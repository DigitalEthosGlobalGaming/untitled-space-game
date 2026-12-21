import { afterEach, beforeAll, describe, expect, test } from 'vitest';
import { initRapier } from './rapier.ts';
import { PhysicsWorld, RENDER_STRIDE, STATE_STRIDE } from './physicsWorld.ts';

beforeAll(async () => {
  await initRapier();
});

let pw: PhysicsWorld | null = null;
afterEach(() => {
  pw?.dispose();
  pw = null;
});

describe('PhysicsWorld', () => {
  test('zero-g drift at fixed dt, plane-locked spin', () => {
    pw = new PhysicsWorld({ dt: 1 / 20, substeps: 2 });
    pw.addBody(7, { x: 0, z: 0, vx: 2, vz: -1, angVel: 1, shape: { kind: 'ball', radius: 0.5 }, mass: 1 });
    for (let i = 0; i < 20; i++) pw.step();
    expect(pw.x(7)).toBeCloseTo(2, 3);
    expect(pw.z(7)).toBeCloseTo(-1, 3);
    const body = pw.world.bodies.getAll()[0];
    expect(body.translation().y).toBeCloseTo(0, 6);
    const w = body.angvel();
    expect(Math.abs(w.x) + Math.abs(w.z)).toBeLessThan(1e-6);
    expect(w.y).toBeGreaterThan(0.5);
  });

  test('remove keeps id/slot maps consistent (swap-remove)', () => {
    pw = new PhysicsWorld();
    for (let i = 0; i < 5; i++) pw.addBody(100 + i, { x: i, z: 0, shape: { kind: 'ball', radius: 0.2 }, mass: 1 });
    expect(pw.remove(101)).toBe(true);
    expect(pw.remove(101)).toBe(false);
    expect(pw.bodyCount).toBe(4);
    expect(pw.has(101)).toBe(false);
    for (const id of [100, 102, 103, 104]) expect(pw.x(id)).toBeCloseTo(id - 100, 5);
    pw.step();
    const snap = pw.getRenderSnapshot();
    expect(snap.count).toBe(4);
    const ids = new Set<number>();
    for (let s = 0; s < snap.count; s++) ids.add(snap.data[s * RENDER_STRIDE]);
    expect([...ids].sort()).toEqual([100, 102, 103, 104]);
  });

  test('render snapshot carries prev and current', () => {
    pw = new PhysicsWorld({ dt: 0.05 });
    pw.addBody(1, { x: 0, z: 0, vx: 4, shape: { kind: 'ball', radius: 0.2 }, mass: 1 });
    pw.step();
    pw.step();
    const snap = pw.getRenderSnapshot();
    expect(snap.data[1]).toBeCloseTo(0.2, 4); // prev x
    expect(snap.data[4]).toBeCloseTo(0.4, 4); // cur x
    expect(snap.data[7]).toBeCloseTo(4, 4); // vx
  });

  test('wall hits report wall id, tile and impulse', () => {
    pw = new PhysicsWorld({ tileSize: 2 });
    // Vertical wall at tiles x=5, z=-2..2 -> world x in [10, 12].
    pw.setWalls([{ id: 42, tx: 5, tz: -2, w: 1, h: 5 }]);
    pw.addBody(9, { x: 6, z: 1.1, vx: 6, shape: { kind: 'ball', radius: 0.5 }, mass: 2 });
    const hits: { wall: number; tx: number; tz: number; imp: number }[] = [];
    for (let i = 0; i < 40; i++) {
      pw.step();
      pw.forEachWallHit((e, wall, tx, tz, imp) => {
        expect(e).toBe(9);
        hits.push({ wall, tx, tz, imp });
      });
    }
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].wall).toBe(42);
    expect(hits[0].tx).toBe(5);
    expect(hits[0].tz).toBe(0);
    expect(hits[0].imp).toBeGreaterThan(1.5);
    // Bounced back.
    expect(pw.state[pw.slotOf(9) * STATE_STRIDE + 3]).toBeLessThan(0);
  });

  test('radial impulse pushes outward, negative pulls inward', () => {
    pw = new PhysicsWorld();
    pw.addBody(1, { x: 2, z: 0, shape: { kind: 'ball', radius: 0.2 }, mass: 1 });
    pw.addBody(2, { x: -2, z: 0, shape: { kind: 'ball', radius: 0.2 }, mass: 1 });
    pw.applyRadialImpulse(0, 0, 4, 2, 2);
    pw.step();
    expect(pw.state[pw.slotOf(1) * STATE_STRIDE + 3]).toBeCloseTo(1, 3);
    expect(pw.state[pw.slotOf(2) * STATE_STRIDE + 3]).toBeCloseTo(0, 6);
    pw.applyRadialImpulse(0, 0, 4, -2);
    pw.step();
    expect(pw.state[pw.slotOf(2) * STATE_STRIDE + 3]).toBeGreaterThan(0.5);
  });

  test('wall chunks: replacing one chunk leaves the others untouched', () => {
    pw = new PhysicsWorld();
    pw.setWallChunk(0, [{ id: 1, tx: 0, tz: 0 }, { id: 2, tx: 1, tz: 0 }]);
    pw.setWallChunk(1, [{ id: 3, tx: 16, tz: 0 }]);
    const b0 = pw.wallChunkBody(0);
    const b1 = pw.wallChunkBody(1);
    const bodies = pw.world.bodies.len();
    pw.setWallChunk(1, [{ id: 3, tx: 16, tz: 0 }, { id: 4, tx: 17, tz: 0 }]);
    expect(pw.wallChunkBody(0)).toBe(b0);
    expect(pw.wallChunkBody(1)).not.toBe(b1);
    expect(pw.world.bodies.len()).toBe(bodies);
    expect(pw.wallRects.map((r) => r.id)).toEqual([1, 2, 3, 4]);
    pw.setWallChunk(0, []);
    expect(pw.wallChunkCount).toBe(1);
    expect(pw.wallRects.map((r) => r.id)).toEqual([3, 4]);
    expect(pw.world.bodies.len()).toBe(bodies - 1);
  });

  test('wall hits work across a chunk border (both sides, correct tile)', () => {
    pw = new PhysicsWorld();
    // Vertical wall at x = 5, z = -2..1 in chunk 0, z = 2..5 in chunk 1. Ball hits at the border.
    pw.setWallChunk(0, [-2, -1, 0, 1].map((tz) => ({ id: 100 + tz, tx: 5, tz })));
    pw.setWallChunk(1, [2, 3, 4, 5].map((tz) => ({ id: 100 + tz, tx: 5, tz })));
    pw.addBody(9, { x: 3, z: 2.0, vx: 6, shape: { kind: 'ball', radius: 0.5 }, mass: 2 });
    const hits: number[] = [];
    for (let i = 0; i < 30; i++) {
      pw.step();
      pw.forEachWallHit((_e, wall) => hits.push(wall));
    }
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((w) => w === 101 || w === 102)).toBe(true);
    expect(pw.x(9)).toBeLessThan(4.6); // bounced, didn't slip through the seam
    expect(pw.state[pw.slotOf(9) * STATE_STRIDE + 3]).toBeLessThan(0);
  });

  test('wall chunks survive export/import', () => {
    pw = new PhysicsWorld();
    pw.setWallChunk(3, [{ id: 7, tx: 5, tz: 0, w: 1, h: 3 }]);
    pw.addBody(9, { x: 3, z: 1, vx: 6, shape: { kind: 'ball', radius: 0.5 }, mass: 2 });
    const st = pw.exportState();
    const other = new PhysicsWorld();
    try {
      expect(other.importState(structuredClone(st))).toBe(true);
      expect(other.wallChunkRects(3)).toEqual([{ id: 7, tx: 5, tz: 0, w: 1, h: 3 }]);
      const hits: number[] = [];
      for (let i = 0; i < 30; i++) {
        other.step();
        other.forEachWallHit((_e, wall) => hits.push(wall));
      }
      expect(hits).toContain(7);
      // Replacing a restored chunk removes its old body.
      const n = other.world.bodies.len();
      other.setWallChunk(3, []);
      expect(other.world.bodies.len()).toBe(n - 1);
    } finally {
      other.dispose();
    }
  });

  test('wall tiles in radius', () => {
    pw = new PhysicsWorld({ tileSize: 1 });
    pw.setWalls([{ id: 1, tx: 0, tz: 0, w: 10, h: 1 }]);
    const tiles: number[] = [];
    pw.forEachWallTileInRadius(4.5, 0.5, 1.6, (_id, tx) => tiles.push(tx));
    expect(tiles).toEqual([3, 4, 5]);
  });
});
