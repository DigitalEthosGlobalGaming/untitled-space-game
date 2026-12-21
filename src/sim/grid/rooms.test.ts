import { describe, expect, it } from 'vitest';
import { NO_ROOM, RoomSystem } from './rooms';
import { TileGrid, TileKind } from './tileGrid';

/** Two 3×3 rooms side by side sharing the wall at x=4, sealed in walls. */
function twoRooms() {
  const g = new TileGrid(12, 7);
  g.buildRoom(0, 0, 4, 4);
  g.buildRoom(4, 0, 8, 4);
  const door = g.index(4, 2);
  g.setKind(door, TileKind.Door);
  return { g, door, a: g.index(2, 2), b: g.index(6, 2) };
}

describe('RoomSystem', () => {
  it('finds separate sealed rooms', () => {
    const { g, a, b } = twoRooms();
    const rs = new RoomSystem(g);
    expect(rs.roomCount).toBe(2);
    expect(rs.roomId[a]).not.toBe(rs.roomId[b]);
    expect(rs.roomAt(a)!.size).toBe(9);
    expect(rs.roomAt(a)!.exposed).toBe(false);
    expect(rs.roomId[g.index(0, 0)]).toBe(NO_ROOM);
  });

  it('merges when a door opens and splits when it closes, incrementally', () => {
    const { g, door, a, b } = twoRooms();
    const rs = new RoomSystem(g);
    const diffs: number[] = [];
    rs.onChange((d) => diffs.push(d.created.length));
    g.setDoorOpen(door, true);
    const d1 = rs.update()!;
    expect(rs.roomCount).toBe(1);
    expect(rs.roomId[a]).toBe(rs.roomId[b]);
    expect(rs.roomAt(a)!.size).toBe(19);
    expect(d1.removed).toHaveLength(2);
    expect(d1.created[0].origins.map((o) => o.overlap)).toEqual([9, 9]);

    g.setDoorOpen(door, false);
    rs.update();
    expect(rs.roomCount).toBe(2);
    expect(rs.roomId[door]).toBe(NO_ROOM);
    expect(diffs).toEqual([1, 2]);
    expect(rs.update()).toBeNull();
  });

  it('version follows the grid version it last synced to (overlay rebuild key)', () => {
    const { g, door } = twoRooms();
    const rs = new RoomSystem(g);
    const v = rs.version;
    expect(v).toBe(g.version);
    g.setDoorOpen(door, true);
    g.setKind(g.index(10, 5), TileKind.Floor);
    expect(rs.version).toBe(v); // not synced yet
    rs.update();
    expect(rs.version).toBe(g.version);
    expect(rs.version).not.toBe(v);
  });

  it('does not touch unrelated rooms', () => {
    const { g, door, a } = twoRooms();
    g.buildRoom(9, 0, 11, 2);
    const rs = new RoomSystem(g);
    const far = rs.roomId[g.index(10, 1)];
    const before = rs.roomId[a];
    g.setDoorOpen(door, true);
    rs.update();
    expect(rs.roomId[g.index(10, 1)]).toBe(far);
    expect(rs.roomId[a]).not.toBe(before);
  });

  it('splits a room when a wall is built through it', () => {
    const g = new TileGrid(9, 5);
    g.buildRoom(0, 0, 8, 4);
    const rs = new RoomSystem(g);
    expect(rs.roomCount).toBe(1);
    for (let y = 1; y <= 3; y++) g.setKind(g.index(4, y), TileKind.Wall);
    rs.update();
    expect(rs.roomCount).toBe(2);
    expect(rs.roomAt(g.index(2, 2))!.size).toBe(9);
  });

  it('detects breaches and reports hole tiles', () => {
    const { g, a } = twoRooms();
    const rs = new RoomSystem(g);
    const wall = g.index(0, 2);
    g.damage(wall, 1000);
    rs.update();
    const r = rs.roomAt(a)!;
    expect(r.exposed).toBe(true);
    expect(Array.from(r.holes)).toEqual([wall]);
    expect([...rs.exposedRooms()]).toHaveLength(1);
    g.setKind(wall, TileKind.Wall);
    rs.update();
    expect(rs.roomAt(a)!.exposed).toBe(false);
  });

  it('treats the map edge as vacuum', () => {
    const g = new TileGrid(3, 3, TileKind.Floor);
    const rs = new RoomSystem(g);
    const r = rs.roomAt(4)!;
    expect(r.exposed).toBe(true);
    expect(r.holes).toHaveLength(8); // all but the centre touch the edge
  });
});
