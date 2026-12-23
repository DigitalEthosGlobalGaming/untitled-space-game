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
 * Buildings hold no energy of their own (T91): every registered building draws its base `powerUse`
 * from its network each tick, plus any extra a feature adds with `addDemand` (collectors: beamPower
 * while pulling; chargers: chargePower per drone charging). A building is powered only when its
 * network serves that whole draw; otherwise it doesn't work. Only battery-type buildings
 * (`powerStorage`: the Core, Batteries) store energy, for their whole network.
 * Satisfaction lags one tick: `isPowered()` reports the last power tick.
 */
import type { BuildingDef } from '../../content/types';
import { Battery, Building } from '../ecs/components';
import { exists, queryEntities, removeComponent, store } from '../ecs/world';
import { TileKind, type TileGrid } from '../grid/tileGrid';
import type { Sim } from '../world';
import { floodReach, PowerSystem, type PowerNodeInfo, type PowerTerrain } from './powerSystem';

export type PowerStatus = 'powered' | 'unpowered' | 'disconnected' | 'none';

/**
 * Player power priority per building (T99), stored in the ECS `Building.priority` field (saved
 * with the world): 0 low, 1 normal (default), 2 high, 3 critical. In a brownout the lowest
 * priority is shed first; within a priority, the building kind's base (tuning: chargers before
 * collectors), then the newest building (highest eid) goes first. Deterministic.
 */
export const POWER_PRIORITY_MIN = 0;
export const POWER_PRIORITY_MAX = 3;
export const POWER_PRIORITY_DEFAULT = 1;
export const POWER_PRIORITY_LABELS = ['low', 'normal', 'high', 'critical'] as const;

export interface PowerGridTuning {
  /** Consumer shed order (higher = served first). */
  chargerPriority: number;
  collectorPriority: number;
  /** Max battery charge/discharge rate as a multiple of the building's supply (W per W). */
  batteryRateFactor: number;
  /** Max battery charge/discharge rate per stored joule of capacity (W per J). */
  batteryCapacityRate: number;
  /** Floor for the battery charge/discharge rate (W). */
  batteryMinRate: number;
  /** Fraction of capacity batteries start with. */
  batteryStartFraction: number;
  /** Shed order weight of one player priority step (must exceed every kind base priority). */
  playerPriorityStep: number;
}

export interface PowerGridState {
  /** Stored energy (J) of battery-type buildings (the Core, Batteries), keyed by eid. */
  batteries: Record<number, number>;
  satisfaction: Record<number, number>;
  /** Generators shut down by a surge: [eid, tick it recovers]. Absent in older saves. */
  outages?: [number, number][];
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
  /** Extra draw this tick on top of each building's base powerUse (reset after every tick). */
  private readonly extra = new Map<number, number>();
  /** Supply caps for this tick (W), e.g. a combustion generator without fuel (reset after every tick). */
  private readonly supplyCap = new Map<number, number>();
  /** Generators shut down (power surge): eid -> tick their supply returns. */
  private readonly outages = new Map<number, number>();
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

  /** Buildings that are out of order (on fire or burnt out): no supply, no draw, never powered. */
  isDown: (eid: number) => boolean = () => false;

  /** Shut a generator down (supply 0) until `untilTick`. */
  setOutage(eid: number, untilTick: number): void {
    this.outages.set(eid, untilTick);
  }

  clearOutage(eid: number): void {
    this.outages.delete(eid);
  }

  /** Is this generator shut down by a surge right now? */
  isOutage(eid: number): boolean {
    const until = this.outages.get(eid);
    return until !== undefined && this.sim.tick < until;
  }

  /** A building's player power priority (0..3; POWER_PRIORITY_*). */
  priority(eid: number): number {
    if (!exists(this.sim.world, eid)) return POWER_PRIORITY_DEFAULT;
    return clampPriority(store(this.sim.world, Building).priority[eid]!);
  }

  /** Shed order key the PowerSystem uses (higher = served first). */
  private shedPriority(def: BuildingDef, playerPriority: number): number {
    const t = this.tuning;
    const base = def.tags.includes('charger') ? t.chargerPriority : t.collectorPriority;
    return clampPriority(playerPriority) * t.playerPriorityStep + base;
  }

  /**
   * Generators that can be shut down by a surge: built, registered, with power supply, not
   * battery-type (so never the Core). Sorted by eid.
   */
  generators(): number[] {
    const mods = this.sim.modifiers;
    const w = this.sim.world;
    const b = store(w, Building);
    const out: number[] = [];
    for (const eid of this.buildings()) {
      if (!exists(w, eid)) continue;
      const def = this.sim.registry.buildings.at(b.def[eid]!);
      if ((def.powerStorage ?? 0) > 0 || def.behaviours.includes('core')) continue;
      if (mods.getStat(def.id, 'powerSupply') > 0) out.push(eid);
    }
    return out;
  }

  /** Add `watts` of draw on top of a building's base powerUse for this tick (reset after every tick). */
  addDemand(eid: number, watts: number): void {
    if (watts > 0) this.extra.set(eid, (this.extra.get(eid) ?? 0) + watts);
  }

  /** Cap a generator's supply at `watts` for this tick only (reset after every tick; lowest cap wins). */
  limitSupply(eid: number, watts: number): void {
    this.supplyCap.set(eid, Math.max(0, Math.min(watts, this.supplyCap.get(eid) ?? Infinity)));
  }

  /** A building's requested draw last power tick (W): base powerUse plus any extra. */
  draw(eid: number): number {
    return this.system.getDemand(eid) * this.system.demandMultiplier;
  }

  /** Last tick: the building is in a network and its demand (if any) was served. */
  isPowered(eid: number): boolean {
    if (!this.known.has(eid) || this.isDown(eid)) return false;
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

  /** Stored energy of a battery-type building (the Core, a Battery), 0 for others. */
  batteryCharge(eid: number): number {
    return this.system.getBatteryCharge(eid);
  }

  /** Storage capacity of a battery-type building, 0 for others (buildings hold no buffer of their own). */
  batteryCapacity(eid: number): number {
    return this.system.getBatteryCapacity(eid);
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
    const tick = this.sim.tick;
    for (const [eid, until] of this.outages) if (tick >= until || !this.known.has(eid)) this.outages.delete(eid);
    for (const eid of this.known.keys()) {
      const def = this.sim.registry.buildings.at(b.def[eid]!);
      const down = this.isDown(eid);
      const out = down || this.outages.has(eid) || this.noSky(eid, def);
      this.system.setSupply(eid, out ? 0 : Math.min(mods.getStat(def.id, 'powerSupply'), this.supplyCap.get(eid) ?? Infinity));
      this.system.setPriority(eid, this.shedPriority(def, b.priority[eid]!));
      this.system.setDemand(eid, down ? 0 : mods.getStat(def.id, 'powerUse') + (this.extra.get(eid) ?? 0));
    }
    this.extra.clear();
    this.supplyCap.clear();
    this.system.tick(dt);
  }

  getState(): PowerGridState {
    return {
      batteries: this.system.snapshotBatteries(),
      satisfaction: this.system.snapshotSatisfaction(),
      outages: [...this.outages].sort((a, b) => a[0] - b[0]),
    };
  }

  /**
   * Rebuild from the (already restored) ECS + grid, then restore stored energy. Old saves (before
   * T91) also gave battery-type buildings an unused ECS Battery buffer; it is dropped here.
   */
  setState(s: PowerGridState): void {
    this.system = new PowerSystem();
    this.terrainState = null;
    this.generation++;
    this.known.clear();
    this.extra.clear();
    this.outages.clear();
    for (const [eid, until] of s?.outages ?? []) this.outages.set(eid, until);
    this.sync();
    this.system.restoreBatteries(s?.batteries ?? {});
    this.system.restoreSatisfaction(s?.satisfaction ?? {});
    const w = this.sim.world;
    for (const eid of queryEntities(w, [Building, Battery])) removeComponent(w, eid, Battery);
  }

  private add(eid: number, def: BuildingDef, x: number, y: number, w: number, h: number): void {
    const t = this.tuning;
    const radius = def.powerRadius ?? 0;
    if (radius > 0) this.system.addNode({ id: eid, x: x + (w - 1) / 2, y: y + (h - 1) / 2, radius, footprint: { x, y, w, h } });
    const storage = def.powerStorage ?? 0;
    const priority = this.shedPriority(def, exists(this.sim.world, eid) ? store(this.sim.world, Building).priority[eid]! : POWER_PRIORITY_DEFAULT);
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
              maxRate: Math.max(t.batteryMinRate, (def.powerSupply ?? 0) * t.batteryRateFactor, storage * t.batteryCapacityRate),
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

function clampPriority(p: number): number {
  return Math.max(POWER_PRIORITY_MIN, Math.min(POWER_PRIORITY_MAX, Math.round(p)));
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
