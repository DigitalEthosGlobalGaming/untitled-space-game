/**
 * Station: the tile grid plus the room/atmosphere systems built on it, with the mapping
 * between tile coordinates and world (physics) coordinates. World units = tiles; world X = tile x,
 * world Z = tile y. Tile (tx, ty) covers [originX + tx, originX + tx + 1).
 */
import { AtmosphereSystem, type AtmosphereSnapshot } from '../atmosphere/atmosphere';
import { RoomSystem } from '../grid/rooms';
import { TileGrid, TileKind, type TileGridSnapshot } from '../grid/tileGrid';
import type { WallRect } from '../physics/physicsWorld';

export interface StationSnapshot {
  grid: TileGridSnapshot;
  atmosphere: AtmosphereSnapshot;
}

/** Tile kinds that are solid hull for physics. */
export function isHullKind(k: number): boolean {
  return k === TileKind.Wall || k === TileKind.Door || k === TileKind.Airlock;
}

export class Station {
  grid: TileGrid;
  rooms: RoomSystem;
  atmosphere: AtmosphereSystem;
  readonly originX: number;
  readonly originZ: number;

  constructor(width: number, height: number) {
    this.grid = new TileGrid(width, height);
    this.rooms = new RoomSystem(this.grid);
    this.atmosphere = new AtmosphereSystem(this.rooms);
    this.originX = -width / 2;
    this.originZ = -height / 2;
  }

  /** World X of a tile's centre. */
  tileCenterX(tx: number): number {
    return this.originX + tx + 0.5;
  }
  tileCenterZ(ty: number): number {
    return this.originZ + ty + 0.5;
  }
  worldToTileX(x: number): number {
    return Math.floor(x - this.originX);
  }
  worldToTileY(z: number): number {
    return Math.floor(z - this.originZ);
  }

  /** One 1×1 wall rect per hull tile; the rect id is the tile index. */
  wallRects(): WallRect[] {
    const g = this.grid;
    const out: WallRect[] = [];
    for (let i = 0; i < g.size; i++) {
      if (isHullKind(g.kinds[i])) out.push({ id: i, tx: g.xOf(i), tz: g.yOf(i) });
    }
    return out;
  }

  /** Chebyshev distance from (tx, ty) to the nearest non-vacuum tile (Infinity if none within maxR). */
  distanceToStructure(tx: number, ty: number, maxR: number): number {
    const g = this.grid;
    for (let r = 0; r <= maxR; r++) {
      for (let y = ty - r; y <= ty + r; y++)
        for (let x = tx - r; x <= tx + r; x++) {
          if (Math.max(Math.abs(x - tx), Math.abs(y - ty)) !== r || !g.inBounds(x, y)) continue;
          if (g.kinds[g.index(x, y)] !== TileKind.Vacuum) return r;
        }
    }
    return Infinity;
  }

  step(dt: number): void {
    this.rooms.update();
    this.atmosphere.step(dt);
  }

  save(): StationSnapshot {
    return { grid: this.grid.snapshot(), atmosphere: this.atmosphere.snapshot() };
  }

  load(s: StationSnapshot): void {
    this.grid = TileGrid.fromSnapshot(s.grid);
    this.rooms = new RoomSystem(this.grid);
    this.atmosphere = new AtmosphereSystem(this.rooms);
    this.atmosphere.restore(s.atmosphere);
  }
}
