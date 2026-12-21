/**
 * Game: assembles the Sim with the salvage slice's features (station grid, physics, salvage,
 * Core inventory, tractor arrays, storyteller) and registers their systems, commands and save
 * sections. Pure sim code: never imports three.js. The renderer reads `game.*` state; all player
 * actions arrive as commands.
 *
 * Tick order (SystemOrder bands):
 *   50  storyteller        — maybe spawn a derelict wreck
 *   290 salvage.pre        — sync emitters with tractor buildings, wreck assist, stream + beam forces
 *   300 physics.step       — Rapier step (substeps), wall-hit collection
 *   350 salvage.post       — hull hits, explosions, captures -> Core inventory, despawns, ECS sync
 *   700 station.atmosphere — rooms + gas
 */
import { loadBaseContent } from '../content';
import type { BuildingDef, ItemQty } from '../content/types';
import { Building, Position } from '../sim/ecs/components';
import { SystemOrder } from '../sim/ecs/system';
import { exists, queryEntities, store } from '../sim/ecs/world';
import { TileKind } from '../sim/grid/tileGrid';
import { canAfford, giveInventory, Inventory, inventoryAdd, inventoryCount, inventorySpend } from '../sim/inventory/inventory';
import { PhysicsWorld, STATE_STRIDE, type PhysicsState } from '../sim/physics/physicsWorld';
import { initRapier } from '../sim/physics/rapier';
import { salvageContentFromRegistry } from '../sim/salvage/content';
import { SalvageSim, type SalvageSimState } from '../sim/salvage/salvageSim';
import type { Emitter } from '../sim/salvage/tractorBeam';
import type { CatchQuality, SalvageEvent } from '../sim/salvage/types';
import { Station, isHullKind, type StationSnapshot } from '../sim/station/station';
import { Storyteller, type StorytellerState } from '../sim/storyteller/storyteller';
import { Sim } from '../sim/world';
import { GAME_CONFIG, GAME_SALVAGE_TUNING, GAME_STREAM, type GameConfig, type GameOptions } from './config';

// ------------------------------------------------------------------ events & commands

declare module '../core/events' {
  interface SimEventMap {
    'salvage.captured': { eid: number; def: string; x: number; z: number; quality: CatchQuality; loot: ItemQty[] };
    'salvage.exploded': { eid: number; def: string; x: number; z: number; radius: number; cause: 'overpull' | 'impact' };
    'salvage.beamBroken': { emitterId: number; eid: number; reason: 'range' | 'overload' | 'destroyed'; x: number; z: number };
    'salvage.hullHit': { tile: number; x: number; z: number; amount: number; source: 'impact' | 'explosion'; destroyed: boolean };
    'salvage.wreckSpawned': { eid: number };
    'inventory.changed': { eid: number; item: string; delta: number; total: number };
    'building.placed': { eid: number; building: string; tx: number; ty: number };
  }
}

declare module '../net/commands' {
  interface CommandPayloads {
    /** Change the Core beam's pull speed while holding a target. */
    'beam.pull': { gentle: boolean };
    /** Build a tractor array on a vacuum tile near the hull (tile coords). */
    'build.placeTractorArray': { x: number; y: number };
  }
}

export const TRACTOR_ARRAY = 'tractor_array';

export interface PlacementCheck {
  /** Location is valid (ignoring cost). */
  valid: boolean;
  affordable: boolean;
  reason?: string;
  cost: readonly ItemQty[];
}

interface SalvageSection {
  sim: SalvageSimState;
  emitters: [number, number][];
  coreEid: number;
  hopperId: number;
  coreGentle: boolean;
}

export class Game {
  readonly sim: Sim;
  readonly station: Station;
  readonly physics: PhysicsWorld;
  readonly salvage: SalvageSim;
  readonly storyteller: Storyteller;
  readonly config: GameConfig;

  coreEid = -1;
  hopperId = -1;
  /** Tractor building entity -> emitter id. */
  readonly emitterByEid = new Map<number, number>();
  coreGentle = false;

  private wallsGridVersion = -1;
  private wallsGrid: unknown = null;

  /** Requires Rapier to be initialised; prefer `Game.create`. */
  constructor(opts: GameOptions) {
    this.config = { ...GAME_CONFIG, ...opts.config };
    const { registry, behaviours } = loadBaseContent();
    this.sim = new Sim({ seed: opts.seed, registry, behaviours, components: [Inventory], now: opts.now });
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
    this.storyteller = new Storyteller(opts.storyteller);

    this.registerSystems();
    this.registerCommands();
    this.registerSections();
  }

  static async create(opts: GameOptions): Promise<Game> {
    await initRapier();
    return new Game(opts);
  }

  dispose(): void {
    this.physics.dispose();
  }

  // ------------------------------------------------------------------ setup

  /** Build the starter station and the Core. Call once for a fresh game (not before loading). */
  newGame(): void {
    const { gridSize, stationSize } = this.config;
    const g = this.station.grid;
    const x0 = (gridSize - stationSize) / 2;
    const x1 = x0 + stationSize - 1;
    g.buildRoom(x0, x0, x1, x1);
    const mid = gridSize / 2 - 1; // Core occupies mid..mid+1
    g.setKind(g.index(mid, x1), TileKind.Airlock);

    const coreX = this.station.originX + mid + 1;
    const coreZ = this.station.originZ + mid + 1;
    this.coreEid = this.sim.spawn('building', 'core', coreX, coreZ);
    g.placeBuilding(this.coreEid, mid, mid, 2, 2, true);
    giveInventory(this.sim.world, this.coreEid);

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
    this.reconcileEmitters();
    this.seedDebris();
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

  coreEmitter(): Emitter | undefined {
    const id = this.emitterByEid.get(this.coreEid);
    return id === undefined ? undefined : this.salvage.tractor.getEmitter(id);
  }

  itemCount(item: string): number {
    return inventoryCount(this.sim.world, this.coreEid, item);
  }

  buildingDef(id: string): BuildingDef {
    return this.sim.registry.buildings.get(id);
  }

  placementCheck(tx: number, ty: number, building = TRACTOR_ARRAY): PlacementCheck {
    const def = this.buildingDef(building);
    const cost = def.buildCost;
    const affordable = canAfford(this.sim.world, this.coreEid, cost);
    const g = this.station.grid;
    const fail = (reason: string): PlacementCheck => ({ valid: false, affordable, reason, cost });
    if (!this.sim.isBuildingUnlocked(building)) return fail('locked');
    if (!g.inBounds(tx, ty)) return fail('out of bounds');
    if (!g.canPlaceBuilding(tx, ty, 1, 1, [TileKind.Vacuum])) return fail('occupied');
    if (this.station.distanceToStructure(tx, ty, this.config.arrayMaxDistance) > this.config.arrayMaxDistance)
      return fail('too far from the station');
    return affordable ? { valid: true, affordable, cost } : { valid: true, affordable, reason: 'cannot afford', cost };
  }

  // ------------------------------------------------------------------ systems

  private registerSystems(): void {
    const sim = this.sim;
    sim.systems.add({
      id: 'storyteller',
      order: SystemOrder.ai - 50,
      update: (ctx) => {
        if (!this.storyteller.update(ctx.tick, ctx.rng)) return;
        const line = this.salvage.field.config.spawnLine;
        const [lo, hi] = this.config.wreckLaneOffset;
        const z = this.coreZ + (ctx.rng.chance(0.5) ? 1 : -1) * ctx.rng.range(lo, hi);
        const laneT = Math.min(1, Math.max(0, (z - line.az) / (line.bz - line.az)));
        const eid = this.salvage.spawnWreck('derelict_wreck', laneT);
        ctx.events.emit('salvage.wreckSpawned', { eid });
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
        this.syncDebrisPositions();
      },
    });
    sim.systems.add({ id: 'station.atmosphere', order: SystemOrder.atmosphere, update: (ctx) => this.station.step(ctx.dt) });
  }

  private handleSalvageEvent(e: SalvageEvent): void {
    const sim = this.sim;
    const ev = sim.events;
    switch (e.type) {
      case 'captured': {
        for (const l of e.loot) {
          if (!l.item || l.qty <= 0) continue;
          inventoryAdd(sim.world, this.coreEid, l.item, l.qty);
          sim.discoverItem(l.item);
          ev.emit('inventory.changed', { eid: this.coreEid, item: l.item, delta: l.qty, total: this.itemCount(l.item) });
        }
        const loot = e.loot.filter((l) => l.item && l.qty > 0).map((l) => ({ item: l.item, qty: l.qty }));
        ev.emit('salvage.captured', { eid: e.entityId, def: e.defId, x: e.x, z: e.z, quality: e.quality, loot });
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
      case 'despawned':
        break;
    }
  }

  /** Push hull colliders to physics when the structure changed. */
  private syncWalls(): void {
    const g = this.station.grid;
    if (this.wallsGrid === g && this.wallsGridVersion === g.structureVersion) return;
    this.physics.setWalls(this.station.wallRects());
    this.wallsGrid = g;
    this.wallsGridVersion = g.structureVersion;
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
      const capacity = Math.max(1, Math.round(mods.getStat(def.id, 'beamCapacity')));
      const auto = mods.getStat(def.id, 'beamAuto') > 0;
      let em = this.emitterByEid.has(eid) ? tractor.getEmitter(this.emitterByEid.get(eid)!) : undefined;
      if (!em) {
        const id = tractor.addEmitter({
          x: pos.x[eid]!,
          z: pos.y[eid]!,
          range,
          maxForce,
          maxPullSpeed,
          capacity,
          mode: auto ? 'auto' : 'manual',
          hopperX: this.coreX,
          hopperZ: this.coreZ,
          hopperStandoff: this.config.coreStandoff,
        });
        this.emitterByEid.set(eid, id);
        em = tractor.getEmitter(id)!;
      }
      em.range = range;
      em.maxForce = maxForce;
      em.maxPullSpeed = maxPullSpeed;
      em.capacity = capacity;
      em.pullSpeed = eid === this.coreEid && this.coreGentle ? maxPullSpeed * this.config.gentlePullFactor : maxPullSpeed;
    }
    for (const [eid, id] of this.emitterByEid) {
      if (seen.has(eid) && exists(w, eid)) continue;
      tractor.removeEmitter(id);
      this.emitterByEid.delete(eid);
    }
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
        const em = this.coreEmitter();
        if (!em) return 'no core beam';
        if (d.gentle !== undefined) this.setGentle(d.gentle);
        if (d.entity === undefined) return;
        if (!this.salvage.field.get(d.entity)) return 'not debris';
        this.sim.beams[cmd.playerId] = { target: { ...d.target }, entity: d.entity };
        if (em.targets.includes(d.entity)) return;
        tractor.releaseAll(em.id);
        if (!tractor.lock(em.id, d.entity)) return 'out of range';
      },
      { replace: true },
    );
    c.register(
      'beam.release',
      (_d, cmd) => {
        const em = this.coreEmitter();
        if (em) tractor.releaseAll(em.id);
        delete this.sim.beams[cmd.playerId];
      },
      { replace: true },
    );
    c.register('beam.pull', (d) => this.setGentle(d.gentle));
    c.register('build.placeTractorArray', (d) => {
      const check = this.placementCheck(d.x, d.y);
      if (!check.valid) return check.reason ?? 'invalid';
      if (!inventorySpend(this.sim.world, this.coreEid, check.cost)) return 'cannot afford';
      for (const k of check.cost) {
        this.sim.events.emit('inventory.changed', { eid: this.coreEid, item: k.item, delta: -k.qty, total: this.itemCount(k.item) });
      }
      const eid = this.sim.spawn('building', TRACTOR_ARRAY, this.station.tileCenterX(d.x), this.station.tileCenterZ(d.y));
      this.station.grid.placeBuilding(eid, d.x, d.y, 1, 1, true, [TileKind.Vacuum]);
      this.reconcileEmitters();
      this.sim.events.emit('building.placed', { eid, building: TRACTOR_ARRAY, tx: d.x, ty: d.y });
    });
  }

  private setGentle(gentle: boolean): void {
    this.coreGentle = gentle;
    const em = this.coreEmitter();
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
        // Physics walls come from the physics snapshot; mark them in sync with the new grid.
        this.wallsGrid = this.station.grid;
        this.wallsGridVersion = this.station.grid.structureVersion;
      },
    });
    sim.registerSection<PhysicsState>({
      id: 'physics',
      save: () => this.physics.exportState(),
      load: (d) => this.physics.importState(d),
    });
    sim.registerSection<SalvageSection>({
      id: 'salvage',
      save: () => ({
        sim: this.salvage.getState(),
        emitters: [...this.emitterByEid],
        coreEid: this.coreEid,
        hopperId: this.hopperId,
        coreGentle: this.coreGentle,
      }),
      load: (d) => {
        this.salvage.setState(d.sim);
        this.emitterByEid.clear();
        for (const [eid, id] of d.emitters) this.emitterByEid.set(eid, id);
        this.coreEid = d.coreEid;
        this.hopperId = d.hopperId;
        this.coreGentle = d.coreGentle;
      },
    });
    sim.registerSection<StorytellerState>({
      id: 'storyteller',
      save: () => this.storyteller.save(),
      load: (d) => this.storyteller.load(d),
    });
  }
}
