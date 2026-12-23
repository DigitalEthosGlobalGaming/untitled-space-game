/**
 * Game: assembles the Sim with the station's features (grid, physics, salvage, inventories,
 * logistics, construction, drones, power, storyteller) and registers their systems, commands
 * and save sections. Pure sim code: never imports three.js. The renderer reads `game.*` state;
 * all player actions arrive as commands.
 *
 * Tick order (SystemOrder bands):
 *   50  storyteller        — maybe spawn a derelict wreck (routine beat)
 *   60  story              — story events (storm, derelict signal, surge) + the parent's tests (story.ts)
 *   200 drones             — path results, movement, task work, charging demand, fabrication
 *   290 salvage.pre        — sync emitters with tractor buildings (+ power), wreck assist, beams
 *   300 physics.step       — Rapier step (substeps), wall-hit collection
 *   350 salvage.post       — hull hits, explosions, captures (Core + collector zones) -> Core output (capped), ECS sync
 *   500 construction       — drop stale deconstruction marks
 *   505 fire               — burning buildings: heat, damage, O₂ use, spread
 *   510 production         — smelters, fabricators, combustion generators (supply caps, O₂ use)
 *   600 power              — sync buildings, collector demand, balance networks
 *   690 station.breach     — doors open for drones, breaches, push/eject, ejecta recovery, O₂ producers
 *   700 station.atmosphere — rooms + gas
 *   900 stats              — item rate buckets (events of the tick are then counted / logged on flush)
 *   (then the ThinkScheduler: drones choose jobs, time-sliced)
 */
import { hypot, sq } from '../core/dmath';
import { loadBaseContent } from '../content';
import type { SpawnableDef } from '../content/behaviours';
import type { BuildingDef, ItemQty } from '../content/types';
import { Construction, Site, type ConstructionState, type PlaceCheck } from '../sim/construction/construction';
import { DroneSystem, type DronesState } from '../sim/drones/droneSystem';
import { Building, Position } from '../sim/ecs/components';
import { SystemOrder, type SimContext } from '../sim/ecs/system';
import { exists, hasComponent, queryEntities, store } from '../sim/ecs/world';
import { NO_BUILDING, TileKind } from '../sim/grid/tileGrid';
import {
  addCapped,
  count,
  getBox,
  Inventory,
  makeBox,
  MAX_STORAGE_PRIORITY,
  MIN_STORAGE_PRIORITY,
  OUTPUT_PRIORITY,
  setBox,
  STORAGE_FILTER_NONE,
  storageType,
  total,
  bump,
  capOf,
  type ItemBox,
} from '../sim/inventory/inventory';
import { Logistics, type LogisticsState } from '../sim/logistics/logistics';
import { Pile } from '../sim/logistics/piles';
import { PowerGrid, type PowerGridState } from '../sim/power/powerGrid';
import { ResearchProgress } from '../sim/research/researchProgress';
import { PhysicsWorld, STATE_STRIDE, type PhysicsState } from '../sim/physics/physicsWorld';
import { initRapier } from '../sim/physics/rapier';
import { salvageContentFromRegistry } from '../sim/salvage/content';
import { SalvageSim, type SalvageSimState } from '../sim/salvage/salvageSim';
import { pickPrize, rollGlint, type GlintTuning } from '../sim/salvage/glint';
import type { Hopper } from '../sim/salvage/hopper';
import type { Emitter } from '../sim/salvage/tractorBeam';
import { shapeRadius, type CatchQuality, type SalvageEvent } from '../sim/salvage/types';
import { Station, isHullKind, type StationSnapshot } from '../sim/station/station';
import type { ParentSystem } from '../sim/storyteller/parent';
import { Storyteller, type StorytellerState } from '../sim/storyteller/storyteller';
import { Sim } from '../sim/world';
import { BreachSystem } from '../sim/atmosphere/breach';
import { FireSystem } from '../sim/fire/fire';
import { Production } from '../sim/production/production';
import {
  CONSTRUCTION_TUNING,
  CORE_OUTPUT_CAPS,
  DRONE_TUNING,
  GAME_CONFIG,
  GAME_SALVAGE_TUNING,
  FIRE_TUNING,
  GAME_STREAM,
  STREAM_GROWTH,
  GLINT_TUNING,
  POWER_TUNING,
  STORYTELLER_TUNING,
  BREACH_TUNING,
  PRODUCTION_TUNING,
  type GameConfig,
  type GameOptions,
} from './config';
import { GameStats } from './gameStats';
import { GameProgress } from './progress';
import { GameStory } from './story';

// ------------------------------------------------------------------ events & commands

declare module '../core/events' {
  interface SimEventMap {
    /**
     * `loot` = what was kept (Core output or a collector's hold); `lost` = what overflowed the Core's
     * caps. `catcher` = the building whose catch zone took it; `byCollector` = that was a collector.
     */
    'salvage.captured': {
      eid: number;
      def: string;
      x: number;
      z: number;
      quality: CatchQuality;
      loot: ItemQty[];
      lost: ItemQty[];
      catcher?: number;
      byCollector?: boolean;
    };
    /** The Core beam grabbed far debris and is pulling it to a collector's catch zone (`collector` = its eid). */
    'salvage.redirected': { eid: number; collector: number; playerId: string };
    /** A player's tap yanked debris toward the Core (x, z = the piece; speed = what it gained, tiles/s). */
    'beam.tugged': { eid: number; playerId: string; x: number; z: number; speed: number };
    /** Glinting debris was caught at the Core: its prize (also part of that catch's `loot`). */
    'salvage.jackpot': { item: string; qty: number; x: number; z: number };
    /** Items lost because the Core output was at its cap (x, z = the catch zone that took them). */
    'inventory.overflow': { eid: number; x: number; z: number; lost: ItemQty[] };
    'salvage.exploded': { eid: number; def: string; x: number; z: number; radius: number; cause: 'overpull' | 'impact' };
    'salvage.beamBroken': { emitterId: number; eid: number; reason: 'range' | 'overload' | 'destroyed'; x: number; z: number };
    'salvage.hullHit': { tile: number; x: number; z: number; amount: number; source: 'impact' | 'explosion'; destroyed: boolean };
    /**
     * Debris struck station structure and broke up (no loot). x, z = the piece; radius = its size;
     * cause 'hull' = a wall/door/airlock tile (a 'salvage.hullHit' for the damage fires first),
     * 'building' = a platform tile holding a building (`building` = that building's eid, else -1).
     */
    'salvage.wrecked': { eid: number; def: string; x: number; z: number; radius: number; cause: 'hull' | 'building'; tile: number; building: number };
    'salvage.wreckSpawned': { eid: number };
    /** Co-op: a player joined / left (they are in the game from this tick). */
    'player.joined': { playerId: string; name: string };
    'player.left': { playerId: string; name: string };
    'inventory.changed': { eid: number; item: string; delta: number; total: number };
  }
}

declare module '../net/commands' {
  interface CommandPayloads {
    /** Change the Core beam's pull speed while holding a target. */
    'beam.pull': { gentle: boolean };
    /** One short yank toward the Core on a piece of debris (T115). No lock; per-player cooldown. */
    'beam.tug': { entity: number };
    /** Co-op, sent by the host only: a player joined, or left (their beam is released). */
    'player.joined': { name: string };
    'player.left': { name: string };
    /** Set a storage crate's priority (0..10) and/or item filter (null = any, STORAGE_FILTER_NONE = nothing). */
    'storage.configure': { entity: number; priority?: number; filter?: string | null };
    /** Debug cheat (debug panel): fill a building's output and storage inventories to max. */
    'debug.fillStorage': { entity: number };
    /** Debug cheat (debug panel): while on, starting research completes it at once at no cost. Not saved. */
    'debug.freeResearch': { on: boolean };
    /** Debug cheat (debug panel): while on, placed blueprints are finished at once at no cost. Not saved. */
    'debug.freeBuild': { on: boolean };
    /** Debug cheat (debug panel): set the station level. */
    'debug.setLevel': { level: number };
    /** Debug cheat (debug panel): set a combustion generator on fire. */
    'debug.startFire': Record<string, never>;
    /** Debug cheat (debug panel): drift a glinting piece past the station (T117; at most one alive). */
    'debug.spawnGlint': Record<string, never>;
  }
}

export const COLLECTOR = 'collector';

interface SalvageSection {
  sim: SalvageSimState;
  emitters: [number, number][];
  coreEid: number;
  hopperId: number;
  coreGentle: boolean;
  /** Collector eid -> tick until which it waits after losing power. */
  collectorRetry: [number, number][];
  /** Collector eid -> its catch-zone hopper id (absent in older saves: rebuilt on the next tick). */
  collectorHoppers?: [number, number][];
  /** Collector the Core beam is pulling its target to (-1: the Core). */
  coreRedirect?: number;
  /** Player holding the Core's main beam (absent: nobody yet). */
  coreOwner?: string | null;
  /** Extra Core beams of the other players in co-op (absent: none). */
  playerBeams?: PlayerBeam[];
  /** Player -> tick their next tug is ready (absent in older saves). */
  tugReady?: [string, number][];
}

/** A co-op player's own Core beam, besides the main one (which belongs to `coreOwner`). */
interface PlayerBeam {
  playerId: string;
  emitterId: number;
  gentle: boolean;
  /** Collector it is pulling its target to (-1: the Core). */
  redirect: number;
}

/** A collector's beam reach and catch zone (read-only, for render). */
export interface CollectorZone {
  eid: number;
  x: number;
  z: number;
  /** Beam lock range (tiles). */
  range: number;
  /** Catch-zone radius (tiles). */
  catchRadius: number;
  powered: boolean;
}

export class Game {
  readonly sim: Sim;
  readonly station: Station;
  readonly physics: PhysicsWorld;
  readonly salvage: SalvageSim;
  readonly storyteller: Storyteller;
  /** Story events + the parent (T95–T99). */
  readonly story: GameStory;
  /** The parent's tests and lines: `parent.active()`, `parent.history()`. */
  readonly parent: ParentSystem;
  /** Station level, parent quotas and the unlock timeline (T119, T118). */
  readonly progress: GameProgress;
  /** Item rates (T120, `stats.flows`) and the station log (T121, `stats.log`). */
  readonly stats: GameStats;
  readonly config: GameConfig;
  /** As created: co-op clients build their game with the same ones. */
  readonly options: GameOptions;
  readonly logistics: Logistics;
  readonly construction: Construction;
  readonly power: PowerGrid;
  readonly drones: DroneSystem;
  readonly research: ResearchProgress;
  /** Smelters, fabricators, combustion generators (T104–T106): `machineInfo`, `smeltInfo`… */
  readonly production: Production;
  /** Fires, and the condition of buildings they damaged (T143). */
  readonly fire: FireSystem;
  /** Doors, breaches, push/eject of drones and piles, O₂ producers (T102/T103): `breaches()`… */
  readonly breach: BreachSystem;
  readonly coreCaps: Record<string, number>;

  coreEid = -1;
  hopperId = -1;
  /** Tractor building entity -> emitter id. */
  readonly emitterByEid = new Map<number, number>();
  coreGentle = false;
  private readonly collectorRetry = new Map<number, number>();
  /** Collector eid -> hopper id of its own catch zone. */
  private readonly collectorHopper = new Map<number, number>();
  /** Collector whose catch zone the Core beam is pulling its target to (-1: the Core's own ring). */
  private coreRedirectEid = -1;
  /** Player holding the Core's main beam: whoever grabbed first while it was free. */
  private coreOwner: string | null = null;
  /** Other players grabbing at the same time each get their own beam from the Core (co-op). */
  private playerBeams: PlayerBeam[] = [];

  private readonly glint: GlintTuning;
  /** Player id -> tick from which they can tug again. */
  private readonly tugReadyAt = new Map<string, number>();

  private wallsGridVersion = -1;
  private storageModVersion = -1;
  private wallsGrid: unknown = null;
  /** Hull mask the physics wall colliders were last built from (null: rebuild everything). */
  private wallMask: Uint8Array | null = null;
  /** Floor mask the physics floor colliders were last built from (null: rebuild everything). */
  private floorMask: Uint8Array | null = null;
  private floorGrid: unknown = null;
  private floorGridVersion = -1;

  /** Requires Rapier to be initialised; prefer `Game.create`. */
  constructor(opts: GameOptions) {
    this.options = opts;
    this.config = { ...GAME_CONFIG, ...opts.config };
    this.coreCaps = { ...(opts.coreCaps ?? CORE_OUTPUT_CAPS) };
    const droneTuning = { ...DRONE_TUNING, ...opts.drones, weights: { ...DRONE_TUNING.weights, ...opts.drones?.weights } };
    const { registry, behaviours } = loadBaseContent();
    // Behaviour modules that need the game's subsystems (bound lazily: they run after construction).
    behaviours.define('drone', () => DroneSystem.behaviour(() => this.drones), { replace: true });
    behaviours.define('core', () => ({ id: 'core', attach: (ctx, eid) => this.attachCore(ctx, eid) }), { replace: true });
    behaviours.define('storage', () => ({ id: 'storage', attach: (ctx, eid, def) => this.attachStorage(ctx, eid, def) }), {
      replace: true,
    });
    Production.defineBehaviours(behaviours, () => this.production);
    this.sim = new Sim({ seed: opts.seed, registry, behaviours, components: [Inventory, Site, Pile], now: opts.now, think: opts.think });
    this.station = new Station(this.config.gridSize, this.config.gridSize);
    this.physics = new PhysicsWorld({ originX: this.station.originX, originZ: this.station.originZ });
    const content = salvageContentFromRegistry(registry);
    const sim = this.sim;
    this.salvage = new SalvageSim({
      physics: this.physics,
      defs: content.defs,
      lootTables: content.lootTables,
      rng: () => sim.rng.next(),
      stream: { ...GAME_STREAM, ...opts.stream },
      tuning: { ...GAME_SALVAGE_TUNING, ...opts.tuning },
      allocId: (defId) => sim.spawn('debris', defId, 0, 0),
    });
    this.salvage.field.onRemove = (id) => sim.despawn(id);
    this.glint = { ...GLINT_TUNING, ...opts.glint };
    this.salvage.field.onStreamSpawn = (d) => void rollGlint(sim, this.salvage.field, d, this.glint);
    this.salvage.floorOverlap = (x, z, r) => this.station.overlapsFloor(x, z, r);
    // Free debris that touches a platform tile holding a building breaks up against it.
    this.salvage.structureContact = (x, z, r) => {
      const g = this.station.grid;
      return this.station.circleTile(x, z, r, (i) => g.kinds[i] === TileKind.Floor && g.buildingAt[i] !== NO_BUILDING);
    };
    this.storyteller = new Storyteller({ ...STORYTELLER_TUNING, ...opts.storyteller });

    this.logistics = new Logistics(sim, () => this.coreEid, {
      requestsPaused: (eid) => this.construction.isPaused(eid),
      requestAllowance: (eid, item) => {
        const keep = this.production.reserveFor(eid, item);
        return keep > 0 ? Math.max(0, this.stockCount(item) - keep) : Infinity;
      },
      requestSourceWeight: this.config.requestSourceWeight,
      coreWants: () => this.progress.wantedItem,
      onDelivered: (job, qty, lost) => this.progress.onDelivered(job, qty, lost),
    });
    this.research = new ResearchProgress(sim, () => this.coreEid);
    this.power = new PowerGrid(sim, () => this.station.grid, { ...POWER_TUNING, ...opts.power });
    this.construction = new Construction({
      sim,
      station: () => this.station,
      coreEid: () => this.coreEid,
      tuning: { ...CONSTRUCTION_TUNING, ...opts.construction },
      cancelDeliveries: (site) => void this.logistics.cancelJobsTo(site),
      startArea: this.startArea(),
    });
    this.fire = new FireSystem({ sim, station: () => this.station, coreEid: () => this.coreEid, tuning: { ...FIRE_TUNING, ...opts.fire } });
    this.power.isDown = (eid) => this.fire.isDown(eid);
    this.drones = new DroneSystem({
      fire: this.fire,
      sim,
      station: () => this.station,
      logistics: this.logistics,
      construction: this.construction,
      power: this.power,
      coreEid: () => this.coreEid,
      tuning: droneTuning,
      coreRequests: () => this.research.remaining(),
    });
    this.production = new Production({
      sim,
      station: () => this.station,
      power: this.power,
      logistics: this.logistics,
      fire: this.fire,
      tuning: { ...PRODUCTION_TUNING, ...opts.production },
    });
    this.breach = new BreachSystem({
      sim,
      station: () => this.station,
      drones: this.drones,
      construction: this.construction,
      power: this.power,
      coreEid: () => this.coreEid,
      tuning: { ...BREACH_TUNING, ...opts.breach },
      sink: {
        spawn: (defId, x, z, vx, vz) => this.salvage.field.spawn(defId, x, z, vx, vz, 0, this.salvage.tick),
        has: (eid, defId) => this.salvage.field.get(eid)?.def.id === defId,
      },
    });
    this.fire.register();
    this.production.register();
    this.breach.register();
    sim.onResearchRefund((items) => this.returnToCore(items));
    sim.onDespawn((eid) => {
      this.logistics.onEntityRemoved(eid);
      this.construction.onEntityRemoved(eid);
      this.fire.onEntityRemoved(eid);
      this.drones.onEntityRemoved(eid);
    });

    this.registerSystems();
    this.registerCommands();
    this.registerSections();
    this.story = new GameStory(this, opts);
    this.parent = this.story.parent;
    this.progress = new GameProgress(this, opts);
    this.stats = new GameStats(this);
  }

  static async create(opts: GameOptions): Promise<Game> {
    await initRapier();
    return new Game(opts);
  }

  dispose(): void {
    this.physics.dispose();
  }

  // ------------------------------------------------------------------ setup

  /** The starter station's tile rect (from the config; its platforms are permanent, T111). */
  private startArea(): { x: number; y: number; w: number; h: number } {
    const { gridSize, stationSize } = this.config;
    const x0 = (gridSize - stationSize) / 2;
    return { x: x0, y: x0, w: stationSize, h: stationSize };
  }

  /** Build the starter station and the Core. Call once for a fresh game (not before loading). */
  newGame(): void {
    const { gridSize } = this.config;
    const g = this.station.grid;
    const area = this.startArea();
    const x0 = area.x;
    const x1 = x0 + area.w - 1;
    g.buildRoom(x0, x0, x1, x1);
    const mid = gridSize / 2 - 1; // Core occupies mid..mid+1
    g.setKind(g.index(mid, x1), TileKind.Airlock);

    const coreX = this.station.originX + mid + 1;
    const coreZ = this.station.originZ + mid + 1;
    this.coreEid = this.sim.spawn('building', 'core', coreX, coreZ);
    g.placeBuilding(this.coreEid, mid, mid, 2, 2, true);

    this.station.rooms.update();
    const room = this.station.rooms.roomId[g.index(x0 + 1, x0 + 1)];
    if (room >= 0) this.station.atmosphere.fillRoom(room, 1);

    const c = this.config;
    this.hopperId = this.salvage.hoppers.addHopper({
      x: coreX,
      z: coreZ,
      radius: c.coreStandoff + c.coreCaptureMargin,
      addTargetRadius: true,
    });
    this.syncWalls();
    this.syncFloors();
    this.reconcileEmitters();
    this.power.sync();
    // One starter drone (config); every other drone is ordered by the player (Core menu -> 'core.buildDrone').
    for (let i = 0; i < this.drones.tuning.startingDrones; i++) this.drones.spawnDrone();
    this.seedDebris();
  }

  /** 'core' behaviour: the Core's capped output (catches) and its fabrication input. */
  private attachCore(ctx: SimContext, eid: number): void {
    setBox(ctx.world, eid, 'output', makeBox({ caps: this.coreCaps, priority: OUTPUT_PRIORITY }));
    setBox(ctx.world, eid, 'input', makeBox({ caps: {}, priority: this.drones.tuning.droneOrderPriority }));
  }

  /** 'storage' behaviour: a single-type crate sized by the def's `storageCapacity` stat. */
  private attachStorage(ctx: SimContext, eid: number, def: SpawnableDef): void {
    const capacity = Math.max(1, Math.floor(ctx.modifiers.getStat(def.id, 'storageCapacity')));
    setBox(ctx.world, eid, 'storage', makeBox({ capacity, filter: STORAGE_FILTER_NONE, priority: this.config.defaultStoragePriority }));
  }

  /** Scatter stream debris across the field so a new game starts mid-stream. */
  private seedDebris(): void {
    const field = this.salvage.field;
    const c = field.config;
    const n = Math.round(c.spawnRate * ((c.bounds.maxX - c.bounds.minX) / Math.max(0.1, c.driftX)) * 0.8);
    const rng = this.sim.rng;
    for (let i = 0; i < n && field.count < c.maxDebris; i++) {
      const before = field.count;
      const id = this.spawnStreamPiece();
      if (id < 0 || field.count === before) break;
      // Move it to a random point along the stream, clear of the station.
      let x = rng.range(c.bounds.minX + 2, c.bounds.maxX - 6);
      const z = this.physics.z(id);
      if (Math.abs(x - this.coreX) < 7 && Math.abs(z - this.coreZ) < 7) x -= 14;
      this.physics.teleport(id, x, z);
    }
  }

  private spawnStreamPiece(): number {
    const field = this.salvage.field;
    const before = field.list.length;
    field.spawnRandomOnStream(this.salvage.tick);
    return field.list.length > before ? field.list[field.list.length - 1]!.id : -1;
  }

  // ------------------------------------------------------------------ queries (render/UI read these)

  get coreX(): number {
    return store(this.sim.world, Position).x[this.coreEid] ?? 0;
  }
  get coreZ(): number {
    return store(this.sim.world, Position).y[this.coreEid] ?? 0;
  }

  /** The Core's main beam, or with `playerId` the beam that player holds (the main one if none of their own). */
  coreEmitter(playerId?: string): Emitter | undefined {
    const own = playerId === undefined ? undefined : this.playerBeams.find((b) => b.playerId === playerId);
    const id = own ? own.emitterId : this.emitterByEid.get(this.coreEid);
    return id === undefined ? undefined : this.salvage.tractor.getEmitter(id);
  }

  /** Players with a Core beam. */
  beamHolders(): string[] {
    return [...(this.coreOwner === null ? [] : [this.coreOwner]), ...this.playerBeams.map((b) => b.playerId)];
  }

  /** The Core beam `playerId` is using right now; undefined when others hold the only ones. */
  beamOf(playerId: string): Emitter | undefined {
    const own = this.playerBeams.find((b) => b.playerId === playerId);
    if (own) return this.salvage.tractor.getEmitter(own.emitterId);
    return this.coreOwner === null || this.coreOwner === playerId ? this.coreEmitter() : undefined;
  }

  /** Is this emitter one of the Core's beams (the main one or a co-op player's)? */
  isCoreBeam(emitterId: number): boolean {
    return emitterId === this.emitterByEid.get(this.coreEid) || this.playerBeams.some((b) => b.emitterId === emitterId);
  }

  /** Units of an item in the Core's output. */
  itemCount(item: string): number {
    return count(getBox(this.sim.world, this.coreEid, 'output'), item);
  }

  /** Units the network can supply (Core, crates, piles), excluding reserved ones. */
  stockCount(item: string): number {
    return this.drones.stock(item);
  }

  buildingDef(id: string): BuildingDef {
    return this.sim.registry.buildings.get(id);
  }

  /** Can a blueprint go here (ignores cost: materials are delivered later). */
  placementCheck(defId: string, tx: number, ty: number): PlaceCheck {
    return this.construction.canPlace(defId, tx, ty);
  }

  /** Every collector's beam range and catch zone, by eid. */
  collectorZones(): CollectorZone[] {
    const out: CollectorZone[] = [];
    const hoppers = this.salvage.hoppers;
    const tractor = this.salvage.tractor;
    for (const [eid, hid] of this.collectorHopper) {
      const h = hoppers.getHopper(hid);
      const emId = this.emitterByEid.get(eid);
      const em = emId === undefined ? undefined : tractor.getEmitter(emId);
      if (!h || !em) continue;
      out.push({ eid, x: h.x, z: h.z, range: em.range, catchRadius: h.radius, powered: !h.disabled });
    }
    return out.sort((a, b) => a.eid - b.eid);
  }

  /** Collector the Core beam is pulling its current target to, or -1 (the Core). */
  get coreRedirect(): number {
    return this.coreRedirectEid;
  }

  /** How far from the Core a player can tug debris (tiles). */
  tugRange(): number {
    return (this.coreEmitter()?.range ?? 0) * this.config.tugRangeFactor;
  }

  /** Fraction of a player's tug cooldown still to run (0 = ready). */
  tugCooldown(playerId: string): number {
    const left = (this.tugReadyAt.get(playerId) ?? 0) - this.sim.tick;
    return Math.min(1, Math.max(0, left / Math.max(1, this.config.tugCooldownTicks)));
  }

  /** Power state of a collector this tick (the Core's own beam is always powered). */
  collectorPowered(eid: number): boolean {
    if (eid === this.coreEid) return true;
    return this.power.isPowered(eid) && (this.collectorRetry.get(eid) ?? -1) <= this.sim.tick;
  }

  // ------------------------------------------------------------------ systems

  private registerSystems(): void {
    const sim = this.sim;
    sim.systems.add({
      id: 'storyteller',
      order: SystemOrder.ai - 50,
      update: (ctx) => {
        if (!this.storyteller.update(ctx.tick, ctx.rng)) return;
        const line = this.salvage.field.spawnLine;
        const [lo, hi] = this.config.wreckLaneOffset;
        const z = this.coreZ + (ctx.rng.chance(0.5) ? 1 : -1) * ctx.rng.range(lo, hi);
        const laneT = Math.min(1, Math.max(0, (z - line.az) / (line.bz - line.az)));
        const eid = this.salvage.spawnWreck('derelict_wreck', laneT);
        ctx.events.emit('salvage.wreckSpawned', { eid });
      },
    });
    sim.systems.add({ id: 'drones', order: SystemOrder.movement, update: (ctx) => this.drones.update(ctx) });
    sim.systems.add({ id: 'construction', order: SystemOrder.production, update: (ctx) => this.construction.update(ctx) });
    sim.systems.add({
      id: 'power',
      order: SystemOrder.power,
      update: (ctx) => {
        this.power.sync();
        // Collectors: the grid charges their standby draw (powerUse); add beamPower while the beam holds a piece.
        const tractor = this.salvage.tractor;
        const mods = this.sim.modifiers;
        for (const [eid, emId] of this.emitterByEid) {
          if (eid === this.coreEid) continue;
          const def = this.sim.defOf(eid);
          if (!def) continue;
          const pulling = (tractor.getEmitter(emId)?.targets.length ?? 0) > 0;
          if (pulling) this.power.addDemand(eid, mods.getStat(def.id, 'beamPower'));
        }
        this.power.tick(ctx.dt);
      },
    });
    sim.systems.add({
      id: 'salvage.pre',
      order: SystemOrder.physics - 10,
      update: () => {
        this.reconcileEmitters();
        this.assistWrecks();
        this.salvage.preStep();
      },
    });
    sim.systems.add({ id: 'physics.step', order: SystemOrder.physics, update: () => this.physics.step() });
    sim.systems.add({
      id: 'salvage.post',
      order: SystemOrder.salvage,
      update: () => {
        this.salvage.postStep();
        for (const e of this.salvage.drainEvents()) this.handleSalvageEvent(e);
        this.syncWalls();
        this.syncFloors();
        this.syncDebrisPositions();
      },
    });
    sim.systems.add({ id: 'station.atmosphere', order: SystemOrder.atmosphere, update: (ctx) => this.station.step(ctx.dt) });
    sim.systems.add({
      id: 'research',
      order: SystemOrder.research,
      update: () => {
        this.syncStorageCapacity();
        this.research.update();
      },
    });
  }

  /** Crate capacities follow research modifiers (existing crates too). Contents are never lost. */
  private syncStorageCapacity(): void {
    const mods = this.sim.modifiers;
    if (mods.version === this.storageModVersion) return;
    this.storageModVersion = mods.version;
    const w = this.sim.world;
    const b = store(w, Building);
    for (const eid of queryEntities(w, [Building, Inventory])) {
      const box = getBox(w, eid, 'storage');
      if (!box) continue;
      const def = this.sim.registry.buildings.at(b.def[eid]!);
      if (!def.behaviours.includes('storage')) continue;
      box.capacity = Math.max(1, Math.floor(mods.getStat(def.id, 'storageCapacity')));
    }
  }

  /** Put items back into the Core's output (capped); what doesn't fit is dropped beside it. */
  returnToCore(items: Record<string, number>): void {
    const out = getBox(this.sim.world, this.coreEid, 'output');
    const spill: ItemQty[] = [];
    for (const item of Object.keys(items).sort()) {
      const qty = items[item]!;
      const kept = out ? addCapped(out, item, qty) : 0;
      if (qty - kept > 0) spill.push({ item, qty: qty - kept });
    }
    const fp = this.station.grid.getBuilding(this.coreEid);
    if (spill.length > 0 && fp) this.construction.dropNear(this.station.grid.index(fp.x, fp.y), spill);
  }

  private handleSalvageEvent(e: SalvageEvent): void {
    const sim = this.sim;
    const ev = sim.events;
    switch (e.type) {
      case 'captured': {
        // A collector's catch goes into its own hold; the Core's into its output.
        const zone = this.salvage.hoppers.getHopper(e.hopperId);
        const catcher = this.catcherOf(e.hopperId);
        const out = getBox(sim.world, catcher, 'output') ?? getBox(sim.world, this.coreEid, 'output');
        const holder = getBox(sim.world, catcher, 'output') ? catcher : this.coreEid;
        const loot: ItemQty[] = [];
        const lost: ItemQty[] = [];
        for (const l of e.loot) {
          if (!l.item || l.qty <= 0) continue;
          sim.discoverItem(l.item);
          // A collector hold that has room takes the whole catch, even past its capacity (then it is
          // full and stops); the Core's output keeps its per-item caps.
          const kept = !out ? 0 : holder !== this.coreEid ? (bump(out.items, l.item, l.qty), l.qty) : addCapped(out, l.item, l.qty);
          if (kept > 0) {
            loot.push({ item: l.item, qty: kept });
            ev.emit('inventory.changed', { eid: holder, item: l.item, delta: kept, total: this.itemCount(l.item) });
          }
          if (l.qty - kept > 0) lost.push({ item: l.item, qty: l.qty - kept });
        }
        // A glinting piece's prize (T117) is never lost to the caps: what doesn't fit lands beside the Core.
        if (e.prize) {
          const { item, qty } = e.prize;
          sim.discoverItem(item);
          this.returnToCore({ [item]: qty });
          loot.push({ item, qty });
          ev.emit('salvage.jackpot', { item, qty, x: e.x, z: e.z });
        }
        ev.emit('salvage.captured', { eid: e.entityId, def: e.defId, x: e.x, z: e.z, quality: e.quality, loot, lost, catcher, byCollector: catcher !== this.coreEid });
        if (lost.length > 0) {
          ev.emit('inventory.overflow', { eid: holder, x: zone?.x ?? this.coreX, z: zone?.z ?? this.coreZ, lost });
        }
        break;
      }
      case 'exploded':
        ev.emit('salvage.exploded', { eid: e.entityId, def: e.defId, x: e.x, z: e.z, radius: e.radius, cause: e.cause });
        break;
      case 'beamBroken': {
        const has = this.physics.has(e.entityId);
        ev.emit('salvage.beamBroken', {
          emitterId: e.emitterId,
          eid: e.entityId,
          reason: e.reason,
          x: has ? this.physics.x(e.entityId) : NaN,
          z: has ? this.physics.z(e.entityId) : NaN,
        });
        break;
      }
      case 'hullHit': {
        const g = this.station.grid;
        const tile = e.wallId;
        if (tile < 0 || tile >= g.size || !isHullKind(g.kinds[tile])) break;
        const amount = e.source === 'impact' ? e.impulse * this.config.hullDamagePerImpulse : e.impulse;
        const destroyed = g.damage(tile, amount);
        ev.emit('salvage.hullHit', {
          tile,
          x: this.station.tileCenterX(g.xOf(tile)),
          z: this.station.tileCenterZ(g.yOf(tile)),
          amount,
          source: e.source,
          destroyed,
        });
        break;
      }
      case 'wrecked': {
        const g = this.station.grid;
        const building = e.tile >= 0 && e.tile < g.size ? g.buildingAt[e.tile]! : NO_BUILDING;
        ev.emit('salvage.wrecked', { eid: e.entityId, def: e.defId, x: e.x, z: e.z, radius: e.radius, cause: e.cause, tile: e.tile, building });
        break;
      }
      case 'despawned':
        break;
    }
  }

  /** Building whose catch zone is this hopper (the Core, or a collector). */
  private catcherOf(hopperId: number): number {
    for (const [eid, hid] of this.collectorHopper) if (hid === hopperId) return eid;
    return this.coreEid;
  }

  /**
   * Push hull colliders to physics when the structure changed: rebuilt per chunk (same chunks as
   * the platform colliders) only where hull tiles changed.
   */
  private syncWalls(): void {
    const g = this.station.grid;
    if (this.wallsGrid === g && this.wallsGridVersion === g.structureVersion) return;
    const C = Math.max(1, Math.floor(this.config.floorChunkSize));
    const cw = Math.ceil(g.width / C);
    let mask = this.wallMask;
    if (!mask || this.wallsGrid !== g || mask.length !== g.size) {
      this.physics.clearWalls();
      mask = new Uint8Array(g.size);
    }
    const dirty = new Set<number>();
    for (let i = 0; i < g.size; i++) {
      const h = isHullKind(g.kinds[i]) ? 1 : 0;
      if (mask[i] === h) continue;
      mask[i] = h;
      dirty.add(Math.floor(g.yOf(i) / C) * cw + Math.floor(g.xOf(i) / C));
    }
    for (const key of [...dirty].sort((a, b) => a - b)) {
      const x0 = (key % cw) * C;
      const y0 = Math.floor(key / cw) * C;
      this.physics.setWallChunk(key, this.station.wallRects(x0, y0, x0 + C - 1, y0 + C - 1));
    }
    this.wallMask = mask;
    this.wallsGrid = g;
    this.wallsGridVersion = g.structureVersion;
  }

  /**
   * Keep the platform colliders in step with the grid: free-drifting debris bounces off / slides
   * around the station instead of passing over it. Rebuilt per chunk (merged rects) only where
   * floor tiles changed. Debris a new tile lands on passes over it until clear.
   */
  private syncFloors(): void {
    const g = this.station.grid;
    if (this.floorGrid === g && this.floorGridVersion === g.structureVersion) return;
    const C = Math.max(1, Math.floor(this.config.floorChunkSize));
    const cw = Math.ceil(g.width / C);
    let mask = this.floorMask;
    if (!mask || this.floorGrid !== g || mask.length !== g.size) {
      this.physics.clearFloors();
      mask = new Uint8Array(g.size);
    }
    const dirty = new Set<number>();
    const added: number[] = [];
    for (let i = 0; i < g.size; i++) {
      const f = g.kinds[i] === TileKind.Floor ? 1 : 0;
      if (mask[i] === f) continue;
      mask[i] = f;
      if (f) added.push(i);
      dirty.add(Math.floor(g.yOf(i) / C) * cw + Math.floor(g.xOf(i) / C));
    }
    for (const key of [...dirty].sort((a, b) => a - b)) {
      const x0 = (key % cw) * C;
      const y0 = Math.floor(key / cw) * C;
      this.physics.setFloorChunk(key, this.station.floorRects(x0, y0, x0 + C - 1, y0 + C - 1));
    }
    if (added.length > 0) {
      const fresh = new Set(added);
      const s = this.physics.state;
      for (const d of this.salvage.field.list) {
        if (d.ghost) continue;
        const o = this.physics.slotOf(d.id) * STATE_STRIDE;
        if (this.station.circleOverlapsTiles(s[o]!, s[o + 1]!, shapeRadius(d.def.shape), (i) => fresh.has(i))) this.salvage.setGhost(d, true);
      }
    }
    this.floorMask = mask;
    this.floorGrid = g;
    this.floorGridVersion = g.structureVersion;
  }

  /** Wall + floor masks matching the current grid (after a load: the snapshot's colliders match it). */
  private markCollidersSynced(): void {
    const g = this.station.grid;
    const mask = new Uint8Array(g.size);
    const walls = new Uint8Array(g.size);
    for (let i = 0; i < g.size; i++) {
      mask[i] = g.kinds[i] === TileKind.Floor ? 1 : 0;
      walls[i] = isHullKind(g.kinds[i]) ? 1 : 0;
    }
    this.wallMask = walls;
    this.wallsGrid = g;
    this.wallsGridVersion = g.structureVersion;
    this.floorMask = mask;
    this.floorGrid = g;
    this.floorGridVersion = g.structureVersion;
  }

  private syncDebrisPositions(): void {
    const pos = store(this.sim.world, Position);
    const s = this.physics.state;
    for (const d of this.salvage.field.list) {
      const o = this.physics.slotOf(d.id) * STATE_STRIDE;
      pos.x[d.id] = s[o];
      pos.y[d.id] = s[o + 1];
      pos.rot[d.id] = s[o + 2];
    }
  }

  /** Create/update/remove emitters for every built building with the tractor_beam behaviour. */
  private reconcileEmitters(): void {
    const w = this.sim.world;
    const tractor = this.salvage.tractor;
    const b = store(w, Building);
    const pos = store(w, Position);
    const mods = this.sim.modifiers;
    const seen = new Set<number>();
    for (const eid of queryEntities(w, [Building, Position])) {
      const def = this.sim.registry.buildings.at(b.def[eid]!);
      if (!def.behaviours.includes('tractor_beam') || b.built[eid]! < 1) continue;
      seen.add(eid);
      const range = mods.getStat(def.id, 'beamRange');
      const maxForce = mods.getStat(def.id, 'beamStrength');
      const maxPullSpeed = mods.getStat(def.id, 'beamSpeed');
      const isCore = eid === this.coreEid;
      // A collector pulls one piece at a time, whatever modifiers do to beamCapacity.
      const statCap = Math.max(1, Math.round(mods.getStat(def.id, 'beamCapacity')));
      const capacity = isCore ? statCap : Math.min(statCap, this.config.collectorMaxTargets);
      const auto = mods.getStat(def.id, 'beamAuto') > 0;
      const powered = this.collectorPowered(eid);
      const x = pos.x[eid]!;
      const z = pos.y[eid]!;
      // The Core pulls to a ring just outside its hull (or a collector's zone: applyCoreRedirect);
      // a collector pulls into its own catch zone.
      // A collector keeps its catches in a small hold; once full it stops pulling and catching.
      const full = !isCore && this.collectorFull(eid);
      if (isCore) {
        const extra = Math.max(0, range - STREAM_GROWTH.fromRange);
        this.salvage.field.grow(extra * STREAM_GROWTH.width, extra * STREAM_GROWTH.out);
      }
      if (!isCore) this.syncCollectorZone(eid, x, z, powered && !full);
      const hopperX = isCore ? this.coreX : x;
      const hopperZ = isCore ? this.coreZ : z;
      const hopperStandoff = isCore ? this.coreStandoff() : 0;
      let em = this.emitterByEid.has(eid) ? tractor.getEmitter(this.emitterByEid.get(eid)!) : undefined;
      // Lost power while pulling: let go and wait a moment before retrying.
      if (em && !powered && em.targets.length > 0) {
        tractor.releaseAll(em.id);
        this.collectorRetry.set(eid, this.sim.tick + this.config.collectorRetryTicks);
      }
      if (em && full && em.targets.length > 0) tractor.releaseAll(em.id);
      if (!em) {
        const id = tractor.addEmitter({
          x,
          z,
          range,
          maxForce,
          maxPullSpeed,
          capacity,
          mode: auto ? 'auto' : 'manual',
          hopperX,
          hopperZ,
          hopperStandoff,
        });
        this.emitterByEid.set(eid, id);
        em = tractor.getEmitter(id)!;
      }
      em.range = range;
      if (!isCore) {
        em.hopperX = hopperX;
        em.hopperZ = hopperZ;
        em.hopperStandoff = hopperStandoff;
      }
      em.maxForce = maxForce;
      em.maxPullSpeed = maxPullSpeed;
      // While the Core beam is bringing a piece to this collector, it pulls nothing of its own.
      const busy = !isCore && this.isRedirectTarget(eid);
      em.capacity = powered && !full && !busy ? capacity : 0;
      // Never hold more than allowed (an older save, or a redirect landing on a busy collector):
      // let go of the newest extras.
      if (!isCore) {
        const keep = busy ? 0 : capacity;
        while (em.targets.length > keep) tractor.release(em.id, em.targets[em.targets.length - 1]!);
      }
      em.pullSpeed = eid === this.coreEid && this.coreGentle ? maxPullSpeed * this.config.gentlePullFactor : maxPullSpeed;
      if (isCore) this.syncPlayerBeams(em);
    }
    for (const [eid, id] of this.emitterByEid) {
      if (seen.has(eid) && exists(w, eid)) continue;
      tractor.removeEmitter(id);
      this.emitterByEid.delete(eid);
      this.collectorRetry.delete(eid);
      const hid = this.collectorHopper.get(eid);
      if (hid !== undefined) this.salvage.hoppers.removeHopper(hid);
      this.collectorHopper.delete(eid);
    }
    for (const [eid, until] of this.collectorRetry) if (until <= this.sim.tick) this.collectorRetry.delete(eid);
    this.applyCoreRedirect();
  }

  /**
   * Point the Core beam at its pull destination: a collector's catch zone while redirected (until
   * the target is gone or that zone is unpowered / removed), else the ring outside the Core hull.
   */
  private applyCoreRedirect(): void {
    for (const b of this.playerBeams) {
      const em = this.salvage.tractor.getEmitter(b.emitterId);
      if (em) b.redirect = this.pointCoreBeam(em, b.redirect);
    }
    const em = this.coreEmitter();
    if (!em) return;
    this.coreRedirectEid = this.pointCoreBeam(em, this.coreRedirectEid);
    this.syncTugTarget();
    // The Core's catch ring follows its catch-radius research (T114).
    const hopper = this.salvage.hoppers.getHopper(this.hopperId);
    if (hopper) hopper.radius = this.coreStandoff() + this.config.coreCaptureMargin;
  }

  /** Tugs always pull to the Core's own ring. */
  private syncTugTarget(): void {
    this.salvage.tugs.target = { x: this.coreX, z: this.coreZ, standoff: this.coreStandoff() };
  }

  /** Set one Core beam's destination; returns the redirect still in force (-1: the Core). */
  private pointCoreBeam(em: Emitter, redirect: number): number {
    let zone = redirect >= 0 ? this.collectorZone(redirect) : undefined;
    if (em.targets.length === 0 || zone?.disabled) zone = undefined;
    em.hopperX = zone ? zone.x : this.coreX;
    em.hopperZ = zone ? zone.z : this.coreZ;
    em.hopperStandoff = zone ? 0 : this.coreStandoff();
    return zone ? redirect : -1;
  }

  private isRedirectTarget(collector: number): boolean {
    return this.coreRedirectEid === collector || this.playerBeams.some((b) => b.redirect === collector);
  }

  /** Co-op players' beams follow the main beam's stats; one that holds nothing is removed. */
  private syncPlayerBeams(main: Emitter): void {
    if (this.playerBeams.length === 0) return;
    const tractor = this.salvage.tractor;
    this.playerBeams = this.playerBeams.filter((b) => {
      const em = tractor.getEmitter(b.emitterId);
      if (!em) return false;
      if (em.targets.length === 0) {
        tractor.removeEmitter(em.id);
        return false;
      }
      em.x = main.x;
      em.z = main.z;
      em.range = main.range;
      em.maxForce = main.maxForce;
      em.maxPullSpeed = main.maxPullSpeed;
      em.capacity = main.capacity;
      em.pullSpeed = b.gentle ? em.maxPullSpeed * this.config.gentlePullFactor : em.maxPullSpeed;
      return true;
    });
  }

  /**
   * The Core beam a player's grab uses: the main one if it is theirs or free, else their own extra
   * beam (created here). Two beams on one piece pool their force; the gentler pull wins.
   */
  private grabBeam(playerId: string): { em: Emitter; own: PlayerBeam | null } | undefined {
    const main = this.coreEmitter();
    if (!main) return undefined;
    const own = this.playerBeams.find((b) => b.playerId === playerId);
    if (own) return { em: this.salvage.tractor.getEmitter(own.emitterId)!, own };
    if (this.coreOwner === null || this.coreOwner === playerId || main.targets.length === 0) {
      if (this.coreOwner !== null && this.coreOwner !== playerId) this.setGentle(false);
      this.coreOwner = playerId;
      return { em: main, own: null };
    }
    const beam: PlayerBeam = { playerId, emitterId: this.salvage.tractor.addEmitter({ ...main }), gentle: false, redirect: -1 };
    this.playerBeams.push(beam);
    return { em: this.coreEmitter(playerId)!, own: beam };
  }

  /** Let go of whatever a player's beam holds (they released it, or left the game). */
  private releaseBeam(playerId: string): void {
    const tractor = this.salvage.tractor;
    const own = this.playerBeams.find((b) => b.playerId === playerId);
    if (own) {
      tractor.removeEmitter(own.emitterId);
      this.playerBeams = this.playerBeams.filter((b) => b !== own);
    } else if (this.coreOwner === null || this.coreOwner === playerId) {
      const em = this.coreEmitter();
      if (em) tractor.releaseAll(em.id);
      this.coreRedirectEid = -1;
      this.coreOwner = null;
      this.applyCoreRedirect();
    }
    delete this.sim.beams[playerId];
  }

  /**
   * Radius of the ring the Core beam stops debris on (before each piece's own radius): the config
   * standoff plus the Core's `catchRadius` research bonus (T114). Its catch zone is this + margin.
   */
  coreStandoff(): number {
    return this.config.coreStandoff + Math.max(0, this.sim.modifiers.getStat('core', 'catchRadius'));
  }

  /** A collector's hold (created on first use, so older saves get one); full = no room for more. */
  collectorHold(eid: number): ItemBox {
    let box = getBox(this.sim.world, eid, 'output');
    if (!box) {
      box = makeBox({ capacity: this.config.collectorStorage, priority: OUTPUT_PRIORITY });
      setBox(this.sim.world, eid, 'output', box);
    }
    box.capacity = this.config.collectorStorage;
    return box;
  }

  private collectorFull(eid: number): boolean {
    const box = this.collectorHold(eid);
    return total(box.items) >= (box.capacity ?? 0);
  }

  private collectorZone(eid: number): Hopper | undefined {
    const hid = this.collectorHopper.get(eid);
    return hid === undefined ? undefined : this.salvage.hoppers.getHopper(hid);
  }

  /** Create or update a collector's catch zone; an unpowered collector catches nothing. */
  private syncCollectorZone(eid: number, x: number, z: number, powered: boolean): void {
    const hoppers = this.salvage.hoppers;
    const id = this.collectorHopper.get(eid);
    let h = id === undefined ? undefined : hoppers.getHopper(id);
    if (!h) {
      const hid = hoppers.addHopper({ x, z, radius: this.config.collectorCatchRadius, instant: true });
      this.collectorHopper.set(eid, hid);
      h = hoppers.getHopper(hid)!;
    }
    h.x = x;
    h.z = z;
    h.radius = this.config.collectorCatchRadius;
    h.instant = true;
    h.disabled = !powered;
  }

  /**
   * Where a player grab on this debris should be pulled: the nearest powered, non-full collector's
   * catch zone, if that zone is nearer the piece than the Core and inside the Core beam's reach (so
   * the beam holds all the way). Undefined: pull it to the Core as usual.
   */
  private redirectCollector(debris: number, core: Emitter): number | undefined {
    // A collector's zone can't catch a glinting piece.
    if (this.salvage.field.get(debris)?.prize) return undefined;
    const x = this.physics.x(debris);
    const z = this.physics.z(debris);
    let best: number | undefined;
    let bestD2 = Infinity;
    for (const [eid, hid] of this.collectorHopper) {
      const h = this.salvage.hoppers.getHopper(hid);
      if (!h || h.disabled || !this.collectorPowered(eid)) continue;
      if (this.coreRedirectEid === eid ? core.id !== this.coreEmitter()?.id : this.playerBeams.some((b) => b.redirect === eid && b.emitterId !== core.id)) continue;
      // One piece per collector at a time: skip one already pulling its own.
      const own = this.emitterByEid.get(eid);
      if (own !== undefined && (this.salvage.tractor.getEmitter(own)?.targets.length ?? 0) > 0) continue;
      const d2 = sq(x - h.x) + sq(z - h.z);
      if (sq(h.x - core.x) + sq(h.z - core.z) > core.range * core.range) continue;
      if (d2 < bestD2 || (d2 === bestD2 && best !== undefined && eid < best)) {
        bestD2 = d2;
        best = eid;
      }
    }
    if (best === undefined) return undefined;
    const coreD2 = sq(x - this.coreX) + sq(z - this.coreZ);
    return bestD2 < coreD2 ? best : undefined;
  }

  /** Auto arrays in range drop routine work to help a manual beam hold a wreck. */
  private assistWrecks(): void {
    const tractor = this.salvage.tractor;
    for (const lock of tractor.locks.values()) {
      const d = this.salvage.field.get(lock.targetId);
      if (!d?.def.wreck) continue;
      const manual = lock.emitterIds.some((id) => tractor.getEmitter(id)?.mode === 'manual');
      if (!manual) continue;
      for (const em of tractor.emitters) {
        if (em.mode !== 'auto' || em.targets.includes(lock.targetId)) continue;
        if (em.targets.some((t) => this.salvage.field.get(t)?.def.wreck)) continue;
        const dx = this.physics.x(lock.targetId) - em.x;
        const dz = this.physics.z(lock.targetId) - em.z;
        if (dx * dx + dz * dz > em.range * em.range) continue;
        tractor.releaseAll(em.id);
        tractor.lock(em.id, lock.targetId);
      }
    }
  }

  // ------------------------------------------------------------------ commands

  private registerCommands(): void {
    const c = this.sim.commands;
    const tractor = this.salvage.tractor;
    c.register(
      'beam.aim',
      (d, cmd) => {
        const beam = this.grabBeam(cmd.playerId);
        if (!beam) return 'no core beam';
        const { em, own } = beam;
        if (d.gentle !== undefined) this.setGentle(d.gentle, own);
        if (d.entity === undefined) return;
        if (!this.salvage.field.get(d.entity)) return 'not debris';
        this.sim.beams[cmd.playerId] = { target: { ...d.target }, entity: d.entity };
        if (em.targets.includes(d.entity)) return;
        tractor.releaseAll(em.id);
        // Far out in the stream: pull it to the nearest collector's catch zone instead of the Core.
        let col = this.redirectCollector(d.entity, em) ?? -1;
        const locked = tractor.lock(em.id, d.entity);
        if (!locked) col = -1;
        if (own) own.redirect = col;
        else this.coreRedirectEid = col;
        this.applyCoreRedirect();
        if (!locked) return 'out of range';
        if (col >= 0) this.sim.events.emit('salvage.redirected', { eid: d.entity, collector: col, playerId: cmd.playerId });
      },
      { replace: true },
    );
    c.register('beam.release', (_d, cmd) => this.releaseBeam(cmd.playerId), { replace: true });
    c.register('beam.tug', (d, cmd) => {
      const em = this.coreEmitter();
      if (!em) return 'no core beam';
      if (this.sim.paused) return 'paused';
      if (this.tugCooldown(cmd.playerId) > 0) return 'beam recharging';
      if (!this.salvage.field.get(d.entity)) return 'not debris';
      const x = this.physics.x(d.entity);
      const z = this.physics.z(d.entity);
      if (hypot(x - em.x, z - em.z) > this.tugRange()) return 'out of range';
      this.syncTugTarget();
      if (!this.salvage.tug(d.entity)) return 'already held';
      this.tugReadyAt.set(cmd.playerId, this.sim.tick + this.config.tugCooldownTicks);
      const speed = Math.min(this.salvage.tuning.tugMaxSpeed, this.salvage.tuning.tugImpulse / this.physics.mass(d.entity));
      this.sim.events.emit('beam.tugged', { eid: d.entity, playerId: cmd.playerId, x, z, speed });
    });
    c.register('beam.pull', (d, cmd) => {
      const own = this.playerBeams.find((b) => b.playerId === cmd.playerId) ?? null;
      if (own || this.coreOwner === null || this.coreOwner === cmd.playerId) this.setGentle(d.gentle, own);
    });
    c.register('player.joined', (d, cmd) => void this.sim.events.emit('player.joined', { playerId: cmd.playerId, name: d.name }));
    c.register('player.left', (d, cmd) => {
      this.releaseBeam(cmd.playerId);
      this.tugReadyAt.delete(cmd.playerId);
      this.sim.events.emit('player.left', { playerId: cmd.playerId, name: d.name });
    });
    c.register('storage.configure', (d) => {
      const box = getBox(this.sim.world, d.entity, 'storage');
      if (!box || !hasComponent(this.sim.world, d.entity, Building)) return 'not a storage crate';
      if (d.priority !== undefined) {
        box.priority = Math.max(MIN_STORAGE_PRIORITY, Math.min(MAX_STORAGE_PRIORITY, Math.round(d.priority)));
      }
      if (d.filter !== undefined) {
        if (d.filter !== null && d.filter !== STORAGE_FILTER_NONE && !this.sim.registry.items.has(d.filter))
          return `unknown item '${d.filter}'`;
        box.filter = d.filter;
      }
    });
    c.register('debug.fillStorage', (d) => (this.fillStorage(d.entity) > 0 ? undefined : 'nothing to fill'));
    c.register('debug.spawnGlint', () => {
      const field = this.salvage.field;
      if (field.list.some((d) => d.prize)) return 'one is already out there';
      const { driftX, driftZ } = field.config;
      const id = field.spawn('rubble', this.coreX - 16, this.coreZ - 6, driftX, driftZ, 0.4, this.salvage.tick);
      field.get(id)!.prize = pickPrize(this.sim, this.glint);
    });
    c.register('debug.freeResearch', (d) => void (this.research.free = !!d.on));
    c.register('debug.freeBuild', (d) => void (this.construction.free = !!d.on));
    c.register('debug.setLevel', (d) => (Number.isFinite(d.level) ? this.progress.setLevel(d.level) : 'bad level'));
    c.register('debug.startFire', () => (this.production.startFire() ? undefined : 'no generator to burn'));
    this.logistics.registerCommands();
    this.construction.registerCommands(c);
    this.drones.registerCommands();
  }

  /**
   * Debug: fill a building's storage (its filter item, else what it holds, else
   * `config.debugFillItem`) to capacity, and its output to every finite cap: items it is capped
   * for, holds, or makes (recipes). Returns the units added.
   */
  fillStorage(eid: number): number {
    const w = this.sim.world;
    if (!exists(w, eid) || !hasComponent(w, eid, Building)) return 0;
    let added = 0;
    const storage = getBox(w, eid, 'storage');
    if (storage) {
      const item = storageType(storage) ?? this.config.debugFillItem;
      if (this.sim.registry.items.has(item)) {
        const room = Math.max(0, (storage.capacity ?? 0) - total(storage.items) - total(storage.in));
        if (room > 0) {
          bump(storage.items, item, room);
          added += room;
          this.sim.discoverItem(item);
        }
      }
    }
    const output = getBox(w, eid, 'output');
    if (output) {
      const def = this.sim.registry.buildings.at(store(w, Building).def[eid]!);
      const ids = new Set<string>(Object.keys(output.caps ?? {}).filter((k) => k !== '*'));
      for (const k of Object.keys(output.items)) ids.add(k);
      for (const r of this.sim.registry.recipesFor(def.id)) for (const o of r.outputs) ids.add(o.item);
      for (const item of [...ids].sort()) {
        if (!this.sim.registry.items.has(item) || !Number.isFinite(capOf(output, item))) continue;
        const n = addCapped(output, item, capOf(output, item));
        if (n > 0) {
          added += n;
          this.sim.discoverItem(item);
        }
      }
    }
    return added;
  }

  private setGentle(gentle: boolean, own: PlayerBeam | null = null): void {
    if (own) own.gentle = gentle;
    else this.coreGentle = gentle;
    const em = own ? this.salvage.tractor.getEmitter(own.emitterId) : this.coreEmitter();
    if (em) em.pullSpeed = gentle ? em.maxPullSpeed * this.config.gentlePullFactor : em.maxPullSpeed;
  }

  // ------------------------------------------------------------------ save sections

  private registerSections(): void {
    const sim = this.sim;
    sim.registerSection<StationSnapshot>({
      id: 'station',
      save: () => this.station.save(),
      load: (d) => {
        this.station.load(d);
        // Physics walls and floors come from the physics snapshot; mark them in sync with the new grid.
        this.markCollidersSynced();
      },
    });
    sim.registerSection<PhysicsState>({
      id: 'physics',
      save: () => this.physics.exportState(),
      load: (d) => {
        // Saves from before chunked walls / platform colliders: build them on the next sync.
        if (!this.physics.importState(d)) this.wallMask = this.wallsGrid = null;
        if (!d.floors) this.floorMask = this.floorGrid = null;
      },
    });
    sim.registerSection<SalvageSection>({
      id: 'salvage',
      save: () => ({
        sim: this.salvage.getState(),
        emitters: [...this.emitterByEid],
        coreEid: this.coreEid,
        hopperId: this.hopperId,
        coreGentle: this.coreGentle,
        collectorRetry: [...this.collectorRetry].sort((a, b) => a[0] - b[0]),
        collectorHoppers: [...this.collectorHopper],
        coreRedirect: this.coreRedirectEid,
        coreOwner: this.coreOwner,
        playerBeams: this.playerBeams.map((b) => ({ ...b })),
        tugReady: [...this.tugReadyAt].sort((a, b) => (a[0] < b[0] ? -1 : 1)),
      }),
      load: (d) => {
        this.salvage.setState(d.sim);
        this.emitterByEid.clear();
        for (const [eid, id] of d.emitters) this.emitterByEid.set(eid, id);
        this.coreEid = d.coreEid;
        this.hopperId = d.hopperId;
        this.coreGentle = d.coreGentle;
        this.collectorRetry.clear();
        for (const [eid, t] of d.collectorRetry) this.collectorRetry.set(eid, t);
        this.collectorHopper.clear();
        for (const [eid, hid] of d.collectorHoppers ?? []) this.collectorHopper.set(eid, hid);
        this.coreRedirectEid = d.coreRedirect ?? -1;
        this.coreOwner = d.coreOwner ?? null;
        this.playerBeams = (d.playerBeams ?? []).map((b) => ({ ...b }));
        this.tugReadyAt.clear();
        for (const [p, t] of d.tugReady ?? []) this.tugReadyAt.set(p, t);
      },
    });
    sim.registerSection<LogisticsState>({
      id: 'logistics',
      save: () => this.logistics.getState(),
      load: (d) => this.logistics.setState(d),
    });
    sim.registerSection<ConstructionState>({
      id: 'construction',
      save: () => this.construction.getState(),
      load: (d) => this.construction.setState(d),
    });
    sim.registerSection<PowerGridState>({
      id: 'power',
      save: () => this.power.getState(),
      load: (d) => this.power.setState(d),
    });
    sim.registerSection<DronesState>({
      id: 'drones',
      save: () => this.drones.getState(),
      load: (d) => this.drones.setState(d),
    });
    sim.registerSection<StorytellerState>({
      id: 'storyteller',
      save: () => this.storyteller.save(),
      load: (d) => this.storyteller.load(d),
    });
  }
}
