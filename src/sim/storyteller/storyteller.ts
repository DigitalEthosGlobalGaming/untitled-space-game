/**
 * Storyteller: the parent AI's hand on the world.
 *
 * Two jobs:
 * - The routine wreck beat (`update`): a derelict wreck drifts by every few minutes (seeded).
 * - Story events (`tickEvents`, T97–T99): EventDefs (content/base/events.ts) run by runners the
 *   game registers per behaviour id. One event runs at a time (debug triggers excepted), always
 *   with a cooldown (`minGapTicks`) after the last one ended. Random picks wait for
 *   `firstEventTick`, each def's `minTick`, `cooldownTicks` and `params.minTier` (parent tests
 *   passed), and the runner's `canStart`. The gap between random events shrinks and storm
 *   intensity grows with `escalation()` (test tier + station size). The parent's tests and
 *   rewards queue events with `request`.
 *
 * Lifecycle of an instance: queued -> warning (`story.warning`, lead time `params.warnTicks`)
 * -> active (`story.started`) -> ended (`story.ended`, with an outcome). Ends at
 * `startTick + params.durationTicks`, or earlier when the runner's `update` returns an outcome
 * (events without a duration, like a derelict, end that way only).
 */
import type { EventBus, SimEventMap } from '../../core/events';
import type { Rng } from '../../core/rng';
import type { ContentRegistry } from '../../content/registry';
import type { EventDef } from '../../content/types';

declare module '../../core/events' {
  interface SimEventMap {
    /** An event is coming: starts at `startTick` (`warnTicks` from now). `durationTicks` -1 = ends on its own. */
    'story.warning': StoryEventPayload & { warnTicks: number; durationTicks: number };
    /** An event started. `endTick` -1 = ends on its own (e.g. a derelict leaving or being caught). */
    'story.started': StoryEventPayload & { endTick: number };
    /** An event ended. `outcome`: 'done' (ran its course) or the runner's (e.g. 'caught', 'left'). */
    'story.ended': StoryEventPayload & { outcome: string };
  }
}

export type StorySource = 'random' | 'parent' | 'debug';
export type StoryData = Record<string, number | string | boolean>;

export interface StoryEventPayload {
  /** Instance id (unique per game). */
  uid: number;
  /** EventDef id. */
  id: string;
  name: string;
  source: StorySource;
  startTick: number;
  /** Escalation the event runs at (1 = base). */
  intensity: number;
  /** Runner details (direction, path, building…), also sent in the event-specific events. */
  data: StoryData;
}

export interface StoryInstance {
  uid: number;
  id: string;
  source: StorySource;
  phase: 'queued' | 'warning' | 'active';
  /** Queued: earliest tick it may begin. */
  notBefore: number;
  /** Lead time override (debug 'now' = 0); -1 = the def's `warnTicks`. */
  warnTicks: number;
  warnTick: number;
  startTick: number;
  /** -1 = ends on its own. */
  endTick: number;
  intensity: number;
  data: StoryData;
}

/** Runs one kind of event (registered per behaviour id). All hooks must be deterministic. */
export interface StoryEventRunner {
  /** Can it run now (e.g. a surge needs a generator, a storm needs walls)? Default yes. */
  canStart?(def: EventDef): boolean;
  /** Entering the warning phase: fill `inst.data` (direction, path…), emit any warning event. */
  warn?(inst: StoryInstance, def: EventDef): void;
  start(inst: StoryInstance, def: EventDef): void;
  /** Each active tick. Return an outcome to end it now. */
  update?(inst: StoryInstance, def: EventDef, tick: number): string | undefined;
  /** Ended (by duration: outcome 'done', or by `update`). Clean up and emit. */
  end(inst: StoryInstance, def: EventDef, outcome: string): void;
}

export interface StorytellerConfig {
  /** Ticks before the first routine wreck can appear (min, max). */
  firstWreck: [number, number];
  /** Ticks between routine wrecks (min, max). */
  wreckInterval: [number, number];
  /** No random story event before this tick. */
  firstEventTick: number;
  /** Ticks from one event's end to the next random pick (min, max), divided by escalation. */
  eventGap: [number, number];
  /** Always at least this long between an event ending and the next one starting (not debug). */
  minGapTicks: number;
  /** Nothing eligible: look again after this many ticks. */
  retryTicks: number;
  /** escalation = 1 + min(maxEscalation, tier × escalationPerTier + buildings × escalationPerBuilding). */
  escalationPerTier: number;
  escalationPerBuilding: number;
  maxEscalation: number;
}

export interface StorytellerState {
  nextWreckTick: number;
  wrecks: number;
  /** Story events (absent in older saves). */
  events?: {
    nextRandomTick: number;
    lastEndTick: number;
    lastFired: Record<string, number>;
    instances: StoryInstance[];
    nextUid: number;
  };
}

export interface StoryContext {
  tick: number;
  rng: Rng;
  events: EventBus<SimEventMap>;
  registry: ContentRegistry;
  /** Parent tests passed. */
  tier: number;
  /** Station size for escalation (finished buildings); called only when an event begins or ends. */
  buildings: () => number;
}

export class Storyteller {
  config: StorytellerConfig;
  nextWreckTick = -1;
  wrecks = 0;

  /** Called after an instance ends (the parent's survive tests and retries listen). */
  onEnded: ((inst: StoryInstance, outcome: string) => void) | undefined;

  private readonly runners = new Map<string, StoryEventRunner>();
  private nextRandomTick = -1;
  private lastEndTick = -1e9;
  private lastFired: Record<string, number> = {};
  /** Queued, warning and active instances, in creation order. */
  private instances: StoryInstance[] = [];
  private nextUid = 1;

  constructor(config: StorytellerConfig) {
    this.config = { ...config };
  }

  /** Returns true when a routine wreck should spawn this tick. */
  update(tick: number, rng: Rng): boolean {
    if (this.nextWreckTick < 0) this.nextWreckTick = tick + rng.int(...this.config.firstWreck);
    if (tick < this.nextWreckTick) return false;
    this.wrecks++;
    this.nextWreckTick = tick + rng.int(...this.config.wreckInterval);
    return true;
  }

  // ------------------------------------------------------------------ story events

  registerRunner(behaviour: string, runner: StoryEventRunner): void {
    this.runners.set(behaviour, runner);
  }

  hasRunner(def: EventDef): boolean {
    return this.runners.has(def.behaviour);
  }

  /** Escalation factor for a tier and station size (1 = base). */
  escalation(tier: number, buildings: number): number {
    const c = this.config;
    return 1 + Math.min(c.maxEscalation, Math.max(0, tier * c.escalationPerTier + buildings * c.escalationPerBuilding));
  }

  /** Instances queued, warning or running (read-only copies, oldest first). */
  list(): StoryInstance[] {
    return this.instances.map((i) => structuredClone(i));
  }

  /**
   * Live warning/active instances (of `id` if given). Runners and their listeners may update
   * `data`; nothing else should be mutated.
   */
  running(id?: string): StoryInstance[] {
    return this.instances.filter((i) => i.phase !== 'queued' && (id === undefined || i.id === id));
  }

  /** Is an instance of `id` queued, warning or active? */
  isPending(id: string): boolean {
    return this.instances.some((i) => i.id === id);
  }

  /** Tick of the next random pick (-1: not yet scheduled). */
  get nextRandomPick(): number {
    return this.nextRandomTick;
  }

  /**
   * Queue an event (parent test, reward, debug). It begins when no other event runs and the
   * cooldown has passed (debug: at once). `warnTicks` overrides the def's lead time.
   * Returns the instance uid, or an error string.
   */
  request(
    registry: ContentRegistry,
    id: string,
    opts: { tick: number; delayTicks?: number; source: StorySource; warnTicks?: number },
  ): number | string {
    const def = registry.events.tryGet(id);
    if (!def) return `unknown event '${id}'`;
    if (!this.hasRunner(def)) return `event '${id}' has no runner`;
    if (opts.source === 'debug' && this.runners.get(def.behaviour)!.canStart?.(def) === false) return `event '${id}' cannot start now`;
    const inst: StoryInstance = {
      uid: this.nextUid++,
      id,
      source: opts.source,
      phase: 'queued',
      notBefore: opts.tick + Math.max(0, opts.delayTicks ?? 0),
      warnTicks: opts.warnTicks ?? -1,
      warnTick: -1,
      startTick: -1,
      endTick: -1,
      intensity: 1,
      data: {},
    };
    this.instances.push(inst);
    return inst.uid;
  }

  /** Advance story events one tick. */
  tickEvents(ctx: StoryContext): void {
    const { tick } = ctx;
    if (this.nextRandomTick < 0) this.nextRandomTick = Math.max(tick, this.config.firstEventTick);

    // Running instances first (warning -> active -> ended). Ending replaces `instances` with a
    // filtered copy, so iterating the current array stays safe.
    for (const inst of this.instances) {
      if (inst.phase === 'queued') continue;
      const def = ctx.registry.events.get(inst.id);
      const runner = this.runners.get(def.behaviour)!;
      if (inst.phase === 'warning' && tick >= inst.startTick) this.start(inst, def, runner, ctx);
      if (inst.phase !== 'active') continue;
      const outcome = runner.update?.(inst, def, tick);
      if (outcome !== undefined) this.end(inst, def, runner, outcome, ctx);
      else if (inst.endTick >= 0 && tick >= inst.endTick) this.end(inst, def, runner, 'done', ctx);
    }

    // Queued requests: debug begins at once; others wait for a quiet station and the cooldown.
    for (const inst of this.instances) {
      if (inst.phase !== 'queued' || tick < inst.notBefore) continue;
      const def = ctx.registry.events.get(inst.id);
      const runner = this.runners.get(def.behaviour)!;
      if (inst.source !== 'debug' && !this.quiet(tick)) continue;
      if (runner.canStart?.(def) === false) {
        if (inst.source === 'debug') this.instances = this.instances.filter((i) => i !== inst);
        continue;
      }
      this.begin(inst, def, runner, ctx);
    }

    // Random pick.
    if (tick >= this.nextRandomTick && this.quiet(tick) && !this.instances.some((i) => i.phase === 'queued')) {
      const def = this.pickRandom(ctx);
      if (!def) this.nextRandomTick = tick + this.config.retryTicks;
      else {
        const uid = this.request(ctx.registry, def.id, { tick, source: 'random' });
        const inst = this.instances.find((i) => i.uid === uid)!;
        this.begin(inst, def, this.runners.get(def.behaviour)!, ctx);
        // The real gap is set when it ends; until then nothing else is picked (not quiet).
        this.nextRandomTick = tick + this.config.retryTicks;
      }
    }
  }

  /** No event warning or running, and the cooldown since the last one has passed. */
  private quiet(tick: number): boolean {
    if (this.instances.some((i) => i.phase !== 'queued' && i.source !== 'debug')) return false;
    return tick >= this.lastEndTick + this.config.minGapTicks;
  }

  private pickRandom(ctx: StoryContext): EventDef | undefined {
    const picks: { def: EventDef; weight: number }[] = [];
    let total = 0;
    for (const def of ctx.registry.events.all()) {
      const runner = this.runners.get(def.behaviour);
      if (!runner || !(def.weight > 0)) continue;
      if (ctx.tick < def.minTick) continue;
      if (ctx.tier < num(def.params.minTier, 0)) continue;
      const last = this.lastFired[def.id];
      if (last !== undefined && ctx.tick < last + def.cooldownTicks) continue;
      if (runner.canStart?.(def) === false) continue;
      picks.push({ def, weight: def.weight });
      total += def.weight;
    }
    if (picks.length === 0) return undefined;
    let r = ctx.rng.next() * total;
    for (const p of picks) {
      r -= p.weight;
      if (r < 0) return p.def;
    }
    return picks[picks.length - 1]!.def;
  }

  private begin(inst: StoryInstance, def: EventDef, runner: StoryEventRunner, ctx: StoryContext): void {
    const warn = inst.warnTicks >= 0 ? inst.warnTicks : Math.max(0, num(def.params.warnTicks, 0));
    inst.phase = 'warning';
    inst.warnTick = ctx.tick;
    inst.startTick = ctx.tick + warn;
    inst.intensity = this.escalation(ctx.tier, ctx.buildings());
    runner.warn?.(inst, def);
    const duration = num(def.params.durationTicks, -1);
    ctx.events.emit('story.warning', { ...this.payload(inst, def), warnTicks: warn, durationTicks: duration });
    if (warn === 0) this.start(inst, def, runner, ctx);
  }

  private start(inst: StoryInstance, def: EventDef, runner: StoryEventRunner, ctx: StoryContext): void {
    inst.phase = 'active';
    inst.startTick = ctx.tick;
    const duration = num(def.params.durationTicks, -1);
    inst.endTick = duration >= 0 ? ctx.tick + duration : -1;
    runner.start(inst, def);
    ctx.events.emit('story.started', { ...this.payload(inst, def), endTick: inst.endTick });
  }

  private end(inst: StoryInstance, def: EventDef, runner: StoryEventRunner, outcome: string, ctx: StoryContext): void {
    runner.end(inst, def, outcome);
    this.instances = this.instances.filter((i) => i !== inst);
    ctx.events.emit('story.ended', { ...this.payload(inst, def), outcome });
    this.lastFired[def.id] = ctx.tick;
    if (inst.source !== 'debug') {
      this.lastEndTick = ctx.tick;
      const [lo, hi] = this.config.eventGap;
      const gap = Math.round(ctx.rng.int(lo, hi) / this.escalation(ctx.tier, ctx.buildings()));
      this.nextRandomTick = Math.max(this.nextRandomTick, ctx.tick + Math.max(this.config.minGapTicks, gap));
    }
    this.onEnded?.(inst, outcome);
  }

  private payload(inst: StoryInstance, def: EventDef): StoryEventPayload {
    return {
      uid: inst.uid,
      id: inst.id,
      name: def.name,
      source: inst.source,
      startTick: inst.startTick,
      intensity: inst.intensity,
      data: { ...inst.data },
    };
  }

  save(): StorytellerState {
    return {
      nextWreckTick: this.nextWreckTick,
      wrecks: this.wrecks,
      events: {
        nextRandomTick: this.nextRandomTick,
        lastEndTick: this.lastEndTick,
        lastFired: { ...this.lastFired },
        instances: this.instances.map((i) => structuredClone(i)),
        nextUid: this.nextUid,
      },
    };
  }

  load(s: StorytellerState): void {
    this.nextWreckTick = s.nextWreckTick;
    this.wrecks = s.wrecks;
    const e = s.events;
    this.nextRandomTick = e?.nextRandomTick ?? -1;
    this.lastEndTick = e?.lastEndTick ?? -1e9;
    this.lastFired = { ...e?.lastFired };
    this.instances = (e?.instances ?? []).map((i) => structuredClone(i));
    this.nextUid = e?.nextUid ?? 1;
  }
}

/** Numeric event param, or `fallback`. */
export function num(v: number | string | boolean | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}
