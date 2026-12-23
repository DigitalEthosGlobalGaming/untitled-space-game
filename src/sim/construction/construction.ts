/**
 * Construction: blueprints (sites), deconstruction marks and repair targets. Drones do the work;
 * this module owns the rules and the state changes.
 *
 * - Placing a blueprint spawns a *site* entity (Position + Site + an input box requesting the
 *   build cost at `sitePriority`). Logistics delivers; a drone in reach then builds it over
 *   `buildTime` seconds. Tile defs (platform, wall, door) set a grid tile; building defs spawn a
 *   building on the grid.
 * - Cancelling a site refunds whatever was delivered as a pile.
 * - Deconstruction marks a tile or building. A drone in reach removes it and drops
 *   floor(cost × refund) as a pile on the tile it stands on. Walls/doors leave a platform;
 *   platforms leave vacuum.
 * - Platforms (T111) can be deconstructed (above) or destroyed at once ('build.destroyTile': no
 *   refund), except platforms of the starting station (`startArea`). Only a bare platform: a
 *   building or blueprint on it blocks both (remove those first). Piles on it move to the nearest
 *   platform; a drone standing on it hops to the nearest platform (DroneSystem.unstick), or is blown
 *   out as a lost drone when there is none in reach (BreachSystem). Rooms, paths,
 *   power and colliders follow the grid change like any other tile edit.
 * - A door blueprint may sit on a built wall: the wall stands until a drone builds the door, which
 *   removes the wall and refunds it like deconstruction (one job, build time + wall removal time).
 *   Cancelling the blueprint leaves the wall intact.
 * - Defs with `placement.requiresOpenSky` can't go on tiles inside an enclosed room.
 * - Damaged (not destroyed) hull tiles are repair targets. Destroyed tiles are vacuum and need a
 *   new blueprint.
 * - A blueprint can be paused ('build.setSitePaused'): it raises no material requests (deliveries
 *   on their way are called off) and drones don't build it; delivered materials and build
 *   progress stay. Storage blueprints carry settings ('build.configureSite': filter, priority)
 *   that the crate gets when it completes.
 */
import type { BuildingDef, ItemQty } from '../../content/types';
import type { CommandPayloads, CommandQueue } from '../../net/commands';
import { field, defineComponent } from '../ecs/component';
import { Building, Position } from '../ecs/components';
import type { SimContext } from '../ecs/system';
import { addComponent, exists, hasComponent, queryEntities, spawn, store } from '../ecs/world';
import { MAX_INTEGRITY, NO_BUILDING, TileKind, type TileGrid } from '../grid/tileGrid';
import {
  BOX_KINDS,
  getBox,
  inputSatisfied,
  makeBox,
  setBox,
  addCapped,
  itemIds,
  MAX_STORAGE_PRIORITY,
  MIN_STORAGE_PRIORITY,
  STORAGE_FILTER_NONE,
} from '../inventory/inventory';
import { dropPile, Pile } from '../logistics/piles';
import { nearestTile } from '../pathfinding/nearest';
import { isWalkable } from '../pathfinding/walkability';
import type { Station } from '../station/station';
import type { Sim } from '../world';

/** A blueprint under construction. Position is the footprint centre. */
export const Site = defineComponent('Site', {
  def: field.def('building'),
  tx: 'i16',
  ty: 'i16',
  /** Seconds of build work done. */
  progress: 'f32',
});

export interface ConstructionTuning {
  /** Logistics priority of a site's material request (0..10). */
  sitePriority: number;
  /** Fraction of the build cost (rounded down) dropped by deconstruction. */
  deconstructRefund: number;
  /** Deconstruction time = buildTime × this. */
  deconstructTimeFactor: number;
}

/** One target a deconstruct/unmark drag would affect (tile coords). */
export interface AreaPreview {
  kind: 'building' | 'tile' | 'site';
  /** Building or site entity (-1 for tiles). */
  eid: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export type DeconTarget = { kind: 'tile'; tile: number } | { kind: 'building'; eid: number };

export interface PlaceCheck {
  ok: boolean;
  reason?: string;
}

export interface Footprint {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Settings a blueprint hands to its building on completion (storage crates). `filter`: item id,
 * `null` = any, `STORAGE_FILTER_NONE` = nothing. `priority`: 0..10.
 */
export interface SiteSettings {
  filter?: string | null;
  priority?: number;
}

export interface ConstructionState {
  tileMarks: number[];
  buildingMarks: number[];
  /** Paused site entities (absent in older saves). */
  pausedSites?: number[];
  /** Site entity -> settings (absent in older saves). */
  siteSettings?: [number, SiteSettings][];
}

declare module '../../core/events' {
  interface SimEventMap {
    'construction.placed': { eid: number; def: string; tx: number; ty: number };
    'construction.completed': { def: string; eid: number; tx: number; ty: number; x: number; z: number };
    'construction.cancelled': { def: string; tx: number; ty: number; x: number; z: number };
    'construction.deconstructed': { def: string; x: number; z: number; refund: ItemQty[] };
    /** A platform was destroyed outright ('build.destroyTile', no refund). */
    'construction.destroyed': { def: string; tx: number; ty: number; x: number; z: number };
  }
}

declare module '../../net/commands' {
  interface CommandPayloads {
    /** Place blueprints on many tiles (drag); order-independent (chained platforms resolve). */
    'build.placeMany': { building: string; tiles: [number, number][] };
    /** Mark tiles/buildings in a rect for deconstruction (blueprints there are cancelled). */
    'build.deconstruct': { x0: number; y0: number; x1: number; y1: number };
    /** Cancel blueprints and deconstruction marks in a rect. */
    'build.cancelArea': { x0: number; y0: number; x1: number; y1: number };
    /**
     * Undo one player action: unmark exactly these building / tile marks and cancel these
     * blueprints (by origin tile + def). Anything already gone (built, removed, unmarked) is skipped.
     */
    'build.undo': {
      buildings: { eid: number; x: number; y: number }[];
      tiles: [number, number][];
      sites: { x: number; y: number; building: string }[];
    };
    /** Pause / resume a blueprint: paused sites get no deliveries and no build work (materials stay). */
    'build.setSitePaused': { site: number; paused: boolean };
    /**
     * Store settings on a storage blueprint; the crate gets them when it completes. Only the keys
     * given change (`filter: null` = any item, 'none' = nothing).
     */
    'build.configureSite': { site: number; settings: { filter?: string | null; priority?: number } };
    /** Destroy a bare platform now (T111): it becomes vacuum, nothing is refunded. */
    'build.destroyTile': { x: number; y: number };
  }
}

const TILE_KIND: Record<string, TileKind> = { floor: TileKind.Floor, wall: TileKind.Wall, door: TileKind.Door, airlock: TileKind.Airlock };

export interface ConstructionOptions {
  sim: Sim;
  station: () => Station;
  coreEid: () => number;
  tuning: ConstructionTuning;
  /** A site was paused: call off deliveries on their way to it. */
  cancelDeliveries?: (site: number) => void;
  /**
   * The starting station's footprint (tile rect): its platforms can't be deconstructed or
   * destroyed. Derived from the game config, so it needs no save data.
   */
  startArea?: Footprint;
}

export class Construction {
  readonly tuning: ConstructionTuning;
  private readonly sim: Sim;
  private readonly station: () => Station;
  private readonly coreEid: () => number;
  private readonly siteByTile = new Map<number, number>();
  private readonly tileMarks = new Set<number>();
  private readonly buildingMarks = new Set<number>();
  private readonly pausedSites = new Set<number>();
  private readonly settingsBySite = new Map<number, SiteSettings>();
  private readonly cancelDeliveries: (site: number) => void;
  private readonly startArea: Footprint | null;
  private damagedCache: { grid: TileGrid | null; version: number; tiles: number[] } = { grid: null, version: -1, tiles: [] };

  constructor(o: ConstructionOptions) {
    this.sim = o.sim;
    this.station = o.station;
    this.coreEid = o.coreEid;
    this.tuning = o.tuning;
    this.cancelDeliveries = o.cancelDeliveries ?? (() => {});
    this.startArea = o.startArea ? { ...o.startArea } : null;
  }

  /** Debug cheat ('debug.freeBuild'): what is placed is finished at once, at no cost. Not saved. */
  free = false;

  private get grid(): TileGrid {
    return this.station().grid;
  }

  // ------------------------------------------------------------------ queries

  siteAt(tile: number): number {
    return this.siteByTile.get(tile) ?? -1;
  }

  /** Site entities, sorted. */
  sites(): Uint32Array {
    return queryEntities(this.sim.world, [Site]);
  }

  siteDef(eid: number): BuildingDef {
    return this.sim.registry.buildings.at(store(this.sim.world, Site).def[eid]!);
  }

  siteFootprint(eid: number): Footprint {
    const s = store(this.sim.world, Site);
    const def = this.siteDef(eid);
    return { x: s.tx[eid]!, y: s.ty[eid]!, w: def.footprint.w, h: def.footprint.h };
  }

  isTileMarked(tile: number): boolean {
    return this.tileMarks.has(tile);
  }

  isBuildingMarked(eid: number): boolean {
    return this.buildingMarks.has(eid);
  }

  /** Every deconstruction target, deterministic order (buildings first). */
  deconTargets(): DeconTarget[] {
    const out: DeconTarget[] = [];
    for (const eid of [...this.buildingMarks].sort((a, b) => a - b)) out.push({ kind: 'building', eid });
    for (const tile of [...this.tileMarks].sort((a, b) => a - b)) out.push({ kind: 'tile', tile });
    return out;
  }

  /** A paused blueprint (no deliveries, no build work). */
  isPaused(site: number): boolean {
    return this.pausedSites.has(site);
  }

  /** Settings stored on a blueprint (a copy; empty when none). */
  siteSettings(site: number): SiteSettings {
    const s = this.settingsBySite.get(site);
    return s ? { ...s } : {};
  }

  /** Materials delivered, not paused and buildable right now (platforms need an attached neighbour). */
  siteReady(eid: number): boolean {
    if (!exists(this.sim.world, eid) || !hasComponent(this.sim.world, eid, Site)) return false;
    if (this.pausedSites.has(eid)) return false;
    const input = getBox(this.sim.world, eid, 'input');
    if (input && !inputSatisfied(input)) return false;
    const def = this.siteDef(eid);
    if (!def.tile) return true;
    const fp = this.siteFootprint(eid);
    const g = this.grid;
    return g.isBuildableFromCore(g.index(fp.x, fp.y), this.coreTile());
  }

  /** Build seconds for a site (a door over a wall also pays for removing the wall). */
  buildTime(eid: number): number {
    const extra = this.replacesWall(eid) ? (this.sim.registry.buildings.tryGet('wall')?.buildTime ?? 0) * this.tuning.deconstructTimeFactor : 0;
    return Math.max(0.1, this.siteDef(eid).buildTime + extra);
  }

  /** A door / airlock blueprint standing on a built wall (completing it replaces the wall). */
  replacesWall(eid: number): boolean {
    const kind = this.siteDef(eid).tile;
    if (kind !== 'door' && kind !== 'airlock') return false;
    const fp = this.siteFootprint(eid);
    return this.grid.kinds[this.grid.index(fp.x, fp.y)] === TileKind.Wall;
  }

  /** Footprint of a deconstruction target (tile coords). */
  targetFootprint(t: DeconTarget): Footprint | undefined {
    const g = this.grid;
    if (t.kind === 'tile') return { x: g.xOf(t.tile), y: g.yOf(t.tile), w: 1, h: 1 };
    const fp = g.getBuilding(t.eid);
    return fp ? { x: fp.x, y: fp.y, w: fp.w, h: fp.h } : undefined;
  }

  /** The def a target refunds (and whose build time scales deconstruction). */
  targetDef(t: DeconTarget): BuildingDef | undefined {
    const reg = this.sim.registry.buildings;
    if (t.kind === 'building') {
      if (!exists(this.sim.world, t.eid) || !hasComponent(this.sim.world, t.eid, Building)) return undefined;
      return reg.at(store(this.sim.world, Building).def[t.eid]!);
    }
    const k = this.grid.kinds[t.tile];
    if (k === TileKind.Floor) return reg.tryGet('platform');
    if (k === TileKind.Wall) return reg.tryGet('wall');
    if (k === TileKind.Door) return reg.tryGet('door');
    if (k === TileKind.Airlock) return reg.tryGet('airlock');
    return undefined;
  }

  deconTime(t: DeconTarget): number {
    return Math.max(0.1, (this.targetDef(t)?.buildTime ?? 1) * this.tuning.deconstructTimeFactor);
  }

  /** A mark that still points at something removable. */
  isTargetValid(t: DeconTarget): boolean {
    if (t.kind === 'building') return this.buildingMarks.has(t.eid) && this.targetDef(t) !== undefined;
    return this.tileMarks.has(t.tile) && this.canDeconstructTile(t.tile);
  }

  /** Damaged-but-standing hull tiles (cached per grid version). */
  damagedTiles(): readonly number[] {
    const g = this.grid;
    const c = this.damagedCache;
    if (c.grid === g && c.version === g.version) return c.tiles;
    const tiles: number[] = [];
    for (let i = 0; i < g.size; i++) {
      const max = MAX_INTEGRITY[g.kinds[i] as TileKind];
      if (max > 0 && g.integrity[i] < max && !this.tileMarks.has(i)) tiles.push(i);
    }
    this.damagedCache = { grid: g, version: g.version, tiles };
    return tiles;
  }

  coreTile(): number {
    const fp = this.grid.getBuilding(this.coreEid());
    return fp ? this.grid.index(fp.x, fp.y) : -1;
  }

  // ------------------------------------------------------------------ placement

  canPlace(defId: string, tx: number, ty: number, pending?: ReadonlySet<number>): PlaceCheck {
    const def = this.sim.registry.buildings.tryGet(defId);
    const fail = (reason: string): PlaceCheck => ({ ok: false, reason });
    if (!def) return fail('unknown');
    if (def.unbuildable) return fail('not buildable');
    if (!this.sim.isBuildingUnlocked(defId)) return fail('locked');
    const g = this.grid;
    const { w, h } = def.footprint;
    for (let y = ty; y < ty + h; y++)
      for (let x = tx; x < tx + w; x++) {
        if (!g.inBounds(x, y)) return fail('out of bounds');
        const i = g.index(x, y);
        if (this.siteByTile.has(i)) return fail('blueprint already here');
        if (g.buildingAt[i] !== NO_BUILDING) return fail('occupied');
        if (this.tileMarks.has(i)) return fail('marked for deconstruction');
      }
    const core = this.coreTile();
    if (core < 0) return fail('no core');
    const i = g.index(tx, ty);
    if (def.tile) {
      const k = g.kinds[i];
      if (def.tile === 'floor' && k !== TileKind.Vacuum) return fail('needs open space');
      const overWall = (def.tile === 'door' || def.tile === 'airlock') && k === TileKind.Wall;
      if (def.tile !== 'floor' && !overWall && k !== TileKind.Vacuum && k !== TileKind.Floor) return fail('needs platform or space');
      if (!g.isBuildableFromCore(i, core) && !this.touchesPending(i, pending)) return fail('must connect to the station');
      return { ok: true };
    }
    const mask = g.structureMask(core);
    for (let y = ty; y < ty + h; y++)
      for (let x = tx; x < tx + w; x++) {
        const j = g.index(x, y);
        if (g.kinds[j] !== TileKind.Floor) return fail('needs platform');
        if (mask[j] !== 1) return fail('must connect to the station');
      }
    if (def.placement?.requiresOpenSky) {
      const sky = g.openSkyMask();
      for (let y = ty; y < ty + h; y++) for (let x = tx; x < tx + w; x++) if (sky[g.index(x, y)] !== 1) return fail('needs open sky');
    }
    return { ok: true };
  }

  /** 4-neighbour of `i` is a pending tile blueprint (lets drag-placed lines chain outward). */
  private touchesPending(i: number, pending?: ReadonlySet<number>): boolean {
    const g = this.grid;
    const x = g.xOf(i);
    const y = g.yOf(i);
    for (const [nx, ny] of [
      [x + 1, y],
      [x - 1, y],
      [x, y + 1],
      [x, y - 1],
    ] as const) {
      if (!g.inBounds(nx, ny)) continue;
      const n = g.index(nx, ny);
      if (pending?.has(n)) return true;
      const s = this.siteByTile.get(n);
      if (s !== undefined && this.siteDef(s).tile) return true;
    }
    return false;
  }

  /** Create a blueprint. Returns an error string, or undefined on success. */
  place(defId: string, tx: number, ty: number): string | undefined {
    const check = this.canPlace(defId, tx, ty);
    if (!check.ok) return check.reason ?? 'invalid';
    this.finishFree([this.createSite(defId, tx, ty)]);
    return undefined;
  }

  /** Place many (order-independent). Returns how many were placed. */
  placeMany(defId: string, tiles: readonly (readonly [number, number])[]): number {
    let left = tiles.slice();
    const sites: number[] = [];
    for (;;) {
      const next: (readonly [number, number])[] = [];
      for (const [x, y] of left) {
        if (this.canPlace(defId, x, y).ok) {
          sites.push(this.createSite(defId, x, y));
        } else next.push([x, y]);
      }
      if (next.length === left.length) break;
      left = next;
    }
    this.finishFree(sites);
    return sites.length;
  }

  /** Free building: fill and finish these sites. One that can't stand yet (no neighbour) stays a filled blueprint. */
  private finishFree(sites: readonly number[]): void {
    if (!this.free) return;
    for (const eid of sites) {
      const input = getBox(this.sim.world, eid, 'input');
      if (input) for (const [item, qty] of Object.entries(input.caps ?? {})) input.items[item] = qty;
    }
    // Platforms may lean on one another, in any order.
    let left = sites;
    for (;;) {
      const next = left.filter((eid) => !this.completeSite(eid) && exists(this.sim.world, eid));
      if (next.length === 0 || next.length === left.length) return;
      left = next;
    }
  }

  private createSite(defId: string, tx: number, ty: number): number {
    const def = this.sim.registry.buildings.get(defId);
    const st = this.station();
    const w = this.sim.world;
    const eid = spawn(w);
    const { w: fw, h: fh } = def.footprint;
    addComponent(w, eid, Position, { x: st.originX + tx + fw / 2, y: st.originZ + ty + fh / 2 });
    addComponent(w, eid, Site, { def: defId, tx, ty, progress: 0 });
    const caps: Record<string, number> = {};
    for (const c of def.buildCost) caps[c.item] = (caps[c.item] ?? 0) + c.qty;
    setBox(w, eid, 'input', makeBox({ caps, priority: this.tuning.sitePriority }));
    for (let y = ty; y < ty + fh; y++) for (let x = tx; x < tx + fw; x++) this.siteByTile.set(this.grid.index(x, y), eid);
    this.sim.events.emit('construction.placed', { eid, def: defId, tx, ty });
    return eid;
  }

  /** Cancel the blueprint covering a tile (refunding delivered items), else unmark it. */
  cancelAt(tx: number, ty: number): boolean {
    const g = this.grid;
    if (!g.inBounds(tx, ty)) return false;
    const i = g.index(tx, ty);
    const site = this.siteByTile.get(i);
    if (site !== undefined) {
      this.cancelSite(site);
      return true;
    }
    if (this.tileMarks.delete(i)) return true;
    const b = g.buildingAt[i];
    return b !== NO_BUILDING && this.buildingMarks.delete(b);
  }

  cancelSite(eid: number): void {
    const w = this.sim.world;
    if (!hasComponent(w, eid, Site)) return;
    const fp = this.siteFootprint(eid);
    const def = this.siteDef(eid);
    const input = getBox(w, eid, 'input');
    const refund = input ? itemIds(input.items).map((item) => ({ item, qty: input.items[item]! })) : [];
    const st = this.station();
    this.sim.despawn(eid);
    this.dropNear(this.grid.index(fp.x, fp.y), refund);
    this.sim.events.emit('construction.cancelled', {
      def: def.id,
      tx: fp.x,
      ty: fp.y,
      x: st.originX + fp.x + fp.w / 2,
      z: st.originZ + fp.y + fp.h / 2,
    });
  }

  /** Mark tiles/buildings in a rect. Blueprints in it are cancelled. Returns targets marked. */
  markArea(x0: number, y0: number, x1: number, y1: number): number {
    const g = this.grid;
    let n = 0;
    const core = this.coreEid();
    for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++)
      for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) {
        if (!g.inBounds(x, y)) continue;
        const i = g.index(x, y);
        const site = this.siteByTile.get(i);
        if (site !== undefined) {
          this.cancelSite(site);
          continue;
        }
        const b = g.buildingAt[i];
        if (b !== NO_BUILDING) {
          if (b === core || this.buildingMarks.has(b)) continue;
          const def = this.targetDef({ kind: 'building', eid: b });
          if (!def || def.unbuildable) continue;
          this.buildingMarks.add(b);
          n++;
          continue;
        }
        if (!this.tileMarks.has(i) && this.canDeconstructTile(i)) {
          this.tileMarks.add(i);
          n++;
        }
      }
    return n;
  }

  /**
   * Read-only preview of a deconstruct drag: footprints a 'build.deconstruct' over the rect would
   * mark (or blueprints it would cancel), or with `unmark` what 'build.cancelArea' would clear.
   * One entry per target (multi-tile buildings once).
   */
  previewArea(x0: number, y0: number, x1: number, y1: number, unmark = false): AreaPreview[] {
    const g = this.grid;
    const out: AreaPreview[] = [];
    const seen = new Set<number>();
    const core = this.coreEid();
    for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++)
      for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) {
        if (!g.inBounds(x, y)) continue;
        const i = g.index(x, y);
        const site = this.siteByTile.get(i);
        if (site !== undefined) {
          if (!seen.has(site)) out.push({ kind: 'site', eid: site, ...this.siteFootprint(site) });
          seen.add(site);
          continue;
        }
        const b = g.buildingAt[i]!;
        if (b !== NO_BUILDING) {
          if (!seen.has(b)) {
            seen.add(b);
            const def = this.targetDef({ kind: 'building', eid: b });
            const marked = this.buildingMarks.has(b);
            const hit = unmark ? marked : !marked && b !== core && !!def && !def.unbuildable;
            const fp = g.getBuilding(b);
            if (hit && fp) out.push({ kind: 'building', eid: b, x: fp.x, y: fp.y, w: fp.w, h: fp.h });
          }
          // Marking never targets the tile under a building; unmarking clears a stale tile mark.
          if (unmark && this.tileMarks.has(i)) out.push({ kind: 'tile', eid: -1, x, y, w: 1, h: 1 });
          continue;
        }
        const tileOk = unmark ? this.tileMarks.has(i) : !this.tileMarks.has(i) && this.canDeconstructTile(i);
        if (tileOk) out.push({ kind: 'tile', eid: -1, x, y, w: 1, h: 1 });
      }
    return out;
  }

  /** Apply a 'build.undo'. Returns how many marks / blueprints it removed. */
  undo(d: CommandPayloads['build.undo']): number {
    const g = this.grid;
    let n = 0;
    for (const b of d.buildings) {
      // The eid must still be the building on that tile (guards against a recycled entity id).
      if (!g.inBounds(b.x, b.y) || g.buildingAt[g.index(b.x, b.y)] !== b.eid) continue;
      if (this.buildingMarks.delete(b.eid)) n++;
    }
    for (const [x, y] of d.tiles) if (g.inBounds(x, y) && this.tileMarks.delete(g.index(x, y))) n++;
    for (const s of d.sites) {
      if (!g.inBounds(s.x, s.y)) continue;
      const site = this.siteByTile.get(g.index(s.x, s.y));
      if (site === undefined) continue;
      const fp = this.siteFootprint(site);
      if (fp.x !== s.x || fp.y !== s.y || this.siteDef(site).id !== s.building) continue;
      this.cancelSite(site);
      n++;
    }
    return n;
  }

  cancelArea(x0: number, y0: number, x1: number, y1: number): number {
    let n = 0;
    for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++)
      for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) if (this.cancelAt(x, y)) n++;
    return n;
  }

  private canDeconstructTile(i: number): boolean {
    const g = this.grid;
    const k = g.kinds[i];
    if (k === TileKind.Wall || k === TileKind.Door) return true;
    return this.platformRemovable(i) === undefined;
  }

  /** Is this tile part of the starting station (its platforms are permanent)? */
  isStartTile(i: number): boolean {
    const a = this.startArea;
    if (!a) return false;
    const g = this.grid;
    const x = g.xOf(i);
    const y = g.yOf(i);
    return x >= a.x && y >= a.y && x < a.x + a.w && y < a.y + a.h;
  }

  /** Why a platform can't be deconstructed / destroyed, or undefined if it can. */
  platformRemovable(i: number): string | undefined {
    const g = this.grid;
    if (i < 0 || i >= g.size || g.kinds[i] !== TileKind.Floor) return 'not a platform';
    if (this.isStartTile(i)) return 'part of the starting station';
    if (g.buildingAt[i] !== NO_BUILDING) return 'a building stands on it';
    if (this.siteByTile.has(i)) return 'a blueprint is on it';
    return undefined;
  }

  /** Destroy a bare platform now (no refund). Returns an error string, or undefined. */
  destroyPlatform(x: number, y: number): string | undefined {
    const g = this.grid;
    if (!g.inBounds(x, y)) return 'out of bounds';
    const i = g.index(x, y);
    const why = this.platformRemovable(i);
    if (why) return why;
    this.tileMarks.delete(i);
    g.setKind(i, TileKind.Vacuum);
    this.relocatePiles({ x, y, w: 1, h: 1 });
    const st = this.station();
    this.sim.events.emit('construction.destroyed', { def: 'platform', tx: x, ty: y, x: st.tileCenterX(x), z: st.tileCenterZ(y) });
    return undefined;
  }

  // ------------------------------------------------------------------ completion (called by drones)

  /** Finish a site: consume materials, set the tile or spawn the building. */
  completeSite(eid: number): boolean {
    if (!this.siteReady(eid)) return false;
    const def = this.siteDef(eid);
    const fp = this.siteFootprint(eid);
    const g = this.grid;
    const st = this.station();
    const i = g.index(fp.x, fp.y);
    const replacedWall = this.replacesWall(eid);
    const settings = this.settingsBySite.get(eid);
    this.sim.despawn(eid);
    let building = -1;
    if (def.tile) {
      g.setKind(i, TILE_KIND[def.tile]!);
      // A door built over a wall: the wall comes out as if deconstructed.
      if (replacedWall) {
        const wall = this.sim.registry.buildings.tryGet('wall');
        if (wall) this.dropNear(i, this.refundOf(wall));
      }
    } else {
      // Re-check the ground (the site held the tiles, but the hull can change under it).
      for (let y = fp.y; y < fp.y + fp.h; y++)
        for (let x = fp.x; x < fp.x + fp.w; x++) {
          const j = g.index(x, y);
          if (g.kinds[j] !== TileKind.Floor || g.buildingAt[j] !== NO_BUILDING) {
            this.dropNear(i, def.buildCost);
            return false;
          }
        }
      building = this.sim.spawn('building', def.id, st.originX + fp.x + fp.w / 2, st.originZ + fp.y + fp.h / 2);
      g.placeBuilding(building, fp.x, fp.y, fp.w, fp.h, def.solid ?? true);
      if (settings) this.applySettings(building, settings);
    }
    this.relocatePiles(fp);
    this.sim.events.emit('construction.completed', {
      def: def.id,
      eid: building,
      tx: fp.x,
      ty: fp.y,
      x: st.originX + fp.x + fp.w / 2,
      z: st.originZ + fp.y + fp.h / 2,
    });
    return true;
  }

  /** A finished building takes its blueprint's settings (storage filter / priority). */
  private applySettings(building: number, settings: SiteSettings): void {
    const box = getBox(this.sim.world, building, 'storage');
    if (!box) return;
    if (settings.filter !== undefined) box.filter = settings.filter;
    if (settings.priority !== undefined) box.priority = settings.priority;
  }

  /** Pause / resume a blueprint. Returns an error string, or undefined. */
  setSitePaused(site: number, paused: boolean): string | undefined {
    if (!exists(this.sim.world, site) || !hasComponent(this.sim.world, site, Site)) return 'not a blueprint';
    if (!paused) {
      this.pausedSites.delete(site);
      return undefined;
    }
    if (this.pausedSites.has(site)) return undefined;
    this.pausedSites.add(site);
    this.cancelDeliveries(site);
    return undefined;
  }

  /** Merge settings into a storage blueprint. Returns an error string, or undefined. */
  configureSite(site: number, settings: SiteSettings): string | undefined {
    if (!exists(this.sim.world, site) || !hasComponent(this.sim.world, site, Site)) return 'not a blueprint';
    if (!this.siteDef(site).behaviours.includes('storage')) return 'not a storage blueprint';
    if (!settings || typeof settings !== 'object') return 'bad settings';
    const next: SiteSettings = { ...this.settingsBySite.get(site) };
    const f = settings.filter;
    if (f !== undefined) {
      if (f !== null && f !== STORAGE_FILTER_NONE && !this.sim.registry.items.has(f)) return `unknown item '${f}'`;
      next.filter = f;
    }
    if (settings.priority !== undefined) {
      if (typeof settings.priority !== 'number' || !Number.isFinite(settings.priority)) return 'bad priority';
      next.priority = Math.max(MIN_STORAGE_PRIORITY, Math.min(MAX_STORAGE_PRIORITY, Math.round(settings.priority)));
    }
    this.settingsBySite.set(site, next);
    return undefined;
  }

  /** Remove a marked target and drop the refund (plus any contents) on `dropTile`. */
  completeDeconstruct(t: DeconTarget, dropTile: number): boolean {
    if (!this.isTargetValid(t)) return false;
    const def = this.targetDef(t)!;
    const fp = this.targetFootprint(t)!;
    const g = this.grid;
    const st = this.station();
    const refund = this.refundOf(def);
    const drop = refund.map((r) => ({ ...r }));
    if (t.kind === 'building') {
      const w = this.sim.world;
      for (const kind of BOX_KINDS) {
        const box = getBox(w, t.eid, kind);
        if (box) for (const item of itemIds(box.items)) drop.push({ item, qty: box.items[item]! });
      }
      g.removeBuilding(t.eid);
      this.sim.despawn(t.eid);
    } else {
      this.tileMarks.delete(t.tile);
      g.setKind(t.tile, g.kinds[t.tile] === TileKind.Floor ? TileKind.Vacuum : TileKind.Floor);
      this.relocatePiles(fp);
    }
    this.dropNear(dropTile, drop);
    this.sim.events.emit('construction.deconstructed', {
      def: def.id,
      x: st.originX + fp.x + fp.w / 2,
      z: st.originZ + fp.y + fp.h / 2,
      refund,
    });
    return true;
  }

  /** What deconstructing a def gives back: floor(cost × refund). */
  refundOf(def: BuildingDef): ItemQty[] {
    const refund: ItemQty[] = [];
    for (const c of def.buildCost) {
      const qty = Math.floor(c.qty * this.tuning.deconstructRefund);
      if (qty > 0) refund.push({ item: c.item, qty });
    }
    return refund;
  }

  // ------------------------------------------------------------------ piles

  /** Drop items on the nearest walkable floor tile to `tile` (or into the Core if none). */
  dropNear(tile: number, items: readonly ItemQty[]): void {
    if (items.length === 0) return;
    const g = this.grid;
    const at = nearestTile(g, tile, 6, (i) => g.kinds[i] === TileKind.Floor && isWalkable(g, i, 0));
    if (at >= 0) {
      const st = this.station();
      dropPile(this.sim, at, st.tileCenterX(g.xOf(at)), st.tileCenterZ(g.yOf(at)), items);
      return;
    }
    const core = getBox(this.sim.world, this.coreEid(), 'output');
    if (core) for (const i of items) addCapped(core, i.item, i.qty);
  }

  /** Piles on tiles that are no longer walkable floor move to the nearest one. */
  relocatePiles(fp: Footprint): void {
    const w = this.sim.world;
    const g = this.grid;
    const p = store(w, Pile);
    for (const eid of queryEntities(w, [Pile])) {
      const tile = p.tile[eid]!;
      const x = g.xOf(tile);
      const y = g.yOf(tile);
      if (x < fp.x || y < fp.y || x >= fp.x + fp.w || y >= fp.y + fp.h) continue;
      if (g.kinds[tile] === TileKind.Floor && isWalkable(g, tile, 0)) continue;
      const box = getBox(w, eid, 'output');
      const items = box ? itemIds(box.items).map((item) => ({ item, qty: box.items[item]! })) : [];
      this.sim.despawn(eid);
      this.dropNear(tile, items);
    }
  }

  // ------------------------------------------------------------------ lifecycle

  /** Despawn hook: forget index entries and marks for the entity. */
  onEntityRemoved(eid: number): void {
    this.buildingMarks.delete(eid);
    this.pausedSites.delete(eid);
    this.settingsBySite.delete(eid);
    if (!hasComponent(this.sim.world, eid, Site)) return;
    for (const [tile, s] of this.siteByTile) if (s === eid) this.siteByTile.delete(tile);
  }

  /** Per tick: drop marks whose target vanished (e.g. a marked wall destroyed by debris). */
  update(_ctx: SimContext): void {
    for (const tile of this.tileMarks) if (!this.canDeconstructTile(tile)) this.tileMarks.delete(tile);
  }

  registerCommands(c: CommandQueue<SimContext>): void {
    c.register(
      'build.place',
      (d) => this.place(d.building, d.x, d.y),
      { replace: true },
    );
    c.register('build.placeMany', (d) => {
      const def = this.sim.registry.buildings.tryGet(d.building);
      if (!def) return `unknown building '${d.building}'`;
      if (d.tiles.length > 4096) return 'too many tiles';
      if (this.placeMany(d.building, d.tiles) === 0) {
        const [x, y] = d.tiles[0] ?? [0, 0];
        return this.canPlace(d.building, x, y).reason ?? 'nothing placed';
      }
    });
    c.register('build.cancel', (d) => (this.cancelAt(d.x, d.y) ? undefined : 'nothing to cancel'), { replace: true });
    c.register('build.cancelArea', (d) => {
      this.cancelArea(d.x0, d.y0, d.x1, d.y1);
    });
    c.register('build.undo', (d) => {
      if (d.buildings.length + d.tiles.length + d.sites.length > 8192) return 'too many targets';
      this.undo(d);
    });
    c.register('build.deconstruct', (d) => {
      this.markArea(d.x0, d.y0, d.x1, d.y1);
    });
    c.register('build.setSitePaused', (d) => this.setSitePaused(d.site, !!d.paused));
    c.register('build.configureSite', (d) => this.configureSite(d.site, d.settings));
    c.register('build.destroyTile', (d) => this.destroyPlatform(d.x, d.y));
  }

  getState(): ConstructionState {
    return {
      tileMarks: [...this.tileMarks].sort((a, b) => a - b),
      buildingMarks: [...this.buildingMarks].sort((a, b) => a - b),
      pausedSites: [...this.pausedSites].sort((a, b) => a - b),
      siteSettings: [...this.settingsBySite].sort((a, b) => a[0] - b[0]).map(([eid, st]) => [eid, { ...st }]),
    };
  }

  /** Called after the ECS and the station are restored. */
  setState(s: ConstructionState): void {
    this.tileMarks.clear();
    this.buildingMarks.clear();
    for (const t of s.tileMarks) this.tileMarks.add(t);
    for (const b of s.buildingMarks) this.buildingMarks.add(b);
    this.siteByTile.clear();
    const sites = new Set<number>();
    for (const eid of this.sites()) {
      sites.add(eid);
      const fp = this.siteFootprint(eid);
      for (let y = fp.y; y < fp.y + fp.h; y++) for (let x = fp.x; x < fp.x + fp.w; x++) this.siteByTile.set(this.grid.index(x, y), eid);
    }
    this.pausedSites.clear();
    for (const p of s.pausedSites ?? []) if (sites.has(p)) this.pausedSites.add(p);
    this.settingsBySite.clear();
    for (const [eid, st] of s.siteSettings ?? []) if (sites.has(eid)) this.settingsBySite.set(eid, { ...st });
    this.damagedCache = { grid: null, version: -1, tiles: [] };
  }
}
