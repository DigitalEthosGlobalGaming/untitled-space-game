/**
 * Station: the tile grid plus the room/atmosphere systems built on it, with the mapping
 * between tile coordinates and world (physics) coordinates. World units = tiles; world X = tile x,
 * world Z = tile y. Tile (tx, ty) covers [originX + tx, originX + tx + 1).
 */
import { AtmosphereSystem, type AtmosphereSnapshot } from '../atmosphere/atmosphere';
import { RoomSystem } from '../grid/rooms';
import { TileGrid, TileKind, type TileGridSnapshot } from '../grid/tileGrid';
import type { FloorRect, WallRect } from '../physics/physicsWorld';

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

  /**
   * One 1×1 wall rect per hull tile in the inclusive tile rect (default: the whole grid); the rect
   * id is the tile index. Row-major, deterministic.
   */
  wallRects(x0 = 0, y0 = 0, x1 = this.grid.width - 1, y1 = this.grid.height - 1): WallRect[] {
    const g = this.grid;
    x0 = Math.max(0, x0);
    y0 = Math.max(0, y0);
    x1 = Math.min(g.width - 1, x1);
    y1 = Math.min(g.height - 1, y1);
    const out: WallRect[] = [];
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const i = g.index(x, y);
        if (isHullKind(g.kinds[i])) out.push({ id: i, tx: x, tz: y });
      }
    return out;
  }

  /**
   * Platform (floor) tiles in the inclusive tile rect, merged greedily into rectangles (runs along
   * x, then grown down while the run below matches). Deterministic.
   */
  floorRects(x0: number, y0: number, x1: number, y1: number): FloorRect[] {
    const g = this.grid;
    x0 = Math.max(0, x0);
    y0 = Math.max(0, y0);
    x1 = Math.min(g.width - 1, x1);
    y1 = Math.min(g.height - 1, y1);
    const w = x1 - x0 + 1;
    const h = y1 - y0 + 1;
    if (w <= 0 || h <= 0) return [];
    const used = new Uint8Array(w * h);
    const free = (x: number, y: number) => g.kinds[g.index(x, y)] === TileKind.Floor && used[(y - y0) * w + (x - x0)] === 0;
    const out: FloorRect[] = [];
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        if (!free(x, y)) continue;
        let rw = 1;
        while (x + rw <= x1 && free(x + rw, y)) rw++;
        let rh = 1;
        grow: while (y + rh <= y1) {
          for (let k = 0; k < rw; k++) if (!free(x + k, y + rh)) break grow;
          rh++;
        }
        for (let yy = 0; yy < rh; yy++) used.fill(1, (y - y0 + yy) * w + (x - x0), (y - y0 + yy) * w + (x - x0) + rw);
        out.push({ tx: x, tz: y, w: rw, h: rh });
      }
    return out;
  }

  /** Does a circle (world x, z, radius r) overlap a tile that passes `test`? */
  circleOverlapsTiles(x: number, z: number, r: number, test: (i: number) => boolean): boolean {
    return this.circleTile(x, z, r, test) >= 0;
  }

  /** First tile (row-major) passing `test` that a circle (world x, z, radius r) overlaps, or -1. */
  circleTile(x: number, z: number, r: number, test: (i: number) => boolean): number {
    const g = this.grid;
    const tx0 = Math.max(0, Math.floor(x - r - this.originX));
    const tx1 = Math.min(g.width - 1, Math.floor(x + r - this.originX));
    const ty0 = Math.max(0, Math.floor(z - r - this.originZ));
    const ty1 = Math.min(g.height - 1, Math.floor(z + r - this.originZ));
    const r2 = r * r;
    for (let ty = ty0; ty <= ty1; ty++)
      for (let tx = tx0; tx <= tx1; tx++) {
        const i = g.index(tx, ty);
        if (!test(i)) continue;
        const minX = this.originX + tx;
        const minZ = this.originZ + ty;
        const dx = x < minX ? minX - x : x > minX + 1 ? x - minX - 1 : 0;
        const dz = z < minZ ? minZ - z : z > minZ + 1 ? z - minZ - 1 : 0;
        if (dx * dx + dz * dz < r2) return i;
      }
    return -1;
  }

  /** Does a circle overlap a platform (floor) tile? */
  overlapsFloor(x: number, z: number, r: number): boolean {
    const k = this.grid.kinds;
    return this.circleOverlapsTiles(x, z, r, (i) => k[i] === TileKind.Floor);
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
