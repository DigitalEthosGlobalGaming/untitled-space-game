/**
 * Ground drones: little robots that walk on platform tiles (through doors and through each
 * other), haul logistics jobs, build blueprints, repair damaged hull, deconstruct, and recharge
 * at entities tagged `charger` (the Core has 3 slots).
 *
 * Structure (see .claude/skills/game-ai + ai-behavior-trees-utility-ai):
 * - **Choice** (`think`, time-sliced through the ThinkScheduler): utility scoring across
 *   categories (recharge, repair, build, deconstruct, haul, top-up); each category's nearest
 *   valid, unclaimed, reachable target is scored `weight × distance falloff`.
 * - **Execution** (`update`, every tick): one small state machine per task kind
 *   (go -> work -> done), movement along A* paths requested through the PathRequestQueue,
 *   battery drain, charging.
 *
 * Everything a drone knows lives in its Drone component's `mind` (saved with the ECS); pending
 * path requests and fabrication orders are saved in the 'drones' section.
 */
import { atan2, hypot } from '../../core/dmath';
import type { BehaviourModule } from '../../content/behaviours';
import type { RobotDef } from '../../content/types';
import { doorActsAsAirlock } from '../atmosphere/autoAirlock';
import { Battery, Building, Position } from '../ecs/components';
import type { SimContext } from '../ecs/system';
import { addComponent, exists, hasComponent, queryEntities, store } from '../ecs/world';
import { MAX_INTEGRITY, TileKind, type TileGrid } from '../grid/tileGrid';
import type { Construction, DeconTarget, Footprint } from '../construction/construction';
import { Site } from '../construction/construction';
import {
  available,
  bump,
  capOf,
  getBox,
  Inventory,
  inputNeed,
  inputSatisfied,
  itemIds,
  type ItemBox,
} from '../inventory/inventory';
import type { Logistics } from '../logistics/logistics';
import { Pile } from '../logistics/piles';
import { nearestTile } from '../pathfinding/nearest';
import { Pathfinder } from '../pathfinding/pathfinder';
import { PathRequestQueue, type PathRequest, type PathResponse } from '../pathfinding/requestQueue';
import type { PowerGrid } from '../power/powerGrid';
import type { Station } from '../station/station';
import type { Sim } from '../world';
import { Drone, newMind, type DroneActivity, type DroneMind, type DroneTask } from './drone';
import type { DroneTuning } from './tuning';
import { utilityScore } from './utility';
import type { FireSystem } from '../fire/fire';

declare module '../../core/events' {
  interface SimEventMap {
    'drone.fabricated': { eid: number; x: number; z: number };
    'drone.pickup': { eid: number; item: string; qty: number; x: number; z: number };
    'drone.dropoff': { eid: number; item: string; qty: number; x: number; z: number; to: number };
    /** The player scrapped a drone ('drone.destroy'): x, z = where it stood (puff + sound). */
    'drone.destroyed': { eid: number; x: number; z: number };
    /** A drone stepped into an airlock and waits `seconds` while it cycles (tile = the airlock tile). */
    'airlock.cycle': { drone: number; tile: number; x: number; z: number; seconds: number };
  }
}

declare module '../../net/commands' {
  interface CommandPayloads {
    /** Queue a drone at the Core (materials are requested through logistics). */
    'core.buildDrone': Record<string, never>;
    /** Cancel the newest queued drone (delivered materials return to the Core). */
    'core.cancelDrone': Record<string, never>;
    /** Scrap a drone at once, no refund: its job is released and any cargo is dropped where it stood. */
    'drone.destroy': { drone: number };
  }
}

export interface DronesState {
  paths: PathRequest[];
  orders: number;
}

export interface DroneSystemOptions {
  sim: Sim;
  station: () => Station;
  logistics: Logistics;
  construction: Construction;
  power: PowerGrid;
  fire: FireSystem;
  coreEid: () => number;
  tuning: DroneTuning;
  /** Other items the Core's input requests on top of drone orders (e.g. the active research). */
  coreRequests?: () => Readonly<Record<string, number>>;
}

export const THINK_KIND = 'drone';

type Stand = { goal: number } | null;

/**
 * What a blueprint is doing, for the UI:
 * - `building`: materials in, attached; a drone builds it when free.
 * - `waitingMaterials`: reachable, materials still on their way.
 * - `waitingConnection`: materials in, but it attaches to a blueprint not built yet.
 * - `unreachable`: no drone can stand in reach of it (now or once the blueprints it chains from
 *   are built), so materials can't be delivered and it can't be built.
 * - `paused`: the player paused it ('build.setSitePaused'): no deliveries, no build work.
 */
export type SiteStatus = 'building' | 'waitingMaterials' | 'waitingConnection' | 'unreachable' | 'paused';

interface Candidate {
  score: number;
  start: () => void;
}

/** Hauling and charging need contact: the next tile, diagonals included, whatever the arms' reach. */
export const CONTACT_REACH = 1;

export class DroneSystem {
  readonly tuning: DroneTuning;
  /** Queued drone fabrications at the Core. */
  orders = 0;
  private readonly sim: Sim;
  private readonly station: () => Station;
  private readonly logistics: Logistics;
  private readonly construction: Construction;
  private readonly power: PowerGrid;
  private readonly fire: FireSystem;
  private readonly coreEid: () => number;
  private readonly coreRequests: () => Readonly<Record<string, number>>;
  private pf: Pathfinder | null = null;
  private queue: PathRequestQueue | null = null;
  /** Charger eid -> drones charging there this tick. */
  private readonly charging = new Map<number, number>();
  private dt = 0.05;
  /** reachInfo() cache (derived, not saved). */
  private reachCache: { grid: TileGrid; tick: number; version: number; sites: number; comps: Set<number>; pending: Set<number> } | null = null;

  constructor(o: DroneSystemOptions) {
    this.sim = o.sim;
    this.station = o.station;
    this.logistics = o.logistics;
    this.construction = o.construction;
    this.power = o.power;
    this.fire = o.fire;
    this.coreEid = o.coreEid;
    this.tuning = o.tuning;
    this.coreRequests = o.coreRequests ?? (() => ({}));
  }

  /** The 'drone' behaviour module (install before the Sim is created). */
  static behaviour(get: () => DroneSystem): BehaviourModule {
    return {
      id: 'drone',
      components: [Drone],
      think: { [THINK_KIND]: (id) => get().think(id) },
      attach: (ctx, eid) => get().onSpawn(ctx, eid),
      detach: (_ctx, eid) => get().onDespawn(eid),
    };
  }

  // ------------------------------------------------------------------ queries

  private get grid(): TileGrid {
    return this.station().grid;
  }

  get robot(): RobotDef {
    return this.sim.registry.robots.get(this.tuning.robot);
  }

  stat(name: string): number {
    return this.sim.modifiers.getStat(this.tuning.robot, name);
  }

  get reach(): number {
    return Math.max(0, Math.floor(this.stat('reach')));
  }

  /** Drone entities, sorted. */
  drones(): Uint32Array {
    return queryEntities(this.sim.world, [Drone, Position]);
  }

  mind(eid: number): DroneMind | undefined {
    if (!hasComponent(this.sim.world, eid, Drone)) return undefined;
    return store(this.sim.world, Drone).mind[eid];
  }

  battery01(eid: number): number {
    const b = store(this.sim.world, Battery);
    const cap = b.capacity[eid] ?? 0;
    return cap > 0 ? (b.charge[eid] ?? 0) / cap : 0;
  }

  tileOf(eid: number): number {
    const pos = store(this.sim.world, Position);
    const st = this.station();
    const tx = st.worldToTileX(pos.x[eid]!);
    const ty = st.worldToTileY(pos.y[eid]!);
    return this.grid.inBounds(tx, ty) ? this.grid.index(tx, ty) : -1;
  }

  /** Built entities tagged `charger`. */
  chargers(): number[] {
    const w = this.sim.world;
    const b = store(w, Building);
    const out: number[] = [];
    for (const eid of queryEntities(w, [Building])) {
      if (this.sim.registry.buildings.at(b.def[eid]!).tags.includes('charger') && this.grid.getBuilding(eid)) out.push(eid);
    }
    return out;
  }

  chargerSlots(charger: number): number {
    const def = this.sim.registry.buildings.at(store(this.sim.world, Building).def[charger]!);
    return Math.max(0, Math.floor(this.sim.modifiers.getStat(def.id, 'chargerSlots')));
  }

  /** Drones charging at / heading for a charger. */
  chargerUse(charger: number): { slots: number; charging: number; queued: number } {
    let charging = 0;
    let queued = 0;
    for (const eid of this.drones()) {
      const t = this.mind(eid)?.task;
      if (t?.kind !== 'recharge' || t.charger !== charger) continue;
      if (t.phase === 'charge') charging++;
      else queued++;
    }
    return { slots: this.chargerSlots(charger), charging, queued };
  }

  // ------------------------------------------------------------------ lifecycle

  onSpawn(ctx: SimContext, eid: number): void {
    const pos = store(ctx.world, Position);
    addComponent(ctx.world, eid, Drone, { prevX: pos.x[eid]!, prevY: pos.y[eid]!, mind: newMind() });
    ctx.think.setInterval(THINK_KIND, eid, this.tuning.thinkIntervalTicks, ctx.tick);
    ctx.think.request(THINK_KIND, eid);
  }

  /** Behaviour detach: drop carried items as a pile; forget pending work. */
  onDespawn(eid: number): void {
    const m = this.mind(eid);
    if (m?.carry && m.carry.qty > 0) {
      const tile = this.tileOf(eid);
      if (tile >= 0) this.construction.dropNear(tile, [{ ...m.carry }]);
      m.carry = null;
    }
    if (m?.task?.kind === 'haul') this.logistics.cancel(m.task.job);
    this.queue?.cancel(eid);
    this.sim.think.cancel(THINK_KIND, eid);
  }

  /** Despawn hook for any entity: drones working on it drop the task. */
  onEntityRemoved(eid: number): void {
    if (hasComponent(this.sim.world, eid, Drone)) return;
    for (const d of this.drones()) {
      const m = this.mind(d);
      const t = m?.task;
      if (!m || !t) continue;
      const hit =
        (t.kind === 'build' && t.site === eid) ||
        (t.kind === 'recharge' && t.charger === eid) ||
        (t.kind === 'deconstruct' && t.target.kind === 'building' && t.target.eid === eid);
      if (hit) this.endTask(d, m);
    }
  }

  // ------------------------------------------------------------------ pathing

  private ensurePathing(): void {
    const grid = this.grid;
    if (this.pf?.grid === grid) return;
    const pending = this.queue?.getState() ?? [];
    this.pf = new Pathfinder(grid, { airlockCost: this.airlockStat('pathCost') });
    this.queue = new PathRequestQueue(this.pf, { maxPerTick: this.tuning.pathRequestsPerTick, cached: false });
    this.queue.setState(pending);
  }

  /** A stat of the airlock def (0 if content has none): cycleTime (s), pathCost (tiles). */
  airlockStat(stat: string): number {
    return this.sim.registry.buildings.has('airlock') ? Math.max(0, this.sim.modifiers.getStat('airlock', stat)) : 0;
  }

  /** The drones' pathfinder (rebuilt when the station grid is replaced). */
  get pathfinder(): Pathfinder {
    this.ensurePathing();
    return this.pf!;
  }

  private walk(): Uint8Array {
    this.ensurePathing();
    return this.pf!.walk.get(0);
  }

  /**
   * Best walkable tile within `r` (default: the arms' reach; Chebyshev, so diagonals count) of a footprint, nearest to
   * `from` and in the same walkable component. -1 if none.
   */
  standTile(fp: Footprint, from: number, excludeFootprint = true, r = this.reach): number {
    this.ensurePathing();
    const pf = this.pf!;
    pf.sync();
    const walk = pf.walk.get(0);
    const g = this.grid;
    const fx = from >= 0 ? g.xOf(from) : 0;
    const fy = from >= 0 ? g.yOf(from) : 0;
    let best = -1;
    let bestD = Infinity;
    for (let y = fp.y - r; y < fp.y + fp.h + r; y++)
      for (let x = fp.x - r; x < fp.x + fp.w + r; x++) {
        if (!g.inBounds(x, y)) continue;
        const i = g.index(x, y);
        if (walk[i] !== 1) continue;
        if (excludeFootprint && x >= fp.x && y >= fp.y && x < fp.x + fp.w && y < fp.y + fp.h) continue;
        const dx = Math.abs(x - fx);
        const dy = Math.abs(y - fy);
        const d = dx + dy + (Math.SQRT2 - 2) * Math.min(dx, dy);
        if (d >= bestD) continue;
        if (from >= 0 && i !== from && !pf.mayConnect(from, i, 0)) continue;
        best = i;
        bestD = d;
      }
    return best;
  }

  /** Chebyshev distance from a tile to a footprint. */
  private reachDist(tile: number, fp: Footprint): number {
    const g = this.grid;
    const x = g.xOf(tile);
    const y = g.yOf(tile);
    const dx = x < fp.x ? fp.x - x : x >= fp.x + fp.w ? x - (fp.x + fp.w - 1) : 0;
    const dy = y < fp.y ? fp.y - y : y >= fp.y + fp.h ? y - (fp.y + fp.h - 1) : 0;
    return Math.max(dx, dy);
  }

  footprintOf(eid: number): Footprint | undefined {
    const w = this.sim.world;
    if (eid < 0 || !exists(w, eid)) return undefined;
    if (hasComponent(w, eid, Site)) return this.construction.siteFootprint(eid);
    const g = this.grid;
    if (hasComponent(w, eid, Pile)) {
      const t = store(w, Pile).tile[eid]!;
      return { x: g.xOf(t), y: g.yOf(t), w: 1, h: 1 };
    }
    const fp = g.getBuilding(eid);
    return fp ? { x: fp.x, y: fp.y, w: fp.w, h: fp.h } : undefined;
  }

  private standFor(eid: number, from: number): number {
    const fp = this.footprintOf(eid);
    if (!fp) return -1;
    return this.standTile(fp, from, !hasComponent(this.sim.world, eid, Pile), CONTACT_REACH);
  }

  /**
   * Walkable components drones can be in (any drone's, plus the tiles around the Core where new
   * drones appear), and tiles of floor/door blueprints that will join them once built (chained
   * 4-adjacently from a reachable tile, including walkable islands they connect). Derived, cached per tick / grid version; not saved.
   */
  private reachInfo(): { comps: Set<number>; pending: Set<number> } {
    this.ensurePathing();
    const pf = this.pf!;
    const g = this.grid;
    const c = this.reachCache;
    const sites = this.construction.sites();
    if (c && c.grid === g && c.tick === this.sim.tick && c.version === g.version && c.sites === sites.length) return c;
    const comps = new Set<number>();
    const addComp = (t: number) => {
      const k = t >= 0 ? pf.componentOf(t) : -1;
      if (k >= 0) comps.add(k);
    };
    for (const d of this.drones()) addComp(this.tileOf(d));
    const core = g.getBuilding(this.coreEid());
    if (core)
      for (let y = core.y - 1; y <= core.y + core.h; y++)
        for (let x = core.x - 1; x <= core.x + core.w; x++) if (g.inBounds(x, y)) addComp(g.index(x, y));

    // Floor/door blueprint tiles, then flood from those touching a reachable tile.
    const future = new Set<number>();
    for (const s of sites) {
      const kind = this.construction.siteDef(s).tile;
      if (kind !== 'floor' && kind !== 'door' && kind !== 'airlock') continue;
      const fp = this.construction.siteFootprint(s);
      future.add(g.index(fp.x, fp.y));
    }
    const pending = new Set<number>();
    const queue: number[] = [];
    const n4 = (i: number): number[] => {
      const x = g.xOf(i);
      const y = g.yOf(i);
      const out: number[] = [];
      for (const [nx, ny] of [
        [x + 1, y],
        [x - 1, y],
        [x, y + 1],
        [x, y - 1],
      ] as const)
        if (g.inBounds(nx, ny)) out.push(g.index(nx, ny));
      return out;
    };
    for (const t of [...future].sort((a, b) => a - b))
      if (n4(t).some((n) => comps.has(pf.componentOf(n)))) {
        pending.add(t);
        queue.push(t);
      }
    // Spread through more blueprints and through walkable islands they will connect.
    while (queue.length > 0) {
      for (const n of n4(queue.pop()!)) {
        if (pending.has(n)) continue;
        const k = pf.componentOf(n);
        if (future.has(n) || (k >= 0 && !comps.has(k))) {
          pending.add(n);
          queue.push(n);
        }
      }
    }
    this.reachCache = { grid: g, tick: this.sim.tick, version: g.version, sites: sites.length, comps, pending };
    return this.reachCache;
  }

  /**
   * Can a drone get within reach of `fp` (now, or once the floor blueprints it chains from are
   * built)? A component lookup per tile in reach: no path searches.
   */
  canReach(fp: Footprint, excludeFootprint = true, r = this.reach): boolean {
    const { comps, pending } = this.reachInfo();
    const pf = this.pf!;
    const g = this.grid;
    for (let y = fp.y - r; y < fp.y + fp.h + r; y++)
      for (let x = fp.x - r; x < fp.x + fp.w + r; x++) {
        if (!g.inBounds(x, y)) continue;
        if (excludeFootprint && x >= fp.x && y >= fp.y && x < fp.x + fp.w && y < fp.y + fp.h) continue;
        const i = g.index(x, y);
        if (pending.has(i) || comps.has(pf.componentOf(i))) return true;
      }
    return false;
  }

  /** Blueprint status for the UI (see SiteStatus). */
  siteStatus(site: number): SiteStatus {
    const c = this.construction;
    if (c.isPaused(site)) return 'paused';
    const input = getBox(this.sim.world, site, 'input');
    const waiting = !!input && !inputSatisfied(input);
    // Materials have to be carried right up to it.
    if (!this.canReach(c.siteFootprint(site), true, waiting ? CONTACT_REACH : this.reach)) return 'unreachable';
    if (c.siteReady(site)) return 'building';
    return waiting ? 'waitingMaterials' : 'waitingConnection';
  }

  /** A deconstruction mark no drone can get within reach of. */
  isDeconUnreachable(t: DeconTarget): boolean {
    const fp = this.construction.targetFootprint(t);
    return !!fp && !this.canReach(fp);
  }

  private requestPath(eid: number, m: DroneMind): void {
    const nav = m.nav!;
    const start = this.tileOf(eid);
    if (start === nav.goal) {
      nav.path = [start];
      nav.idx = 0;
      nav.pending = false;
      return;
    }
    nav.pending = true;
    nav.path = null;
    this.ensurePathing();
    this.queue!.request({ requesterId: eid, start, goal: nav.goal });
  }

  private onPath(r: PathResponse): void {
    const m = this.mind(r.requesterId);
    const nav = m?.nav;
    if (!nav || !nav.pending || nav.goal !== r.goal) return;
    nav.pending = false;
    if (!r.path) {
      nav.failed = true;
      return;
    }
    nav.path = Array.from(r.path.tiles);
    nav.idx = nav.path.length > 1 ? 1 : 0;
  }

  /** Head for `goal`; returns 'arrived' once standing on it. */
  private navigate(eid: number, m: DroneMind, walk: Uint8Array): 'arrived' | 'moving' | 'waiting' | 'failed' {
    const nav = m.nav!;
    if (nav.failed) return 'failed';
    if (nav.pending) {
      if (!this.queue!.isPending(eid)) this.requestPath(eid, m);
      if (nav.pending) return 'waiting';
    }
    const path = nav.path!;
    const pos = store(this.sim.world, Position);
    const st = this.station();
    const g = this.grid;
    // Cycling through an airlock (T103): wait on its tile until it opens the far side.
    if (m.airlock) {
      if (this.tileOf(eid) !== m.airlock.tile) m.airlock = undefined;
      else if (this.sim.tick < m.airlock.until) {
        m.activity = 'wait';
        return 'moving';
      }
    }
    const flat = (store(this.sim.world, Battery).charge[eid] ?? 0) <= 0;
    let budget = this.stat('speed') * this.dt * (flat ? this.tuning.flatSpeedFactor : 1);
    let moved = 0;
    while (budget > 1e-6 && nav.idx < path.length) {
      const t = path[nav.idx]!;
      if (walk[t] !== 1) {
        // Blocked since the path was planned (wall built, floor removed): replan.
        this.requestPath(eid, m);
        return 'waiting';
      }
      const cx = st.tileCenterX(g.xOf(t));
      const cz = st.tileCenterZ(g.yOf(t));
      const dx = cx - pos.x[eid]!;
      const dz = cz - pos.y[eid]!;
      const d = hypot(dx, dz);
      if (d > 1e-6) m.heading = atan2(dx, dz);
      if (d <= budget) {
        pos.x[eid] = cx;
        pos.y[eid] = cz;
        budget -= d;
        moved += d;
        nav.idx++;
        // Entered an airlock on the way through: stop and wait while it cycles.
        // A door facing space cycles like one (T113).
        if ((g.kinds[t] === TileKind.Airlock || doorActsAsAirlock(g, st.rooms, t)) && nav.idx < path.length && m.airlock?.tile !== t) {
          const seconds = this.airlockStat('cycleTime');
          if (seconds > 0) {
            m.airlock = { tile: t, until: this.sim.tick + Math.max(1, Math.round(seconds / this.dt)) };
            this.sim.events.emit('airlock.cycle', { drone: eid, tile: t, x: cx, z: cz, seconds });
            break;
          }
        }
      } else {
        pos.x[eid] = pos.x[eid]! + (dx / d) * budget;
        pos.y[eid] = pos.y[eid]! + (dz / d) * budget;
        moved += budget;
        budget = 0;
      }
    }
    if (moved > 0) {
      m.activity = 'move';
      this.drain(eid, (this.stat('moveDrain') * moved) / Math.max(1e-6, this.stat('speed')));
    }
    return nav.idx >= path.length ? 'arrived' : 'moving';
  }

  /** Walk to a stand tile in reach of `fp` (computed once per task stage). */
  private goTo(eid: number, m: DroneMind, fp: Footprint, exclude: boolean, walk: Uint8Array, reach = this.reach): 'arrived' | 'moving' | 'waiting' | 'failed' {
    if (!m.nav || walk[m.nav.goal] !== 1) {
      const s = this.standTile(fp, this.tileOf(eid), exclude, reach);
      if (s < 0) return 'failed';
      m.nav = { goal: s, path: null, idx: 0, pending: true, failed: false };
      this.requestPath(eid, m);
    }
    const r = this.navigate(eid, m, walk);
    if (r === 'arrived' && this.reachDist(this.tileOf(eid), fp) > reach) {
      m.nav = null; // pushed out of reach (unstuck): pick a new stand tile
      return 'moving';
    }
    return r;
  }

  // ------------------------------------------------------------------ per tick

  update(ctx: SimContext): void {
    this.dt = ctx.dt;
    this.ensurePathing();
    this.pf!.sync();
    for (const r of this.queue!.process()) this.onPath(r);
    const walk = this.pf!.walk.get(0);
    const w = ctx.world;
    const pos = store(w, Position);
    const dr = store(w, Drone);

    this.charging.clear();
    const drones = this.drones();
    // Battery size follows research modifiers (stored charge is kept).
    const bat = store(w, Battery);
    const cap = this.stat('batteryCapacity');
    for (const eid of drones) {
      if (cap > 0 && bat.capacity[eid] !== cap) {
        bat.capacity[eid] = cap;
        bat.charge[eid] = Math.min(bat.charge[eid]!, cap);
      }
      const t = dr.mind[eid]?.task;
      if (t?.kind === 'recharge' && t.phase === 'charge') this.charging.set(t.charger, (this.charging.get(t.charger) ?? 0) + 1);
    }

    for (const eid of drones) {
      dr.prevX[eid] = pos.x[eid]!;
      dr.prevY[eid] = pos.y[eid]!;
      let m = dr.mind[eid];
      if (!m) m = dr.mind[eid] = newMind();
      this.unstick(eid, m, walk);
      if (ctx.tick % 20 === 0) for (const k of Object.keys(m.avoid)) if (m.avoid[k]! <= ctx.tick) delete m.avoid[k];
      m.activity = 'idle';
      if (m.task) this.runTask(eid, m, walk);
      // Idle drain: standing around (no task, waiting for a path or a charger slot). Moving and
      // working drain their own stats instead.
      const act = m.activity as DroneActivity;
      if (act === 'idle' || act === 'wait') this.drain(eid, this.stat('idleDrain') * ctx.dt);
    }

    // Charging power: each occupied slot draws chargePower from its charger, on top of the
    // charger's own standby draw (powerUse, added by the PowerGrid).
    for (const c of this.chargers()) {
      const def = this.sim.registry.buildings.at(store(w, Building).def[c]!);
      const mods = this.sim.modifiers;
      this.power.addDemand(c, (this.charging.get(c) ?? 0) * mods.getStat(def.id, 'chargePower'));
    }

    this.updateFabrication();
  }

  private drain(eid: number, amount: number): void {
    const b = store(this.sim.world, Battery);
    b.charge[eid] = Math.max(0, (b.charge[eid] ?? 0) - amount);
  }

  /** A drone on a tile that stopped being walkable hops to the nearest walkable tile. */
  private unstick(eid: number, m: DroneMind, walk: Uint8Array): void {
    const tile = this.tileOf(eid);
    if (tile < 0 || walk[tile] === 1) return;
    const n = nearestTile(this.grid, tile, 5, (i) => walk[i] === 1);
    if (n < 0) return;
    const st = this.station();
    const pos = store(this.sim.world, Position);
    const dr = store(this.sim.world, Drone);
    pos.x[eid] = dr.prevX[eid] = st.tileCenterX(this.grid.xOf(n));
    pos.y[eid] = dr.prevY[eid] = st.tileCenterZ(this.grid.yOf(n));
    if (m.nav) this.requestPath(eid, m);
  }

  private runTask(eid: number, m: DroneMind, walk: Uint8Array): void {
    const t = m.task!;
    switch (t.kind) {
      case 'haul':
        return this.runHaul(eid, m, t, walk);
      case 'build':
        return this.runBuild(eid, m, t, walk);
      case 'repair':
        return this.runRepair(eid, m, t, walk);
      case 'mend':
      case 'douse':
        return this.runFireWork(eid, m, t, walk);
      case 'deconstruct':
        return this.runDeconstruct(eid, m, t, walk);
      case 'recharge':
        return this.runRecharge(eid, m, t, walk);
    }
  }

  private runHaul(eid: number, m: DroneMind, t: Extract<DroneTask, { kind: 'haul' }>, walk: Uint8Array): void {
    const job = this.logistics.get(t.job);
    if (!job || job.drone !== eid) return this.endTask(eid, m);
    const target = job.stage === 'pickup' ? job.from : job.to;
    const fp = this.footprintOf(target);
    if (!fp) {
      this.logistics.cancel(job.id);
      return this.endTask(eid, m);
    }
    const r = this.goTo(eid, m, fp, !hasComponent(this.sim.world, target, Pile), walk, CONTACT_REACH);
    if (r === 'failed') {
      this.avoid(m, `e:${target}`);
      this.logistics.cancel(job.id);
      return this.endTask(eid, m);
    }
    if (r !== 'arrived') return;
    const pos = store(this.sim.world, Position);
    if (job.stage === 'pickup') {
      const taken = this.logistics.pickup(job.id);
      m.nav = null;
      if (taken <= 0) return this.endTask(eid, m);
      m.carry = { item: job.item, qty: (m.carry?.item === job.item ? m.carry.qty : 0) + taken };
      this.sim.events.emit('drone.pickup', { eid, item: job.item, qty: taken, x: pos.x[eid]!, z: pos.y[eid]! });
      return;
    }
    const qty = job.qty;
    const left = this.logistics.deliver(job.id);
    if (m.carry) {
      m.carry.qty = Math.max(0, m.carry.qty - (qty - left));
      if (m.carry.qty === 0) m.carry = null;
    }
    this.sim.events.emit('drone.dropoff', { eid, item: job.item, qty: qty - left, x: pos.x[eid]!, z: pos.y[eid]!, to: job.to });
    this.endTask(eid, m);
  }

  private runBuild(eid: number, m: DroneMind, t: Extract<DroneTask, { kind: 'build' }>, walk: Uint8Array): void {
    const c = this.construction;
    if (!c.siteReady(t.site)) return this.endTask(eid, m);
    const fp = c.siteFootprint(t.site);
    if (t.phase === 'go') {
      const r = this.goTo(eid, m, fp, true, walk);
      if (r === 'failed') {
        this.avoid(m, `s:${t.site}`);
        return this.endTask(eid, m);
      }
      if (r === 'arrived') t.phase = 'work';
      return;
    }
    if (!this.inReach(eid, fp, m, t)) return;
    if (!this.work(eid, m, 'build', this.stat('workDrain'), fp)) return;
    const s = store(this.sim.world, Site);
    s.progress[t.site] = s.progress[t.site]! + this.stat('buildSpeed') * this.dt;
    if (s.progress[t.site]! >= c.buildTime(t.site)) {
      c.completeSite(t.site);
      this.endTask(eid, m);
    }
  }

  private runRepair(eid: number, m: DroneMind, t: Extract<DroneTask, { kind: 'repair' }>, walk: Uint8Array): void {
    const g = this.grid;
    const max = MAX_INTEGRITY[g.kinds[t.tile] as TileKind];
    if (max <= 0 || g.integrity[t.tile]! >= max || this.construction.isTileMarked(t.tile)) return this.endTask(eid, m);
    const fp = { x: g.xOf(t.tile), y: g.yOf(t.tile), w: 1, h: 1 };
    if (t.phase === 'go') {
      const r = this.goTo(eid, m, fp, true, walk);
      if (r === 'failed') {
        this.avoid(m, `r:${t.tile}`);
        return this.endTask(eid, m);
      }
      if (r === 'arrived') t.phase = 'work';
      return;
    }
    if (!this.inReach(eid, fp, m, t)) return;
    if (!this.work(eid, m, 'repair', this.stat('repairDrain'), fp)) return;
    g.repair(t.tile, this.stat('repairRate') * this.dt);
    if (g.integrity[t.tile]! >= max) this.endTask(eid, m);
  }

  /** Put out a fire, or repair what one damaged. */
  private runFireWork(eid: number, m: DroneMind, t: Extract<DroneTask, { kind: 'mend' | 'douse' }>, walk: Uint8Array): void {
    const fp = this.grid.getBuilding(t.building);
    const douse = t.kind === 'douse';
    // Done, gone, or (while repairing) alight again.
    if (!fp || (douse ? !this.fire.isBurning(t.building) : this.fire.isBurning(t.building) || this.fire.condition(t.building) >= 1)) return this.endTask(eid, m);
    if (t.phase === 'go') {
      const r = this.goTo(eid, m, fp, true, walk);
      if (r === 'failed') {
        this.avoid(m, `f:${t.building}`);
        return this.endTask(eid, m);
      }
      if (r === 'arrived') t.phase = 'work';
      return;
    }
    if (!this.inReach(eid, fp, m, t)) return;
    if (!this.work(eid, m, douse ? 'douse' : 'repair', this.stat(douse ? 'workDrain' : 'repairDrain'), fp)) return;
    const done = douse ? this.fire.douse(t.building, this.stat('douseRate') * this.dt) : this.fire.repair(t.building, this.stat('repairRate') * this.dt);
    if (done) this.endTask(eid, m);
  }

  private runDeconstruct(eid: number, m: DroneMind, t: Extract<DroneTask, { kind: 'deconstruct' }>, walk: Uint8Array): void {
    const c = this.construction;
    if (!c.isTargetValid(t.target)) return this.endTask(eid, m);
    const fp = c.targetFootprint(t.target)!;
    if (t.phase === 'go') {
      const r = this.goTo(eid, m, fp, true, walk);
      if (r === 'failed') {
        this.avoid(m, deconKey(t.target));
        return this.endTask(eid, m);
      }
      if (r === 'arrived') t.phase = 'work';
      return;
    }
    if (!this.inReach(eid, fp, m, t)) return;
    if (!this.work(eid, m, 'deconstruct', this.stat('workDrain'), fp)) return;
    t.progress += this.stat('buildSpeed') * this.dt;
    if (t.progress >= c.deconTime(t.target)) {
      c.completeDeconstruct(t.target, this.tileOf(eid));
      this.endTask(eid, m);
    }
  }

  private runRecharge(eid: number, m: DroneMind, t: Extract<DroneTask, { kind: 'recharge' }>, walk: Uint8Array): void {
    const fp = this.grid.getBuilding(t.charger);
    if (!fp || !exists(this.sim.world, t.charger)) return this.endTask(eid, m);
    if (t.phase === 'go') {
      const r = this.goTo(eid, m, fp, true, walk, CONTACT_REACH);
      if (r === 'failed') {
        this.avoid(m, `e:${t.charger}`);
        return this.endTask(eid, m);
      }
      if (r === 'arrived') t.phase = 'wait';
      else return;
    }
    if (this.reachDist(this.tileOf(eid), fp) > CONTACT_REACH) {
      if (t.phase === 'charge') this.charging.set(t.charger, (this.charging.get(t.charger) ?? 1) - 1);
      t.phase = 'go';
      m.nav = null;
      return;
    }
    m.wx = fp.x + fp.w / 2 + this.station().originX;
    m.wy = fp.y + fp.h / 2 + this.station().originZ;
    if (t.phase === 'wait') {
      m.activity = 'wait';
      const used = this.charging.get(t.charger) ?? 0;
      if (used >= this.chargerSlots(t.charger)) return;
      this.charging.set(t.charger, used + 1);
      t.phase = 'charge';
    }
    m.activity = 'charge';
    const def = this.sim.registry.buildings.at(store(this.sim.world, Building).def[t.charger]!);
    if (this.power.isPowered(t.charger)) {
      t.unpowered = 0;
      const b = store(this.sim.world, Battery);
      b.charge[eid] = Math.min(b.capacity[eid]!, b.charge[eid]! + this.sim.modifiers.getStat(def.id, 'chargeRate') * this.dt);
    } else if (++t.unpowered > this.tuning.unpoweredChargerTicks) {
      this.avoid(m, `e:${t.charger}`);
      return this.endTask(eid, m);
    }
    if (this.battery01(eid) >= this.tuning.chargedAt) this.endTask(eid, m);
  }

  /** Re-check reach while working (the drone may have been nudged). */
  private inReach(eid: number, fp: Footprint, m: DroneMind, t: { phase: string }): boolean {
    if (this.reachDist(this.tileOf(eid), fp) <= this.reach) return true;
    t.phase = 'go';
    m.nav = null;
    return false;
  }

  /** Spend work energy; false (and idle) with a flat battery. */
  private work(eid: number, m: DroneMind, activity: 'build' | 'douse' | 'repair' | 'deconstruct', drainPerSec: number, fp: Footprint): boolean {
    const st = this.station();
    m.wx = st.originX + fp.x + fp.w / 2;
    m.wy = st.originZ + fp.y + fp.h / 2;
    const pos = store(this.sim.world, Position);
    m.heading = atan2(m.wx - pos.x[eid]!, m.wy - pos.y[eid]!);
    if ((store(this.sim.world, Battery).charge[eid] ?? 0) <= 0) {
      m.activity = 'wait';
      return false;
    }
    m.activity = activity;
    this.drain(eid, drainPerSec * this.dt);
    return true;
  }

  private endTask(eid: number, m: DroneMind): void {
    m.task = null;
    m.nav = null;
    this.queue?.cancel(eid);
    this.sim.think.request(THINK_KIND, eid);
  }

  /** Drop the current task (reassignment / low battery), releasing reservations. Cargo stays. */
  abortTask(eid: number, m: DroneMind): void {
    if (m.task?.kind === 'haul') this.logistics.cancel(m.task.job);
    if (m.task?.kind === 'recharge' && m.task.phase === 'charge') {
      this.charging.set(m.task.charger, Math.max(0, (this.charging.get(m.task.charger) ?? 1) - 1));
    }
    this.endTask(eid, m);
  }

  private avoid(m: DroneMind, key: string): void {
    m.avoid[key] = this.sim.tick + this.tuning.avoidTicks;
  }

  private avoided(m: DroneMind, key: string): boolean {
    return (m.avoid[key] ?? -1) > this.sim.tick;
  }

  // ------------------------------------------------------------------ thinking

  /** Pick the next task (utility). Busy drones only check whether they must recharge. */
  think(eid: number): void {
    const m = this.mind(eid);
    if (!m || !exists(this.sim.world, eid)) return;
    const t = this.tuning;
    const frac = this.battery01(eid);
    // An idle top-up / park (recharge with low = false) gives way to real work; a forced
    // (low-battery) recharge does not.
    let topUp = false;
    if (m.task) {
      if (m.task.kind === 'recharge') {
        if (m.task.low) return;
        if (frac < t.lowBattery) {
          m.task.low = true;
          return;
        }
        topUp = true;
      } else {
        if (frac >= t.lowBattery) {
          // Work that keeps is dropped for a fire; a haul is finished first.
          const k = m.task.kind;
          if ((k !== 'build' && k !== 'repair' && k !== 'mend' && k !== 'deconstruct') || !this.fireNeedsMe(eid, m)) return;
        }
        this.abortTask(eid, m);
        if (m.task) return;
      }
    }
    if (!topUp && frac < t.lowBattery && this.startRecharge(eid, m, true)) return;
    if (m.carry) {
      if (!topUp) this.rehome(eid, m);
      return;
    }

    const here = this.tileOf(eid);
    const pos = store(this.sim.world, Position);
    const x = pos.x[eid]!;
    const y = pos.y[eid]!;
    const claims = this.claims(eid);
    const pick: { best: Candidate | null } = { best: null };
    const bestScore = () => pick.best?.score ?? 0;
    const offer = (score: number, start: () => void) => {
      if (score > bestScore()) pick.best = { score, start };
    };
    const st = this.station();
    const g = this.grid;
    const tileX = (i: number) => st.tileCenterX(g.xOf(i));
    const tileZ = (i: number) => st.tileCenterZ(g.yOf(i));

    // Put out fires, a few drones to each.
    const burning = this.fire.burning();
    if (burning.length > 0) {
      const crew = this.fireCrews(eid);
      this.nearestBuilding(burning, m, here, x, y, (b) => (crew.get(b) ?? 0) < this.fire.tuning.dronesPerFire, (b, d, stand) =>
        offer(utilityScore(t, 'douse', d), () => this.begin(eid, m, { kind: 'douse', building: b, phase: 'go' }, stand)),
      );
    }

    // Repair what fire damaged.
    this.nearestBuilding(this.fire.damaged(), m, here, x, y, (b) => !claims.has(`m:${b}`), (b, d, stand) =>
      offer(utilityScore(t, 'repair', d), () => this.begin(eid, m, { kind: 'mend', building: b, phase: 'go' }, stand)),
    );

    // Repair damaged hull.
    this.nearest(
      this.construction.damagedTiles(),
      (i) => hypot(tileX(i) - x, tileZ(i) - y),
      (i) => {
        const key = `r:${i}`;
        if (claims.has(key) || this.avoided(m, key)) return null;
        const s = this.standTile({ x: g.xOf(i), y: g.yOf(i), w: 1, h: 1 }, here);
        return s < 0 ? null : { goal: s };
      },
      (i, d, stand) => offer(utilityScore(t, 'repair', d), () => this.begin(eid, m, { kind: 'repair', tile: i, phase: 'go' }, stand)),
    );

    // Build ready blueprints.
    const spos = store(this.sim.world, Position);
    this.nearest(
      Array.from(this.construction.sites()),
      (s) => hypot(spos.x[s]! - x, spos.y[s]! - y),
      (s) => {
        const key = `s:${s}`;
        if (claims.has(key) || this.avoided(m, key) || !this.construction.siteReady(s)) return null;
        const stand = this.standTile(this.construction.siteFootprint(s), here);
        return stand < 0 ? null : { goal: stand };
      },
      (s, d, stand) => offer(utilityScore(t, 'build', d), () => this.begin(eid, m, { kind: 'build', site: s, phase: 'go' }, stand)),
    );

    // Deconstruct marked targets.
    this.nearest(
      this.construction.deconTargets(),
      (tg) => {
        const fp = this.construction.targetFootprint(tg);
        return fp ? hypot(st.originX + fp.x + fp.w / 2 - x, st.originZ + fp.y + fp.h / 2 - y) : Infinity;
      },
      (tg) => {
        const key = deconKey(tg);
        if (claims.has(key) || this.avoided(m, key) || !this.construction.isTargetValid(tg)) return null;
        const fp = this.construction.targetFootprint(tg);
        const stand = fp ? this.standTile(fp, here) : -1;
        return stand < 0 ? null : { goal: stand };
      },
      (tg, d, stand) =>
        offer(utilityScore(t, 'deconstruct', d), () => this.begin(eid, m, { kind: 'deconstruct', target: tg, phase: 'go', progress: 0 }, stand)),
    );

    // Haul: only worth asking logistics if hauling could beat the best so far.
    if (utilityScore(t, 'haul', 0) > bestScore()) {
      const job = this.logistics.findJob(eid, {
        x,
        y,
        capacity: Math.max(1, Math.floor(this.stat('carryCapacity'))),
        skip: (e) => this.avoided(m, `e:${e}`) || this.standFor(e, here) < 0,
      });
      if (job) {
        const d = hypot(spos.x[job.from]! - x, spos.y[job.from]! - y);
        const score = utilityScore(t, 'haul', d);
        if (score > bestScore()) offer(score, () => this.begin(eid, m, { kind: 'haul', job: job.id }, null));
        else this.logistics.cancel(job.id);
      }
    }

    if (topUp) {
      // Already topping up / parking: switch only for real work.
      if (pick.best) {
        this.abortTask(eid, m);
        pick.best.start();
      }
      return;
    }
    // Top up when low-ish; otherwise, with nothing to do, park at a charger (charging to full
    // there). Parked drones stay put until they drop below topUpBelow again.
    if (frac < t.topUpBelow || (frac < t.chargedAt && !this.nearCharger(eid, m)))
      offer(utilityScore(t, 'topUp', 0), () => void this.startRecharge(eid, m, false));
    pick.best?.start();
  }

  /** Within `parkRadius` tiles of a usable charger (one the drone could charge at). */
  nearCharger(eid: number, m?: DroneMind): boolean {
    const tile = this.tileOf(eid);
    if (tile < 0) return false;
    for (const c of this.chargers()) {
      if ((m && this.avoided(m, `e:${c}`)) || this.chargerSlots(c) <= 0) continue;
      const fp = this.grid.getBuilding(c)!;
      // At least reach: a drone charging from a stand tile always counts as parked (no re-trips).
      if (this.reachDist(tile, fp) <= Math.max(this.tuning.parkRadius, this.reach)) return true;
    }
    return false;
  }

  /** `nearest` over buildings a drone can stand beside. */
  private nearestBuilding(eids: readonly number[], m: DroneMind, here: number, x: number, y: number, free: (b: number) => boolean, accept: (b: number, d: number, stand: number) => void): void {
    const pos = store(this.sim.world, Position);
    this.nearest(
      eids,
      (b) => hypot(pos.x[b]! - x, pos.y[b]! - y),
      (b) => {
        const fp = this.grid.getBuilding(b);
        if (!fp || !free(b) || this.avoided(m, `f:${b}`)) return null;
        const stand = this.standTile(fp, here);
        return stand < 0 ? null : { goal: stand };
      },
      accept,
    );
  }

  /** How many other drones are on each fire. */
  private fireCrews(except: number): Map<number, number> {
    const out = new Map<number, number>();
    for (const d of this.drones()) {
      const t = d === except ? null : this.mind(d)?.task;
      if (t?.kind === 'douse') out.set(t.building, (out.get(t.building) ?? 0) + 1);
    }
    return out;
  }

  /** A fire this drone could reach still wants hands. */
  private fireNeedsMe(eid: number, m: DroneMind): boolean {
    const burning = this.fire.burning();
    if (burning.length === 0) return false;
    const crew = this.fireCrews(eid);
    const here = this.tileOf(eid);
    return burning.some((b) => {
      const fp = this.grid.getBuilding(b);
      return !!fp && (crew.get(b) ?? 0) < this.fire.tuning.dronesPerFire && !this.avoided(m, `f:${b}`) && this.standTile(fp, here) >= 0;
    });
  }

  /** Visit candidates nearest-first; the first that passes `check` is offered. */
  private nearest<T>(
    items: readonly T[],
    dist: (v: T) => number,
    check: (v: T) => Stand,
    accept: (v: T, d: number, stand: number) => void,
  ): void {
    if (items.length === 0) return;
    const sorted = items.map((v, i) => ({ v, d: dist(v), i })).sort((a, b) => a.d - b.d || a.i - b.i);
    const n = Math.min(sorted.length, this.tuning.candidatesPerCategory);
    for (let k = 0; k < n; k++) {
      const c = sorted[k]!;
      if (!Number.isFinite(c.d)) break;
      const s = check(c.v);
      if (!s) continue;
      accept(c.v, c.d, s.goal);
      return;
    }
  }

  private begin(eid: number, m: DroneMind, task: DroneTask, stand: number | null): void {
    m.task = task;
    m.nav = null;
    if (stand !== null) {
      m.nav = { goal: stand, path: null, idx: 0, pending: true, failed: false };
      this.requestPath(eid, m);
    }
  }

  /** Targets claimed by other drones. */
  private claims(except: number): Set<string> {
    const out = new Set<string>();
    for (const d of this.drones()) {
      if (d === except) continue;
      const t = this.mind(d)?.task;
      if (!t) continue;
      if (t.kind === 'build') out.add(`s:${t.site}`);
      else if (t.kind === 'repair') out.add(`r:${t.tile}`);
      else if (t.kind === 'mend') out.add(`m:${t.building}`);
      else if (t.kind === 'deconstruct') out.add(deconKey(t.target));
    }
    return out;
  }

  private startRecharge(eid: number, m: DroneMind, low: boolean): boolean {
    const here = this.tileOf(eid);
    const pos = store(this.sim.world, Position);
    let best = -1;
    let bestStand = -1;
    let bestCost = Infinity;
    for (const c of this.chargers()) {
      if (this.avoided(m, `e:${c}`) || this.chargerSlots(c) <= 0) continue;
      const fp = this.grid.getBuilding(c)!;
      const stand = this.standTile(fp, here, true, CONTACT_REACH);
      if (stand < 0) continue;
      const use = this.chargerUse(c);
      const wait = Math.max(0, use.charging + use.queued - use.slots + 1);
      const cost = hypot(pos.x[c]! - pos.x[eid]!, pos.y[c]! - pos.y[eid]!) + wait * this.tuning.chargerQueuePenalty;
      if (cost < bestCost) {
        best = c;
        bestStand = stand;
        bestCost = cost;
      }
    }
    if (best < 0) return false;
    this.begin(eid, m, { kind: 'recharge', charger: best, phase: 'go', low, unpowered: 0 }, bestStand);
    return true;
  }

  /** Find a destination for carried items, else drop them where the drone stands. */
  private rehome(eid: number, m: DroneMind): void {
    const carry = m.carry!;
    const here = this.tileOf(eid);
    const pos = store(this.sim.world, Position);
    const job = this.logistics.findSink(eid, carry.item, carry.qty, {
      x: pos.x[eid]!,
      y: pos.y[eid]!,
      skip: (e) => this.avoided(m, `e:${e}`) || this.standFor(e, here) < 0,
    });
    if (job) {
      this.begin(eid, m, { kind: 'haul', job: job.id }, null);
      return;
    }
    if (here >= 0) this.construction.dropNear(here, [{ ...carry }]);
    m.carry = null;
  }

  // ------------------------------------------------------------------ fabrication (Core builds drones)

  /** Drones queued at the Core, not yet built. */
  get pendingOrders(): number {
    return this.orders;
  }

  get droneCount(): number {
    return this.drones().length;
  }

  /** Units of an item the network can supply (outputs + storage, minus reservations) plus what the Core already holds for orders. */
  stock(item: string): number {
    const w = this.sim.world;
    const inv = store(w, Inventory);
    let n = 0;
    for (const eid of queryEntities(w, [Inventory])) {
      const o = inv.output[eid];
      const s = inv.storage[eid];
      if (o) n += available(o, item);
      if (s) n += available(s, item);
    }
    const input = getBox(w, this.coreEid(), 'input');
    if (input) n += input.items[item] ?? 0;
    return n;
  }

  /**
   * The drone cap: the base cap (tuning.maxDrones) plus every built building's `droneCapacity`
   * stat (Drone Hubs). Read-only; ordering a drone respects it.
   */
  capacity(): number {
    const w = this.sim.world;
    const b = store(w, Building);
    const mods = this.sim.modifiers;
    let n = this.tuning.maxDrones;
    for (const eid of queryEntities(w, [Building])) {
      const def = this.sim.registry.buildings.at(b.def[eid]!);
      if (!def.stats?.droneCapacity || !this.grid.getBuilding(eid)) continue;
      n += Math.max(0, Math.floor(mods.getStat(def.id, 'droneCapacity')));
    }
    return n;
  }

  canAffordDrone(): boolean {
    return this.robot.buildCost.every((c) => this.stock(c.item) >= c.qty * (this.orders + 1));
  }

  orderDrone(): string | undefined {
    if (this.droneCount + this.orders >= this.capacity()) return 'drone limit reached';
    if (!this.canAffordDrone()) return 'cannot afford';
    if (!getBox(this.sim.world, this.coreEid(), 'input')) return 'no core';
    this.orders++;
    this.syncOrderCaps();
    return undefined;
  }

  cancelOrder(): string | undefined {
    if (this.orders <= 0) return 'no drone queued';
    this.orders--;
    this.syncOrderCaps();
    return undefined;
  }

  private syncOrderCaps(): void {
    const input = getBox(this.sim.world, this.coreEid(), 'input');
    if (!input) return;
    const caps: Record<string, number> = {};
    if (this.orders > 0) for (const c of this.robot.buildCost) caps[c.item] = (caps[c.item] ?? 0) + c.qty * this.orders;
    for (const [item, qty] of Object.entries(this.coreRequests())) if (qty > 0) caps[item] = (caps[item] ?? 0) + qty;
    input.caps = caps;
    input.priority = this.tuning.droneOrderPriority;
  }

  private updateFabrication(): void {
    const w = this.sim.world;
    const core = this.coreEid();
    const input = getBox(w, core, 'input');
    const output = getBox(w, core, 'output');
    if (!input || !output) return;
    // Requests change as research is delivered / switched: keep the caps current.
    this.syncOrderCaps();
    // The Core feeds its own order from its output first (no hauling needed).
    for (const item of Object.keys(input.caps ?? {}).sort()) {
      const n = Math.min(inputNeed(input, item), available(output, item));
      if (n > 0) {
        bump(output.items, item, -n);
        bump(input.items, item, n);
      }
    }
    // Anything beyond the current orders (cancelled) goes back to the output.
    for (const item of itemIds(input.items)) {
      const over = (input.items[item] ?? 0) - (input.caps?.[item] ?? 0);
      if (over > 0) this.refund(output, core, item, over, input);
    }
    const cost = this.robot.buildCost;
    while (this.orders > 0 && cost.every((c) => (input.items[c.item] ?? 0) >= c.qty)) {
      for (const c of cost) bump(input.items, c.item, -c.qty);
      this.orders--;
      this.syncOrderCaps();
      const eid = this.spawnDrone();
      if (eid >= 0) {
        const pos = store(w, Position);
        this.sim.events.emit('drone.fabricated', { eid, x: pos.x[eid]!, z: pos.y[eid]! });
      }
    }
  }

  private refund(output: ItemBox, core: number, item: string, qty: number, input: ItemBox): void {
    bump(input.items, item, -qty);
    const room = Math.max(0, capOf(output, item) - (output.items[item] ?? 0));
    const back = Math.min(room, qty);
    if (back > 0) bump(output.items, item, back);
    if (qty - back > 0) {
      const fp = this.grid.getBuilding(core);
      if (fp) this.construction.dropNear(this.grid.index(fp.x, fp.y), [{ item, qty: qty - back }]);
    }
  }

  /** Spawn a drone on a walkable tile next to the Core. */
  spawnDrone(): number {
    const fp = this.grid.getBuilding(this.coreEid());
    if (!fp) return -1;
    const walk = this.walk();
    const start = this.grid.index(fp.x, fp.y);
    const tile = nearestTile(this.grid, start, 6, (i) => walk[i] === 1);
    if (tile < 0) return -1;
    const st = this.station();
    return this.sim.spawn('robot', this.tuning.robot, st.tileCenterX(this.grid.xOf(tile)), st.tileCenterZ(this.grid.yOf(tile)));
  }

  /**
   * Scrap a drone now (no refund). Its task is aborted first (haul reservations and its charger
   * slot are released); despawning then drops any cargo as a pile on its tile and cancels its path
   * request and thinking (onDespawn). The count (`droneCount`) drops at once.
   */
  destroyDrone(eid: number): string | undefined {
    const w = this.sim.world;
    if (!exists(w, eid) || !hasComponent(w, eid, Drone)) return 'not a drone';
    const m = this.mind(eid);
    if (m) this.abortTask(eid, m);
    const pos = store(w, Position);
    const x = pos.x[eid]!;
    const z = pos.y[eid]!;
    this.sim.despawn(eid);
    this.sim.events.emit('drone.destroyed', { eid, x, z });
    return undefined;
  }

  registerCommands(): void {
    const c = this.sim.commands;
    c.register('core.buildDrone', () => this.orderDrone());
    c.register('core.cancelDrone', () => this.cancelOrder());
    c.register('drone.destroy', (d) => this.destroyDrone(d.drone));
  }

  // ------------------------------------------------------------------ save

  getState(): DronesState {
    return { paths: this.queue?.getState() ?? [], orders: this.orders };
  }

  setState(s: DronesState): void {
    this.pf = null;
    this.queue = null;
    this.ensurePathing();
    this.queue!.setState(s.paths);
    this.orders = s.orders;
    this.charging.clear();
  }
}

export function deconKey(t: DeconTarget): string {
  return t.kind === 'tile' ? `d:${t.tile}` : `db:${t.eid}`;
}
