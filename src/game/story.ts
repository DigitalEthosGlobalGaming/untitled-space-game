/**
 * GameStory: wires the storyteller's events (T97 debris storm, T98 derelict signal, T99 power
 * surge) and the parent (T95 tests, T96 lines) into the Game. Pure sim code.
 *
 * - Runners for `event_debris_storm`, `event_derelict_signal`, `event_power_surge`.
 * - System 'story' (after the routine wreck beat): story events, then the parent.
 * - Listeners: catches (parent tests, derelict caught), hull hits (storm counts, breach lines).
 * - Commands: 'power.setPriority', 'debug.triggerEvent'.
 * - Save section 'parent' (the storyteller saves in 'storyteller'; passed tests in 'core').
 *
 * Events for the UI (all payloads below):
 *   story.warning / story.started / story.ended            (storyteller.ts, every event)
 *   storm.warning / storm.started / storm.ended
 *   derelict.announced / derelict.arrived / derelict.caught / derelict.left
 *   power.surgeWarning / power.surge / power.surgeEnded / power.priorityChanged
 *   parent.testStarted / parent.testProgress / parent.testPassed / parent.chainComplete / parent.says  (parent.ts)
 */
import { atan2, cos, hypot, sin } from '../core/dmath';
import { PARENT_LINES } from '../content/base/parentLines';
import type { EventDef, ItemQty } from '../content/types';
import { Building, Position } from '../sim/ecs/components';
import { SystemOrder } from '../sim/ecs/system';
import { exists, hasComponent, queryEntities, store } from '../sim/ecs/world';
import { count, getBox, Inventory } from '../sim/inventory/inventory';
import { POWER_PRIORITY_MAX, POWER_PRIORITY_MIN } from '../sim/power/powerGrid';
import { isHullKind } from '../sim/station/station';
import { ParentSystem, type ParentState } from '../sim/storyteller/parent';
import { num, type StoryEventRunner, type StoryInstance } from '../sim/storyteller/storyteller';
import { PARENT_TUNING, type GameOptions } from './config';
import type { Game } from './game';

declare module '../core/events' {
  interface SimEventMap {
    /**
     * A debris storm is coming. Debris travels along (dirX, dirZ) (unit vector; `angle` = its
     * atan2), from around (fromX, fromZ), in a band `spread` tiles to either side of the Core.
     */
    'storm.warning': StormPayload & { warnTicks: number };
    'storm.started': StormPayload & { endTick: number };
    /** `hits` = hull hits during the storm (any debris), `breaches` = hull tiles destroyed. */
    'storm.ended': { uid: number; hits: number; breaches: number; spawned: number };
    /**
     * A derelict will arrive at `arriveTick` (`etaTicks` from now) at (entryX, entryZ), drifting
     * straight at (vx, vz) tiles/s; it leaves the field around (exitX, exitZ) at `leaveTick`
     * unless caught. `lifetimeTicks`: removed after this long if no beam holds it.
     */
    'derelict.announced': DerelictPath & { etaTicks: number };
    'derelict.arrived': DerelictPath & { eid: number };
    'derelict.caught': { uid: number; eid: number; def: string; x: number; z: number; loot: ItemQty[] };
    /** Not caught: 'left' = drifted out of the field, 'expired' = lifetime ran out, 'destroyed' = broke up / exploded. */
    'derelict.left': { uid: number; eid: number; def: string; reason: 'left' | 'expired' | 'destroyed' };
    /** A generator is about to surge (`startTick`). Never the Core. */
    'power.surgeWarning': SurgePayload & { startTick: number };
    /** The generator is shut down (supply 0, sparking) until `endTick`. */
    'power.surge': SurgePayload & { endTick: number };
    /** Supply back (`restored` false: the generator was removed meanwhile). */
    'power.surgeEnded': { uid: number; eid: number; restored: boolean };
    'power.priorityChanged': { eid: number; priority: number; playerId: string };
  }
}

declare module '../net/commands' {
  interface CommandPayloads {
    /** Power priority of a building: 0 low, 1 normal, 2 high, 3 critical. Brownouts shed low first. */
    'power.setPriority': { building: number; priority: number };
    /** Debug: start a storyteller event now (`warn`: with its normal warning lead). */
    'debug.triggerEvent': { id: string; warn?: boolean };
  }
}

export interface StormPayload {
  uid: number;
  startTick: number;
  durationTicks: number;
  angle: number;
  dirX: number;
  dirZ: number;
  fromX: number;
  fromZ: number;
  spread: number;
  intensity: number;
}

export interface DerelictPath {
  uid: number;
  def: string;
  arriveTick: number;
  entryX: number;
  entryZ: number;
  vx: number;
  vz: number;
  exitX: number;
  exitZ: number;
  leaveTick: number;
  lifetimeTicks: number;
}

export interface SurgePayload {
  uid: number;
  eid: number;
  def: string;
  x: number;
  z: number;
  durationTicks: number;
}

export class GameStory {
  readonly parent: ParentSystem;
  private readonly game: Game;

  constructor(game: Game, opts: GameOptions) {
    this.game = game;
    const sim = game.sim;
    this.parent = new ParentSystem({
      registry: sim.registry,
      events: sim.events,
      rng: sim.rng,
      lines: PARENT_LINES,
      tuning: { ...PARENT_TUNING, ...opts.parent, voice: { ...PARENT_TUNING.voice, ...opts.parent?.voice } },
      host: {
        countBuildings: (def) => this.countBuildings(def),
        heldItems: (item) => this.heldItems(item),
        droneCount: () => game.drones.droneCount,
        isResearched: (node) => sim.research.isUnlocked(node),
        giveItems: (items) => this.giveItems(items),
        completeResearch: (node) => sim.completeResearch(node),
        markTestPassed: (test) => void sim.research.passedTests.add(test),
        requestEvent: (id, delayTicks) => void game.storyteller.request(sim.registry, id, { tick: sim.tick, delayTicks, source: 'parent' }),
        eventPending: (id) => game.storyteller.isPending(id),
      },
    });
    const st = game.storyteller;
    st.onEnded = (inst, outcome) => this.parent.onEventEnded(inst.id, outcome);
    st.registerRunner('event_debris_storm', this.stormRunner());
    st.registerRunner('event_derelict_signal', this.derelictRunner());
    st.registerRunner('event_power_surge', this.surgeRunner());

    sim.systems.add({
      id: 'story',
      order: SystemOrder.ai - 40,
      update: (ctx) => {
        for (const r of ctx.commandResults) if (r.ok) this.parent.onActivity(ctx.tick);
        st.tickEvents({
          tick: ctx.tick,
          rng: ctx.rng,
          events: ctx.events,
          registry: ctx.registry,
          tier: this.parent.tier,
          buildings: () => queryEntities(sim.world, [Building]).length,
        });
        this.parent.update(ctx.tick);
      },
    });

    this.listen();
    this.registerCommands();
    sim.registerSection<ParentState>({
      id: 'parent',
      save: () => this.parent.getState(),
      load: (d) => this.parent.setState(d),
    });
  }

  // ------------------------------------------------------------------ parent host

  /** Finished buildings of a def. */
  countBuildings(def: string): number {
    const reg = this.game.sim.registry.buildings;
    if (!reg.has(def)) return 0;
    const idx = reg.indexOf(def);
    const b = store(this.game.sim.world, Building);
    let n = 0;
    for (const eid of queryEntities(this.game.sim.world, [Building])) if (b.def[eid] === idx) n++;
    return n;
  }

  /** Units of an item in the Core's output plus every storage crate. */
  heldItems(item: string): number {
    const w = this.game.sim.world;
    let n = this.game.itemCount(item);
    for (const eid of queryEntities(w, [Building, Inventory])) {
      const box = getBox(w, eid, 'storage');
      if (box) n += count(box, item);
    }
    return n;
  }

  /** Put reward items in the Core (overflow is dropped beside it). */
  giveItems(items: readonly ItemQty[]): void {
    const rec: Record<string, number> = {};
    for (const q of items) {
      rec[q.item] = (rec[q.item] ?? 0) + q.qty;
      this.game.sim.discoverItem(q.item);
    }
    this.game.returnToCore(rec);
  }

  private hullTiles(): number {
    const g = this.game.station.grid;
    let n = 0;
    for (let i = 0; i < g.size; i++) if (isHullKind(g.kinds[i])) n++;
    return n;
  }

  // ------------------------------------------------------------------ listeners

  private listen(): void {
    const g = this.game;
    const ev = g.sim.events;
    ev.on('salvage.captured', (e) => {
      this.parent.onCatch(e.def);
      for (const inst of g.storyteller.running('derelict_signal')) {
        if (inst.data.eid !== e.eid || inst.data.caught) continue;
        inst.data.caught = true;
        ev.emit('derelict.caught', { uid: inst.uid, eid: e.eid, def: e.def, x: e.x, z: e.z, loot: e.loot.map((l) => ({ ...l })) });
        this.parent.say('derelictCaught', { important: true });
      }
    });
    ev.on('salvage.hullHit', (e) => {
      for (const inst of g.storyteller.running('debris_storm')) {
        if (inst.phase !== 'active') continue;
        inst.data.hits = num(inst.data.hits, 0) + 1;
        if (e.destroyed) inst.data.breaches = num(inst.data.breaches, 0) + 1;
      }
      if (e.destroyed) this.parent.say('hullBreach');
    });
    const broke = (eid: number) => {
      for (const inst of g.storyteller.running('derelict_signal')) if (inst.data.eid === eid) inst.data.destroyed = true;
    };
    ev.on('salvage.wrecked', (e) => broke(e.eid));
    ev.on('salvage.exploded', (e) => broke(e.eid));
  }

  // ------------------------------------------------------------------ commands

  private registerCommands(): void {
    const sim = this.game.sim;
    const c = sim.commands;
    c.register('power.setPriority', (d, cmd) => {
      const w = sim.world;
      if (!exists(w, d.building) || !hasComponent(w, d.building, Building)) return 'not a building';
      if (!Number.isFinite(d.priority)) return 'bad priority';
      const p = Math.max(POWER_PRIORITY_MIN, Math.min(POWER_PRIORITY_MAX, Math.round(d.priority)));
      store(w, Building).priority[d.building] = p;
      sim.events.emit('power.priorityChanged', { eid: d.building, priority: p, playerId: cmd.playerId });
    });
    c.register('debug.triggerEvent', (d) => {
      const r = this.game.storyteller.request(sim.registry, d.id, { tick: sim.tick, source: 'debug', ...(d.warn ? {} : { warnTicks: 0 }) });
      return typeof r === 'string' ? r : undefined;
    });
  }

  // ------------------------------------------------------------------ T97 debris storm

  private stormRunner(): StoryEventRunner {
    const g = this.game;
    const sim = g.sim;
    return {
      canStart: (def) => this.hullTiles() >= num(def.params.minWalls, 0),
      warn: (inst, def) => {
        const p = def.params;
        const c = g.salvage.field.config;
        const base = atan2(c.driftZ, c.driftX);
        const arc = num(p.arc, 1);
        const angle = base + sim.rng.range(-arc, arc);
        const dirX = cos(angle);
        const dirZ = sin(angle);
        const dist = num(p.spawnDistance, 30);
        Object.assign(inst.data, {
          angle,
          dirX,
          dirZ,
          fromX: g.coreX - dirX * dist,
          fromZ: g.coreZ - dirZ * dist,
          spread: num(p.spread, 5),
          acc: 0,
          hits: 0,
          breaches: 0,
          spawned: 0,
        });
        const warnTicks = inst.startTick - sim.tick;
        sim.events.emit('storm.warning', { ...this.stormPayload(inst, def), warnTicks });
        this.parent.say('stormWarning', { important: true });
      },
      start: (inst, def) => {
        sim.events.emit('storm.started', { ...this.stormPayload(inst, def), endTick: inst.endTick });
      },
      update: (inst, def) => {
        this.stormSpawn(inst, def);
        return undefined;
      },
      end: (inst) => {
        const d = inst.data;
        sim.events.emit('storm.ended', { uid: inst.uid, hits: num(d.hits, 0), breaches: num(d.breaches, 0), spawned: num(d.spawned, 0) });
        this.parent.say('stormEnded', { important: true });
      },
    };
  }

  private stormPayload(inst: StoryInstance, def: EventDef): StormPayload {
    const d = inst.data;
    return {
      uid: inst.uid,
      startTick: inst.startTick,
      durationTicks: num(def.params.durationTicks, 0),
      angle: num(d.angle, 0),
      dirX: num(d.dirX, 1),
      dirZ: num(d.dirZ, 0),
      fromX: num(d.fromX, 0),
      fromZ: num(d.fromZ, 0),
      spread: num(d.spread, 0),
      intensity: inst.intensity,
    };
  }

  /** Spawn this tick's storm debris: a band aimed along the storm heading, through the Core. */
  private stormSpawn(inst: StoryInstance, def: EventDef): void {
    const g = this.game;
    const rng = g.sim.rng;
    const p = def.params;
    const d = inst.data;
    const field = g.salvage.field;
    const defs = String(p.debris ?? 'rubble')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => field.getDef(s));
    if (defs.length === 0) return;
    let acc = num(d.acc, 0) + num(p.spawnRate, 2) * inst.intensity * g.physics.dt;
    const dirX = num(d.dirX, 1);
    const dirZ = num(d.dirZ, 0);
    const spread = num(d.spread, 5);
    const b = field.bounds;
    const m = g.salvage.tuning.despawnMargin - 1;
    while (acc >= 1) {
      acc -= 1;
      const lateral = rng.range(-spread, spread);
      const x = Math.max(b.minX - m, Math.min(b.maxX + m, num(d.fromX, 0) - dirZ * lateral));
      const z = Math.max(b.minZ - m, Math.min(b.maxZ + m, num(d.fromZ, 0) + dirX * lateral));
      const speed = num(p.speed, 5) * (1 + rng.range(-1, 1) * num(p.speedJitter, 0));
      const defId = defs[rng.int(0, defs.length - 1)]!;
      const vx = dirX * speed;
      const vz = dirZ * speed;
      const id = field.spawn(defId, x, z, vx, vz, rng.range(-2, 2), g.salvage.tick, rng.range(-Math.PI, Math.PI), vx, vz);
      const inst2 = field.get(id);
      if (inst2) inst2.direct = true;
      d.spawned = num(d.spawned, 0) + 1;
    }
    d.acc = acc;
  }

  // ------------------------------------------------------------------ T98 derelict signal

  private derelictRunner(): StoryEventRunner {
    const g = this.game;
    const sim = g.sim;
    return {
      warn: (inst, def) => {
        const p = def.params;
        const c = g.salvage.field.config;
        const len = hypot(c.driftX, c.driftZ) || 1;
        const ux = c.driftX / len;
        const uz = c.driftZ / len;
        const speed = num(p.speed, 1.6);
        const side = sim.rng.chance(0.5) ? 1 : -1;
        const offset = sim.rng.range(num(p.laneMin, 7), num(p.laneMax, 11));
        const b = g.salvage.field.bounds;
        const margin = g.salvage.tuning.despawnMargin;
        // Enter on the upstream spawn line, offset sideways from the Core; drift straight downstream.
        const entryX = g.salvage.field.spawnLine.ax;
        const entryZ = Math.max(b.minZ, Math.min(b.maxZ, g.coreZ + side * offset));
        const vx = ux * speed;
        const vz = uz * speed;
        // Exit where the straight path crosses the despawn edge.
        const tx = vx > 1e-6 ? (b.maxX + margin - entryX) / vx : vx < -1e-6 ? (b.minX - margin - entryX) / vx : Infinity;
        const tz = vz > 1e-6 ? (b.maxZ + margin - entryZ) / vz : vz < -1e-6 ? (b.minZ - margin - entryZ) / vz : Infinity;
        const t = Math.min(tx, tz);
        const travelTicks = Number.isFinite(t) ? Math.ceil(t / g.physics.dt) : -1;
        Object.assign(inst.data, {
          def: String(p.debris ?? 'derelict_hulk'),
          entryX,
          entryZ,
          vx,
          vz,
          exitX: Number.isFinite(t) ? entryX + vx * t : entryX,
          exitZ: Number.isFinite(t) ? entryZ + vz * t : entryZ,
          travelTicks,
          lifetimeTicks: num(p.lifetimeTicks, 20 * 150),
          eid: -1,
          caught: false,
          destroyed: false,
        });
        sim.events.emit('derelict.announced', { ...this.derelictPath(inst), etaTicks: inst.startTick - sim.tick });
        this.parent.say('derelictAnnounced', { important: true });
      },
      start: (inst) => {
        const d = inst.data;
        const defId = String(d.def);
        const vx = num(d.vx, 0);
        const vz = num(d.vz, 0);
        const eid = g.salvage.field.spawn(defId, num(d.entryX, 0), num(d.entryZ, 0), vx, vz, 0.05, g.salvage.tick, 0, vx, vz);
        d.eid = eid;
        const pos = store(sim.world, Position);
        pos.x[eid] = num(d.entryX, 0);
        pos.y[eid] = num(d.entryZ, 0);
        sim.events.emit('derelict.arrived', { ...this.derelictPath(inst), eid });
        sim.events.emit('salvage.wreckSpawned', { eid });
      },
      update: (inst, _def, tick) => {
        const d = inst.data;
        const eid = num(d.eid, -1);
        if (d.caught) return 'caught';
        if (!g.salvage.field.get(eid)) return d.destroyed ? 'destroyed' : 'left';
        if (tick >= inst.startTick + num(d.lifetimeTicks, Infinity) && !g.salvage.tractor.locks.has(eid)) {
          g.salvage.tractor.onTargetRemoved(eid, g.salvage.tick, 'range');
          g.salvage.field.remove(eid);
          return 'expired';
        }
        return undefined;
      },
      end: (inst, _def, outcome) => {
        if (outcome === 'caught') return;
        const reason = outcome === 'expired' || outcome === 'destroyed' ? outcome : 'left';
        sim.events.emit('derelict.left', { uid: inst.uid, eid: num(inst.data.eid, -1), def: String(inst.data.def), reason });
        this.parent.say('derelictMissed', { important: true });
      },
    };
  }

  private derelictPath(inst: StoryInstance): DerelictPath {
    const d = inst.data;
    const travel = num(d.travelTicks, -1);
    return {
      uid: inst.uid,
      def: String(d.def),
      arriveTick: inst.startTick,
      entryX: num(d.entryX, 0),
      entryZ: num(d.entryZ, 0),
      vx: num(d.vx, 0),
      vz: num(d.vz, 0),
      exitX: num(d.exitX, 0),
      exitZ: num(d.exitZ, 0),
      leaveTick: travel >= 0 ? inst.startTick + travel : -1,
      lifetimeTicks: num(d.lifetimeTicks, -1),
    };
  }

  // ------------------------------------------------------------------ T99 power surge

  private surgeRunner(): StoryEventRunner {
    const g = this.game;
    const sim = g.sim;
    const pick = (inst: StoryInstance): boolean => {
      const gens = g.power.generators();
      if (gens.length === 0) return false;
      const eid = gens[sim.rng.int(0, gens.length - 1)]!;
      const pos = store(sim.world, Position);
      Object.assign(inst.data, { eid, def: sim.defOf(eid)?.id ?? '', x: pos.x[eid] ?? 0, z: pos.y[eid] ?? 0 });
      return true;
    };
    const valid = (eid: number) => exists(sim.world, eid) && g.power.generators().includes(eid);
    return {
      canStart: () => g.power.generators().length > 0,
      warn: (inst, def) => {
        if (!pick(inst)) return;
        sim.events.emit('power.surgeWarning', { ...this.surgePayload(inst, def), startTick: inst.startTick });
      },
      start: (inst, def) => {
        // The warned generator may be gone: pick another (or fizzle in update).
        if (!valid(num(inst.data.eid, -1)) && !pick(inst)) {
          inst.data.eid = -1;
          return;
        }
        const eid = num(inst.data.eid, -1);
        g.power.setOutage(eid, inst.endTick >= 0 ? inst.endTick : sim.tick + num(def.params.durationTicks, 0));
        sim.events.emit('power.surge', { ...this.surgePayload(inst, def), endTick: inst.endTick });
        this.parent.say('surgeStarted', { important: true });
      },
      update: (inst) => {
        const eid = num(inst.data.eid, -1);
        if (eid < 0) return 'fizzled';
        return exists(sim.world, eid) ? undefined : 'destroyed';
      },
      end: (inst, _def, outcome) => {
        const eid = num(inst.data.eid, -1);
        if (eid < 0) return;
        g.power.clearOutage(eid);
        sim.events.emit('power.surgeEnded', { uid: inst.uid, eid, restored: outcome === 'done' });
        if (outcome === 'done') this.parent.say('surgeEnded');
      },
    };
  }

  private surgePayload(inst: StoryInstance, def: EventDef): SurgePayload {
    const d = inst.data;
    return {
      uid: inst.uid,
      eid: num(d.eid, -1),
      def: String(d.def ?? ''),
      x: num(d.x, 0),
      z: num(d.z, 0),
      durationTicks: num(def.params.durationTicks, 0),
    };
  }
}
