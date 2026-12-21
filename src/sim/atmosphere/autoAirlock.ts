/**
 * Doors facing space act as airlocks (T113).
 *
 * A closed door with open space on one side (vacuum, the map edge, or a room exposed to space)
 * and a sealed room on another behaves like an airlock: drones wait in it while it cycles and it
 * never opens, so the sealed room does not vent. Derived each time from the door's neighbours and
 * the current rooms; nothing is stored. A door that is open (held by a drone as a plain door) is
 * not one: its sides are a single room while it stands open.
 */
import type { RoomSystem } from '../grid/rooms';
import { TileKind, type TileGrid } from '../grid/tileGrid';

export function doorActsAsAirlock(grid: TileGrid, rooms: RoomSystem, tile: number): boolean {
  if (grid.kinds[tile] !== TileKind.Door || grid.doorOpen[tile] === 1) return false;
  const x = grid.xOf(tile);
  const y = grid.yOf(tile);
  let space = false;
  let sealed = false;
  for (const [dx, dy] of NEIGHBOURS) {
    const nx = x + dx;
    const ny = y + dy;
    if (!grid.inBounds(nx, ny)) {
      space = true;
      continue;
    }
    const n = grid.index(nx, ny);
    const k = grid.kinds[n];
    if (k === TileKind.Vacuum) space = true;
    else if (k === TileKind.Wall || k === TileKind.Door || k === TileKind.Airlock) continue;
    else {
      const room = rooms.roomAt(n);
      if (!room || room.exposed) space = true;
      else sealed = true;
    }
  }
  return space && sealed;
}

const NEIGHBOURS: readonly (readonly [number, number])[] = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];
