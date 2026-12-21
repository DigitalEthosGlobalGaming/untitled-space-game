/**
 * GameStats: feeds the item flow (T120) and the station log (T121) from sim events. Pure observer:
 * it changes no other state and draws no random numbers.
 *
 * Gained: loot kept from catches, smelter / fabricator / recycler outputs. Spent: finished
 * blueprints and drones, completed research, machine inputs, burned fuel. Hauling, refunds, piles,
 * parent rewards and discarded stacks are not production or consumption and are not counted.
 *
 * Save sections: 'stats' (flow rings) and 'log' (entries, buildings already seen, best catch).
 */
import type { EventType, SimEventMap } from '../core/events';
import { SystemOrder } from '../sim/ecs/system';
import { exists, queryEntities } from '../sim/ecs/world';
import { FlowStats, type FlowState } from '../sim/stats/flowStats';
import { StationLog, type LogKind, type LogParams, type LogState } from '../sim/stats/stationLog';
import { Building } from '../sim/ecs/components';
import { FLOW_TUNING, LOG_TUNING } from './config';
import type { Game } from './game';

interface LogSection extends LogState {
  /** null: saved before the first tick, so not set up yet. */
  seen: string[] | null;
  best: number;
}

/** Behaviours whose buildings have an output (or, for generators, a burn) rate. */
const SOURCE_BEHAVIOURS = ['smelter', 'crafter', 'recycler', 'combustion_generator', 'tractor_beam'];

export class GameStats {
  readonly flows = new FlowStats(FLOW_TUNING);
  readonly log = new StationLog(LOG_TUNING);
  private readonly game: Game;
  /** Building defs already logged as a first. null = not set up yet (new game, or an older save). */
  private seen: Set<string> | null = null;
  /** Units in the biggest catch logged. */
  private best = 0;
  private lastTick = -1;

  constructor(game: Game) {
    this.game = game;
    const sim = game.sim;
    sim.systems.add({ id: 'stats', order: SystemOrder.cleanup, update: (ctx) => this.advance(ctx.tick) });
    sim.onDespawn((eid) => this.flows.removeSource(eid));
    this.listenFlows();
    this.listenLog();
    sim.registerSection<FlowState>({ id: 'stats', save: () => this.flows.getState(), load: (d) => this.flows.setState(d) });
    sim.registerSection<LogSection>({
      id: 'log',
      save: () => ({ ...this.log.getState(), seen: this.seen && [...this.seen].sort(), best: this.best }),
      load: (d) => {
        this.log.setState(d);
        this.seen = d.seen && new Set(d.seen);
        this.best = d.best;
        this.lastTick = -1;
      },
    });
  }

  /** Events of a tick are delivered after its systems, so both logs are on the right tick by then. */
  private advance(tick: number): void {
    this.flows.advance(tick);
    // A save without a 'log' section (tick jumps, or a first tick past 0): what stands is no "first".
    if (this.seen === null || (this.lastTick >= 0 && tick !== this.lastTick + 1)) {
      this.log.clear();
      this.best = 0;
      this.seen = new Set();
      const w = this.game.sim.world;
      for (const eid of queryEntities(w, [Building])) this.seen.add(this.game.sim.defOf(eid)!.id);
      if (tick > 0) for (const id of ['platform', 'wall', 'door', 'airlock']) this.seen.add(id);
    }
    this.lastTick = tick;
  }

  // ------------------------------------------------------------------ T120

  private listenFlows(): void {
    const g = this.game;
    const ev = g.sim.events;
    const f = this.flows;
    const gain = (eid: number, items: readonly { item: string; qty: number }[]) => {
      for (const i of items) {
        f.record('gained', i.item, i.qty);
        if (exists(g.sim.world, eid)) f.recordSource(eid, i.item, i.qty);
      }
    };
    const spend = (items: readonly { item: string; qty: number }[]) => {
      for (const i of items) f.record('spent', i.item, i.qty);
    };
    ev.on('entity.spawned', (e, m) => {
      if (e.kind !== 'building' || !exists(g.sim.world, e.eid)) return;
      const def = g.sim.registry.buildings.tryGet(e.def);
      if (def?.behaviours.some((b) => SOURCE_BEHAVIOURS.includes(b))) f.addSource(e.eid, m.tick);
    });
    ev.on('salvage.captured', (e) => gain(e.catcher ?? g.coreEid, e.loot));
    ev.on('smelter.smelted', (e) => {
      spend([{ item: e.item, qty: 1 }]);
      gain(e.eid, e.outputs);
    });
    ev.on('crafter.crafted', (e) => {
      spend(g.sim.registry.recipes.tryGet(e.recipe)?.inputs ?? []);
      gain(e.eid, e.outputs);
    });
    ev.on('recycler.recycled', (e) => {
      spend([{ item: e.item, qty: 1 }]);
      gain(e.eid, e.outputs);
    });
    ev.on('generator.burned', (e) => {
      spend([{ item: e.item, qty: 1 }]);
      if (exists(g.sim.world, e.eid)) f.recordSource(e.eid, e.item, 1);
    });
    ev.on('construction.completed', (e) => spend(g.sim.registry.buildings.tryGet(e.def)?.buildCost ?? []));
    ev.on('drone.fabricated', () => spend(g.drones.robot.buildCost));
    ev.on('research.paid', (e) => spend(e.items));
  }

  // ------------------------------------------------------------------ T121

  private listenLog(): void {
    const g = this.game;
    const ev = g.sim.events;
    /** Log an event: params, position, and which params a repeat must share to merge. */
    const on = <K extends EventType<SimEventMap>>(
      type: K,
      kind: LogKind,
      map: (e: SimEventMap[K]) => { params?: LogParams; at?: { x: number; z: number }; mergeOn?: string[] } | null = () => ({}),
    ) =>
      ev.on(type, (e, m) => {
        const r = map(e);
        if (r) this.log.add(m.tick, kind, r.params, r.at, r.mergeOn);
      });
    const at = (e: { x: number; z: number }) => ({ x: e.x, z: e.z });

    on('item.discovered', 'item', (e) => ({ params: { item: e.item }, mergeOn: ['item'] }));
    on('construction.completed', 'building', (e) => {
      if (!this.seen || this.seen.has(e.def)) return null;
      this.seen.add(e.def);
      return { params: { def: e.def }, at: at(e), mergeOn: ['def'] };
    });
    on('research.completed', 'research', (e) => ({ params: { node: e.node }, mergeOn: ['node'] }));
    on('station.levelUp', 'level', (e) => ({ params: { level: e.level }, mergeOn: ['level'] }));
    on('quota.completed', 'quota', (e) => ({ params: { id: e.id, item: e.item }, mergeOn: ['id', 'item'] }));
    on('salvage.jackpot', 'jackpot', (e) => ({ params: { item: e.item, qty: e.qty }, at: at(e), mergeOn: ['item'] }));
    on('atmo.breach', 'breach', (e) => ({ at: at(e) }));
    on('atmo.sealed', 'sealed', (e) => ({ at: at(e) }));
    on('storm.ended', 'storm', (e) => ({ params: { hits: e.hits, breaches: e.breaches }, mergeOn: ['hits', 'breaches'] }));
    on('power.surge', 'surge', (e) => ({ params: { def: e.def }, at: at(e), mergeOn: ['def'] }));
    on('derelict.caught', 'derelictCaught', (e) => ({ params: { def: e.def }, at: at(e) }));
    on('derelict.left', 'derelictMissed', (e) => ({ params: { def: e.def, reason: e.reason }, mergeOn: ['reason'] }));
    on('drone.ejected', 'droneEjected', (e) => ({ at: at(e) }));
    on('drone.recovered', 'droneRecovered', (e) => ({ at: at(e) }));
    on('ejecta.lost', 'droneLost', (e) => (e.kind === 'drone' ? {} : null));
    on('drone.destroyed', 'droneDestroyed', (e) => ({ at: at(e) }));
    on('salvage.captured', 'record', (e) => {
      const qty = e.loot.reduce((n, l) => n + l.qty, 0);
      const { recordMin, recordFactor } = LOG_TUNING;
      if (qty < recordMin || qty < this.best * recordFactor) return null;
      this.best = qty;
      // The derelict gets its own entry.
      if (g.storyteller.running('derelict_signal').some((i) => i.data.eid === e.eid)) return null;
      return { params: { qty, def: e.def }, at: at(e), mergeOn: ['qty', 'def'] };
    });
  }
}
