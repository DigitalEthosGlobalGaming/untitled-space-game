import { describe, expect, it } from 'vitest';
import { RoomSystem } from '../grid/rooms';
import { TileGrid, TileKind } from '../grid/tileGrid';
import { AtmosphereSystem } from './atmosphere';

function setup() {
  const g = new TileGrid(14, 7);
  g.buildRoom(1, 1, 5, 5); // A: 3×3 interior
  g.buildRoom(5, 1, 11, 5); // B: 5×3 interior
  const door = g.index(5, 3);
  g.setKind(door, TileKind.Door);
  const rooms = new RoomSystem(g);
  const atmo = new AtmosphereSystem(rooms);
  const a = g.index(3, 3);
  const b = g.index(8, 3);
  return { g, rooms, atmo, door, a, b };
}

describe('AtmosphereSystem', () => {
  it('equalises pressure when a door opens', () => {
    const { g, rooms, atmo, door, a, b } = setup();
    atmo.fillRoom(rooms.roomId[a], 1);
    expect(atmo.pressureAt(a)).toBeCloseTo(1);
    expect(atmo.pressureAt(b)).toBe(0);
    g.setDoorOpen(door, true);
    atmo.step(0.1);
    // 9 units over 9 + 15 + 1 (door) tiles
    expect(atmo.pressureAt(a)).toBeCloseTo(9 / 25, 5);
    expect(atmo.pressureAt(b)).toBeCloseTo(atmo.pressureAt(a), 9);
    expect(atmo.o2PressureAt(b)).toBeCloseTo((9 * 0.21) / 25, 5);
    // closing splits again, gas conserved by tile share
    g.setDoorOpen(door, false);
    atmo.step(0);
    const total = atmo.pressureAt(a) * 9 + atmo.pressureAt(b) * 15;
    expect(total).toBeCloseTo(9 - 9 / 25, 4); // the door tile's share left with the door
  });

  it('vents a breached room to zero over a few seconds and reports holes + vent vectors', () => {
    const { g, rooms, atmo, a } = setup();
    atmo.fillRoom(rooms.roomId[a], 1);
    const hole = g.index(1, 3);
    g.damage(hole, 1e9);
    atmo.step(0.0001);
    const room = rooms.roomAt(a)!;
    expect(Array.from(room.holes)).toEqual([hole]);
    const p0 = atmo.pressureAt(a);
    expect(p0).toBeGreaterThan(0.9);

    const v = atmo.getVentVector(g.index(4, 3));
    expect(v.x).toBeLessThan(0);
    expect(Math.abs(v.y)).toBeLessThan(1e-9);
    expect(v.strength).toBeGreaterThan(0);
    // diagonal-ish tile pulls diagonally toward the hole
    const v2 = atmo.getVentVector(g.index(3, 4));
    expect(v2.x).toBeLessThan(0);
    expect(v2.y).toBeLessThan(0);
    // the hole itself pushes outward (−x)
    const vh = atmo.getVentVector(hole);
    expect(vh.x).toBe(-1);

    let t = 0;
    let half = -1;
    while (atmo.pressureAt(a) > 0 && t < 30) {
      atmo.step(0.1);
      t += 0.1;
      if (half < 0 && atmo.pressureAt(a) < 0.5) half = t;
    }
    expect(atmo.pressureAt(a)).toBe(0);
    expect(half).toBeGreaterThan(0.2);
    expect(t).toBeLessThan(15);
    expect(atmo.getVentVector(g.index(4, 3)).strength).toBe(0);
  });

  it('generators fill to the cap; consumers drain O₂ and report satisfaction', () => {
    const { rooms, atmo, a } = setup();
    atmo.setEmitter(1, a, 2); // +2 O₂/s
    for (let i = 0; i < 100; i++) atmo.step(0.1);
    expect(atmo.pressureAt(a)).toBeCloseTo(1, 5);
    expect(atmo.getEmitterSatisfaction(1)).toBe(0);
    atmo.removeEmitter(1);
    const rid = rooms.roomId[a];
    atmo.setRoomGas(rid, 1, 0);
    atmo.setEmitter(2, a, -1, { byproduct: 1 });
    atmo.step(0.5);
    expect(atmo.getRoomGas(rid)!.o2).toBeCloseTo(0.5);
    expect(atmo.getEmitterSatisfaction(2)).toBe(1);
    atmo.step(1);
    expect(atmo.getRoomGas(rid)!.o2).toBe(0);
    expect(atmo.getEmitterSatisfaction(2)).toBeCloseTo(0.5);
    expect(atmo.getRoomGas(rid)!.other).toBeCloseTo(1);
  });

  it('snapshots and restores per-room gas', () => {
    const { g, rooms, atmo, a } = setup();
    atmo.fillRoom(rooms.roomId[a], 0.8);
    const snap = JSON.parse(JSON.stringify(atmo.snapshot()));
    const g2 = TileGrid.fromSnapshot(g.snapshot());
    const atmo2 = new AtmosphereSystem(new RoomSystem(g2));
    atmo2.restore(snap);
    expect(atmo2.pressureAt(a)).toBeCloseTo(0.8);
  });

  it('snapshot order is stable across save/load, whatever order rooms were created in', () => {
    const { g, rooms, atmo, a, b } = setup();
    // Separate outside platform patches created after the rooms (incremental ids, later flood starts).
    for (const x of [12, 0]) g.setKind(g.index(x, 6), TileKind.Floor);
    g.setKind(g.index(12, 0), TileKind.Floor);
    rooms.update();
    atmo.fillRoom(rooms.roomId[b], 0.5);
    atmo.fillRoom(rooms.roomId[a], 0.8);
    const snap = atmo.snapshot();
    const tiles = snap.rooms.map((r) => r.tile);
    expect(tiles).toEqual([...tiles].sort((x, y) => x - y));
    const atmo2 = new AtmosphereSystem(new RoomSystem(TileGrid.fromSnapshot(g.snapshot())));
    atmo2.restore(JSON.parse(JSON.stringify(snap)));
    expect(atmo2.snapshot()).toEqual(snap);
  });
});
