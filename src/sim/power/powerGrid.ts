/**
 * PowerGrid: keeps the PowerSystem in sync with the built buildings in the ECS and on the tile
 * grid. Every building whose def generates, stores, distributes or uses power (or is tagged
 * `charger`) is registered by entity id; nodes come from `powerRadius`.
 *
 * Producers whose def needs open sky (`placement.requiresOpenSky`, solar) make no power while
 * any of their tiles is enclosed by walls/doors; `noSky(eid)` reports that for the UI.
 *
 * Walls stop power, doors carry it (T72): the PowerSystem floods each node's reach over the grid
 * (`terrain()`), refreshed only when the set of wall tiles changes.
 *
 * Demand is set each tick by the feature that knows it (collectors: standby + beam while pulling; chargers per
 * drone charging). Satisfaction lags one tick: `isPowered()` reports the last power tick.
 */
import type { BuildingDef } from '../../content/types';
import { Building } from '../ecs/components';
import { exists, queryEntities, store } from '../ecs/world';
import { TileKind, type TileGrid } from '../grid/tileGrid';
import type { Sim } from '../world';
import { floodReach, PowerSystem, type PowerNodeInfo, type PowerTerrain } from './powerSystem';

export type PowerStatus = 'powered' | 'unpowered' | 'disconnected' | 'none';

export interface PowerGridTuning {
  /** Consumer shed order (higher = served first). */
  chargerPriority: number;
  collectorPriority: number;
  /** Max battery charge/discharge rate as a multiple of the building's supply (min 10). */
  batteryRateFactor: number;
  /** Fraction of capacity batteries start with. */
  batteryStartFraction: number;
}

export interface PowerGridState {
  batteries: Record<number, number>;
  satisfaction: Record<number, number>;
}

export function usesPower(def: BuildingDef): boolean {
  return (
    (def.powerSupply ?? 0) > 0 ||
    (def.powerStorage ?? 0) > 0 ||
    (def.powerRadius ?? 0) > 0 ||
    def.powerUse > 0 ||
    def.tags.includes('charger')
  );
}

export class PowerGrid {
  system = new PowerSystem();
  private readonly sim: Sim;
  private readonly grid: () => TileGrid;
  private readonly tuning: PowerGridTuning;
  /** eid -> def id registered (detects recycled ids). */
  private readonly known = new Map<number, string>();
  private readonly demand = new Map<number, number>();
  /** Bumped when the PowerSystem is replaced (load), so layout versions never repeat. */
  private generation = 0;
  private coverageCache: { key: string; grid: TileGrid; map: Int32Array } | null = null;
  /** Wall mask the PowerSystem floods over, and the grid / structure version it was built from. */
  private terrainState: { grid: TileGrid; structureVersion: number; terrain: PowerTerrain } | null = null;

  constructor(sim: Sim, grid: () => TileGrid, tuning: PowerGridTuning) {
    this.sim = sim;
    this.grid = grid;
    this.tuning = tuning;
  }

  /** Request `watts` from a building this tick (reset after every tick). */
  setDemand(eid: number, watts: number): void {
    this.demand.set(eid, Math.max(0, watts));
  }

  /** Last tick: the building is in a network and its demand (if any) was served. */
  isPowered(eid: number): boolean {
    if (!this.known.has(eid)) return false;
    return this.system.getBuildingNetwork(eid) >= 0 && this.system.getSatisfaction(eid) === 1;
  }

  status(eid: number): PowerStatus {
    if (!this.known.has(eid)) return 'none';
    if (this.system.getBuildingNetwork(eid) < 0) return 'disconnected';
    return this.system.getSatisfaction(eid) === 1 ? 'powered' : 'unpowered';
  }

  /** A building that needs open sky (solar) is walled in, so it makes no power ("no sky"). */
  noSky(eid: number, def?: BuildingDef): boolean {
    const d = def ?? (exists(this.sim.world, eid) ? this.sim.registry.buildings.at(store(this.sim.world, Building).def[eid]!) : undefined);
    if (!d?.placement?.requiresOpenSky) return false;
    const grid = this.grid();
    const fp = grid.getBuilding(eid);
    if (!fp) return false;
    const sky = grid.openSkyMask();
    for (let y = fp.y; y < fp.y + fp.h; y++) for (let x = fp.x; x < fp.x + fp.w; x++) if (sky[grid.index(x, y)] !== 1) return true;
    return false;
  }

  /** Network stats for a building (UI), or undefined. */
  networkOf(eid: number): ReturnType<PowerSystem['getNetworks']>[number] | undefined {
    const id = this.system.getBuildingNetwork(eid);
    return id < 0 ? undefined : this.system.getNetworks().find((n) => n.id === id);
  }

  /** Changes whenever nodes, links or network membership change (overlay rebuild key). */
  get layoutVersion(): string {
    return `${this.generation}:${this.system.layoutVersion}`;
  }

  /** Power nodes (read-only, for overlays). */
  nodes(): PowerNodeInfo[] {
    return this.system.getNodes();
  }

  /** Linked node pairs (read-only, for overlays). */
  links(): [number, number][] {
    return this.system.getLinks();
  }

  /**
   * Tiles a power source with `radius`, centred on footprint (x, y, w, h), would reach now (same
   * flood as the PowerSystem: walls block, doors and open space pass). Sorted tile indices;
   * placement preview.
   */
  previewReach(x: number, y: number, w: number, h: number, radius: number): Int32Array {
    return floodReach(this.terrain(), x + w / 2, y + h / 2, radius, { x, y, w, h });
  }

  /** A node's current flood-filled reach (sorted tile indices), or undefined. Read-only. */
  nodeReach(eid: number): Int32Array | undefined {
    this.terrain();
    return this.system.getNodeReach(eid);
  }

  /**
   * The wall mask power floods over, refreshed (and handed to the PowerSystem) when the grid is
   * replaced or its walls change. Cheap when nothing changed.
   */
  terrain(): PowerTerrain {
    const grid = this.grid();
    const ts = this.terrainState;
    if (ts && ts.grid === grid && ts.structureVersion === grid.structureVersion) return ts.terrain;
    const blocked = new Uint8Array(grid.size);
    const kinds = grid.kinds;
    for (let i = 0; i < grid.size; i++) blocked[i] = kinds[i] === TileKind.Wall ? 1 : 0;
    if (ts && ts.grid === grid && sameBytes(ts.terrain.blocked, blocked)) {
      ts.structureVersion = grid.structureVersion; // floor / door changes only: reach unchanged
      return ts.terrain;
    }
    const terrain: PowerTerrain = { width: grid.width, height: grid.height, blocked };
    this.terrainState = { grid, structureVersion: grid.structureVersion, terrain };
    this.system.setTerrain(terrain);
    return terrain;
  }

  /**
   * Network id covering each grid tile (-1 = none), cached until the layout or grid changes.
   * Read-only, for overlays. Don't mutate the returned array.
   */
  coverage(): Int32Array {
    this.terrain();
    const grid = this.grid();
    const key = this.layoutVersion;
    const c = this.coverageCache;
    if (c && c.key === key && c.grid === grid) return c.map;
    const map = this.system.coverage(grid.width, grid.height, c?.grid === grid ? c.map : undefined);
    this.coverageCache = { key, grid, map };
    return map;
  }

  /** Every registered power building, sorted (read-only, for overlays). */
  buildings(): number[] {
    return [...this.known.keys()].sort((a, b) => a - b);
  }

  batteryCharge(eid: number): number {
    return this.system.getBatteryCharge(eid);
  }

  /** Add/remove buildings so the PowerSystem mirrors the ECS. */
  sync(): void {
    const w = this.sim.world;
    const b = store(w, Building);
    const grid = this.grid();
    this.terrain();
    const seen = new Set<number>();
    for (const eid of queryEntities(w, [Building])) {
      const def = this.sim.registry.buildings.at(b.def[eid]!);
      if (!usesPower(def)) continue;
      const fp = grid.getBuilding(eid);
      if (!fp) continue;
      seen.add(eid);
      if (this.known.get(eid) === def.id) continue;
      if (this.known.has(eid)) this.remove(eid);
      this.add(eid, def, fp.x, fp.y, fp.w, fp.h);
    }
    for (const eid of this.known.keys()) if (!seen.has(eid) || !exists(w, eid)) this.remove(eid);
  }

  tick(dt: number): void {
    const mods = this.sim.modifiers;
    const w = this.sim.world;
    const b = store(w, Building);
    for (const eid of this.known.keys()) {
      const def = this.sim.registry.buildings.at(b.def[eid]!);
      this.system.setSupply(eid, this.noSky(eid, def) ? 0 : mods.getStat(def.id, 'powerSupply'));
      this.system.setDemand(eid, this.demand.get(eid) ?? 0);
    }
    this.demand.clear();
    this.system.tick(dt);
  }

  getState(): PowerGridState {
    return { batteries: this.system.snapshotBatteries(), satisfaction: this.system.snapshotSatisfaction() };
  }

  /** Rebuild from the (already restored) ECS + grid, then restore battery charge. */
  setState(s: PowerGridState): void {
    this.system = new PowerSystem();
    this.terrainState = null;
    this.generation++;
    this.known.clear();
    this.demand.clear();
    this.sync();
    this.system.restoreBatteries(s.batteries);
    this.system.restoreSatisfaction(s.satisfaction);
  }

  private add(eid: number, def: BuildingDef, x: number, y: number, w: number, h: number): void {
    const t = this.tuning;
    const radius = def.powerRadius ?? 0;
    if (radius > 0) this.system.addNode({ id: eid, x: x + (w - 1) / 2, y: y + (h - 1) / 2, radius, footprint: { x, y, w, h } });
    const storage = def.powerStorage ?? 0;
    const priority = def.tags.includes('charger') ? t.chargerPriority : t.collectorPriority;
    this.system.addBuilding({
      id: eid,
      x,
      y,
      w,
      h,
      priority,
      supply: def.powerSupply ?? 0,
      battery:
        storage > 0
          ? {
              capacity: storage,
              charge: storage * t.batteryStartFraction,
              maxRate: Math.max(10, (def.powerSupply ?? 0) * t.batteryRateFactor),
            }
          : undefined,
    });
    this.known.set(eid, def.id);
  }

  private remove(eid: number): void {
    this.system.removeNode(eid);
    this.system.removeBuilding(eid);
    this.known.delete(eid);
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
