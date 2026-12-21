import { describe, expect, it } from 'vitest';
import { ChangeType, NO_BUILDING, TileGrid, TileKind } from './tileGrid';

describe('TileGrid', () => {
  it('tracks kinds, versions and change log', () => {
    const g = new TileGrid(10, 8);
    expect(g.getKind(g.index(3, 3))).toBe(TileKind.Vacuum);
    const v0 = g.version;
    g.setKind(g.index(3, 3), TileKind.Floor);
    g.setKind(g.index(3, 3), TileKind.Floor); // no-op
    expect(g.version).toBe(v0 + 1);
    const ch = g.changesSince(v0)!;
    expect(ch).toHaveLength(1);
    expect(ch[0].type).toBe(ChangeType.Kind);
    expect(g.changesSince(g.version)).toHaveLength(0);
    expect(g.dirtyBoundsSince(v0)).toEqual({ x0: 3, y0: 3, x1: 3, y1: 3 });
  });

  it('doors toggle and walls get destroyed into vacuum', () => {
    const g = new TileGrid(5, 5);
    const d = g.index(2, 2);
    g.setKind(d, TileKind.Door);
    g.setDoorOpen(d, true);
    expect(g.isDoorOpen(d)).toBe(true);
    expect(g.isGasPassable(d)).toBe(true);
    const w = g.index(1, 1);
    g.setKind(w, TileKind.Wall);
    expect(g.damage(w, 40)).toBe(false);
    expect(g.integrity[w]).toBe(60);
    expect(g.damage(w, 100)).toBe(true);
    expect(g.getKind(w)).toBe(TileKind.Vacuum);
  });

  it('places and removes buildings on floor only', () => {
    const g = new TileGrid(6, 6, TileKind.Floor);
    g.setKind(g.index(4, 4), TileKind.Wall);
    expect(g.placeBuilding(1, 0, 0, 2, 2)).toBe(true);
    expect(g.placeBuilding(2, 1, 1, 2, 2)).toBe(false); // overlap
    expect(g.placeBuilding(3, 3, 3, 2, 2)).toBe(false); // wall
    expect(g.buildingAt[g.index(1, 1)]).toBe(1);
    expect(g.buildingSolid[g.index(1, 1)]).toBe(1);
    expect(g.removeBuilding(1)).toBe(true);
    expect(g.buildingAt[g.index(1, 1)]).toBe(NO_BUILDING);
  });

  it('checks structure connectivity to the core', () => {
    const g = new TileGrid(10, 3);
    const core = g.index(0, 1);
    g.fillRect(0, 1, 4, 1, TileKind.Floor);
    g.setKind(g.index(7, 1), TileKind.Floor);
    expect(g.isConnectedToCore(g.index(4, 1), core)).toBe(true);
    expect(g.isConnectedToCore(g.index(7, 1), core)).toBe(false);
    expect(g.isBuildableFromCore(g.index(5, 1), core)).toBe(true);
    expect(g.isBuildableFromCore(g.index(6, 1), core)).toBe(false);
    g.fillRect(5, 1, 6, 1, TileKind.Wall);
    expect(g.isConnectedToCore(g.index(7, 1), core)).toBe(true);
  });

  it('returns null from changesSince when the log is truncated, and round-trips snapshots', () => {
    const g = new TileGrid(100, 100);
    for (let i = 0; i < 10000; i++) g.setKind(i, TileKind.Floor);
    expect(g.changesSince(0)).toBeNull();
    g.placeBuilding(5, 1, 1, 2, 1);
    g.setKind(g.index(50, 50), TileKind.Door);
    g.setDoorOpen(g.index(50, 50), true);
    const g2 = TileGrid.fromSnapshot(JSON.parse(JSON.stringify(g.snapshot())));
    expect(Array.from(g2.kinds)).toEqual(Array.from(g.kinds));
    expect(g2.isDoorOpen(g.index(50, 50))).toBe(true);
    expect(g2.buildingAt[g.index(2, 1)]).toBe(5);
  });
});
