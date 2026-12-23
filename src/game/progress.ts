/**
 * GameProgress (T118/T119): the station level, the parent's quotas and the unlock timeline, wired
 * into the Game. Pure sim code.
 *
 * - `level` starts at 1 and rises by one per quota met (`station.levelUp`). The Core's look follows it.
 * - Quotas (sim/storyteller/quota.ts) run beside the parent's tests: `quota()` for the UI.
 * - System 'progress' (after 'story'), save section 'progress'.
 */
import type { QuotaDef } from '../content/types';
import { SystemOrder } from '../sim/ecs/system';
import type { Job } from '../sim/logistics/logistics';
import { QuotaSystem, type ActiveQuota, type QuotaState } from '../sim/storyteller/quota';
import { SIM_DT } from '../sim/world';
import { QUOTA_TUNING, type GameOptions } from './config';
import type { Game } from './game';
import { UnlockTimeline, type UnlockEntry } from './timeline';

declare module '../core/events' {
  interface SimEventMap {
    /** The station reached a new level (a quota was met). */
    'station.levelUp': { level: number };
  }
}

export interface ProgressState {
  level: number;
  quotas: QuotaState;
  timeline: UnlockEntry[];
  lastTestTick: number;
}

/** Highest level the debug control sets (the Core's look settles before it). */
export const MAX_DEBUG_LEVEL = 12;

export class GameProgress {
  readonly quotas: QuotaSystem;
  readonly timeline: UnlockTimeline;
  private readonly game: Game;
  private lvl = 1;
  /** Tick a test last started or passed (-1: never). */
  private lastTestTick = -1;

  constructor(game: Game, opts: GameOptions) {
    this.game = game;
    const sim = game.sim;
    const tuning = { ...QUOTA_TUNING, ...opts.quotas };
    this.quotas = new QuotaSystem({
      registry: sim.registry,
      events: sim.events,
      dt: SIM_DT,
      tuning: { ...tuning, enabled: tuning.enabled && game.parent.tuning.enabled },
      host: {
        isTestPassed: (test) => sim.research.isTestPassed(test),
        isResearched: (node) => sim.research.isUnlocked(node),
        lastTestTick: () => (this.lastTestTick < 0 ? -Infinity : this.lastTestTick),
        complete: (def) => this.reward(def),
      },
    });
    this.timeline = new UnlockTimeline(sim.events);

    const ev = sim.events;
    ev.on('salvage.captured', (e) => {
      // Loot a full Core couldn't keep was still brought in: it counts, so a full Core never stalls a scrap quota.
      if (!e.byCollector) this.quotas.onCoreCatch([...e.loot, ...e.lost]);
      else if (e.catcher !== undefined) this.quotas.onProduced(e.catcher, e.loot);
    });
    ev.on('crafter.crafted', (e) => this.quotas.onProduced(e.eid, e.outputs));
    ev.on('smelter.smelted', (e) => this.quotas.onProduced(e.eid, e.outputs));
    ev.on('parent.testStarted', (_e, x) => void (this.lastTestTick = x.tick));
    ev.on('parent.testPassed', (_e, x) => void (this.lastTestTick = x.tick));
    ev.on('quota.started', (e) => this.sayLine('quotaStarted', sim.registry.quotas.tryGet(e.id)?.startLine));
    ev.on('quota.completed', (e) => this.sayLine('quotaCompleted', sim.registry.quotas.tryGet(e.id)?.passLine));
    sim.onDespawn((eid) => this.quotas.onRemoved(eid));

    sim.systems.add({ id: 'progress', order: SystemOrder.ai - 39, update: (ctx) => this.quotas.update(ctx.tick) });
    sim.registerSection<ProgressState>({
      id: 'progress',
      save: () => ({ level: this.lvl, quotas: this.quotas.getState(), timeline: this.timeline.getState(), lastTestTick: this.lastTestTick }),
      load: (d) => {
        this.lvl = d.level;
        this.quotas.setState(d.quotas);
        this.timeline.setState(d.timeline);
        this.lastTestTick = d.lastTestTick;
      },
    });
  }

  /** Station level (1 = a new station). */
  get level(): number {
    return this.lvl;
  }

  /** The active quota for the UI, or null. */
  quota(): ActiveQuota | null {
    return this.quotas.active();
  }

  /** Item drones should bring to the Core ahead of crates (the active quota's). */
  get wantedItem(): string | null {
    return this.quotas.item;
  }

  /** Logistics hook: a drone handed over `qty` units of `job`; `lost` of them didn't fit in the full Core. */
  onDelivered(job: Readonly<Job>, qty: number, lost = 0): void {
    const g = this.game;
    if (lost > 0) g.sim.events.emit('inventory.overflow', { eid: g.coreEid, x: g.coreX, z: g.coreZ, lost: [{ item: job.item, qty: lost }] });
    if (job.from >= 0 && job.fromBox === 'output') this.quotas.onDelivered(job.from, job.item, qty, job.to === g.coreEid);
  }

  /** Debug ('debug.setLevel'): jump to a station level. Quotas are not touched. */
  setLevel(level: number): void {
    const next = Math.max(1, Math.min(MAX_DEBUG_LEVEL, Math.round(level)));
    const up = next > this.lvl;
    this.lvl = next;
    if (up) this.game.sim.events.emit('station.levelUp', { level: next });
  }

  private reward(def: QuotaDef): void {
    const { items, research } = def.reward;
    if (items?.length) this.game.story.giveItems(items);
    for (const n of research ?? []) this.game.sim.completeResearch(n);
    this.lvl++;
    this.game.sim.events.emit('station.levelUp', { level: this.lvl });
  }

  private sayLine(key: 'quotaStarted' | 'quotaCompleted', text: string | undefined): void {
    this.game.parent.say(key, { important: true, ...(text ? { text, mood: key === 'quotaStarted' ? ('testing' as const) : ('approving' as const) } : {}) });
  }
}
