/**
 * ParentSystem (T95/T96): the parent AI's tests for its spawn, and what it says.
 *
 * Tests are content (`registry.tests`, content/base/tests.ts), run in definition order, one at a
 * time. The active test's progress is measured each tick (build / hold / drones / research) or
 * counted since it started (catch / survive). When it reaches its target the test passes: the
 * reward applies (items, free research, events), research nodes gated by
 * `{ kind: 'testPassed', test }` open, and the next test starts `nextTestDelayTicks` later. After
 * the last test the chain is complete (`parent.chainComplete`); the sandbox goes on.
 *
 * Lines go through ParentVoice (rate-limited) and come out as `parent.says`.
 *
 * Everything the system needs from the game goes through `ParentHost`, so this stays sim-only.
 */
import type { EventBus, SimEventMap } from '../../core/events';
import type { Rng } from '../../core/rng';
import type { ContentRegistry } from '../../content/registry';
import type { ItemQty, ParentMood, TestCondition, TestDef, TestReward } from '../../content/types';
import { ParentVoice, type ParentVoiceState, type ParentVoiceTuning, type SayOptions } from './voice';

declare module '../../core/events' {
  interface SimEventMap {
    /** A test started. `index` is 0-based in the chain of `total`. */
    'parent.testStarted': { test: string; goal: string; progress: number; target: number; index: number; total: number };
    /** The active test's progress changed. */
    'parent.testProgress': { test: string; goal: string; progress: number; target: number };
    /**
     * A test passed and its reward applied. `revealed` = research nodes this test opened (gated by
     * `testPassed`); `reward` = the def's reward (items given, research completed, events sent).
     */
    'parent.testPassed': { test: string; goal: string; index: number; total: number; reward: TestReward; revealed: string[] };
    /** The last test passed: the chain is complete. */
    'parent.chainComplete': { passed: number };
    /** The parent speaks (station screens / the Core). Rate-limited: rare, short. */
    'parent.says': { text: string; mood?: ParentMood; key: string };
  }
}

export interface ParentTuning {
  /** Off: no tests, no lines (tests and tools). */
  enabled: boolean;
  /** Tick the first test starts (and the welcome line). */
  firstTestTick: number;
  /** Pause between a pass and the next test. */
  nextTestDelayTicks: number;
  /** No player command for this long: an 'idle' line. */
  idleTicks: number;
  voice: ParentVoiceTuning;
}

/** What the parent needs from the game. */
export interface ParentHost {
  countBuildings(def: string): number;
  /** Units of an item in the Core's output plus storage crates. */
  heldItems(item: string): number;
  droneCount(): number;
  isResearched(node: string): boolean;
  /** Reward: put items in the Core. */
  giveItems(items: readonly ItemQty[]): void;
  /** Reward: complete a research node for free. */
  completeResearch(node: string): void;
  /** Research visibility: this test is passed. */
  markTestPassed(test: string): void;
  /** Queue a storyteller event. */
  requestEvent(id: string, delayTicks: number): void;
  /** Is an instance of this storyteller event queued, warning or running? */
  eventPending(id: string): boolean;
}

export interface ActiveTest {
  id: string;
  goal: string;
  progress: number;
  target: number;
  startTick: number;
  /** 0-based position in the chain. */
  index: number;
  total: number;
}

export interface TestRecord {
  id: string;
  goal: string;
  startTick: number;
  passedTick: number;
}

export interface ParentState {
  active: { id: string; startTick: number; progress: number; counted: number; survived: boolean } | null;
  nextStartTick: number;
  history: TestRecord[];
  welcomed: boolean;
  firstCatch: boolean;
  chainComplete: boolean;
  lastActivityTick: number;
  /** Re-send the active test's event at this tick (-1 none). */
  retryTick: number;
  voice: ParentVoiceState;
}

export class ParentSystem {
  readonly tuning: ParentTuning;
  readonly voice: ParentVoice;
  private readonly registry: ContentRegistry;
  private readonly host: ParentHost;
  private readonly bus: EventBus<SimEventMap>;
  private readonly rng: Rng;

  private cur: ParentState['active'] = null;
  private nextStartTick: number;
  private records: TestRecord[] = [];
  private welcomed = false;
  private firstCatch = false;
  private complete = false;
  private lastActivityTick = 0;
  private retryTick = -1;
  private tick = 0;

  constructor(opts: {
    registry: ContentRegistry;
    host: ParentHost;
    events: EventBus<SimEventMap>;
    rng: Rng;
    lines: Readonly<Record<string, readonly { text: string; mood?: ParentMood }[]>>;
    tuning: ParentTuning;
  }) {
    this.registry = opts.registry;
    this.host = opts.host;
    this.bus = opts.events;
    this.rng = opts.rng;
    this.tuning = opts.tuning;
    this.voice = new ParentVoice(opts.lines, opts.tuning.voice);
    this.nextStartTick = opts.tuning.firstTestTick;
  }

  // ------------------------------------------------------------------ queries (UI)

  /** The active test with goal text, progress and target, or null (between tests / chain done). */
  active(): ActiveTest | null {
    const a = this.cur;
    if (!a) return null;
    const def = this.registry.tests.tryGet(a.id);
    if (!def) return null;
    return { id: a.id, goal: def.goal, progress: a.progress, target: targetOf(def.condition), startTick: a.startTick, index: this.indexOf(a.id), total: this.registry.tests.size };
  }

  /** Passed tests, oldest first. */
  history(): TestRecord[] {
    return this.records.map((r) => ({ ...r }));
  }

  /** Tests passed so far (storyteller tier). */
  get tier(): number {
    return this.records.length;
  }

  get chainComplete(): boolean {
    return this.complete;
  }

  /** Tick the next test starts while none is active (-1: none left). */
  get nextTestTick(): number {
    return this.nextTest() ? this.nextStartTick : -1;
  }

  // ------------------------------------------------------------------ inputs

  /** A debris piece was caught (any catcher). */
  onCatch(debrisDef: string): void {
    if (!this.tuning.enabled) return;
    if (!this.firstCatch) {
      this.firstCatch = true;
      this.say('firstCatch');
    }
    const a = this.cur;
    const def = a && this.registry.tests.tryGet(a.id);
    if (!a || def?.condition.kind !== 'catch') return;
    if (def.condition.debris === undefined || def.condition.debris === debrisDef) a.counted++;
  }

  /** A storyteller event instance ended. */
  onEventEnded(id: string, outcome: string): void {
    if (!this.tuning.enabled) return;
    const a = this.cur;
    const def = a && this.registry.tests.tryGet(a.id);
    if (!a || !def) return;
    if (def.condition.kind === 'survive' && def.condition.event === id) a.survived = true;
    if (def.event?.id === id && def.event.retryTicks !== undefined && outcome !== 'caught') this.retryTick = this.tick + def.event.retryTicks;
  }

  /** A player command was applied (idle tracking). */
  onActivity(tick: number): void {
    this.lastActivityTick = tick;
  }

  /** Say a line for a moment (rate-limited). */
  say(key: string, opts: SayOptions = {}): void {
    if (!this.tuning.enabled) return;
    const u = this.voice.say(key, this.tick, this.rng, opts);
    if (u) this.bus.emit('parent.says', u);
  }

  // ------------------------------------------------------------------ tick

  update(tick: number): void {
    this.tick = tick;
    if (!this.tuning.enabled) return;
    if (!this.welcomed && tick >= this.tuning.firstTestTick) {
      this.welcomed = true;
      this.lastActivityTick = Math.max(this.lastActivityTick, tick);
      this.say('welcome', { important: true });
    }
    if (!this.cur && tick >= this.nextStartTick) {
      const next = this.nextTest();
      if (next) this.start(next, tick);
    }
    const a = this.cur;
    const def = a && this.registry.tests.tryGet(a.id);
    if (a && !def) this.cur = null; // content removed the test
    if (a && def) {
      const progress = Math.min(targetOf(def.condition), this.measure(def, a));
      if (progress !== a.progress) {
        a.progress = progress;
        this.bus.emit('parent.testProgress', { test: def.id, goal: def.goal, progress, target: targetOf(def.condition) });
      }
      if (progress >= targetOf(def.condition)) this.pass(def, a, tick);
      else if (this.retryTick >= 0 && tick >= this.retryTick && def.event) {
        this.retryTick = -1;
        if (!this.host.eventPending(def.event.id)) this.host.requestEvent(def.event.id, 0);
      }
    }
    if (tick - this.lastActivityTick >= this.tuning.idleTicks) {
      this.lastActivityTick = tick;
      this.say('idle');
    }
    const u = this.voice.update(tick);
    if (u) this.bus.emit('parent.says', u);
  }

  private nextTest(): TestDef | undefined {
    const done = new Set(this.records.map((r) => r.id));
    return this.registry.tests.all().find((t) => !done.has(t.id) && t.id !== this.cur?.id);
  }

  private indexOf(id: string): number {
    return this.registry.tests.ids().indexOf(id);
  }

  private start(def: TestDef, tick: number): void {
    const a = { id: def.id, startTick: tick, progress: 0, counted: 0, survived: false };
    this.cur = a;
    this.retryTick = -1;
    a.progress = Math.min(targetOf(def.condition), this.measure(def, a));
    this.bus.emit('parent.testStarted', {
      test: def.id,
      goal: def.goal,
      progress: a.progress,
      target: targetOf(def.condition),
      index: this.indexOf(def.id),
      total: this.registry.tests.size,
    });
    this.say('testStarted', { important: true, ...(def.startLine ? { text: def.startLine, mood: 'testing' as const } : {}) });
    if (def.event) this.host.requestEvent(def.event.id, def.event.delayTicks);
  }

  private pass(def: TestDef, a: NonNullable<ParentState['active']>, tick: number): void {
    this.cur = null;
    this.retryTick = -1;
    this.records.push({ id: def.id, goal: def.goal, startTick: a.startTick, passedTick: tick });
    this.host.markTestPassed(def.id);
    const r = def.reward;
    if (r.items?.length) this.host.giveItems(r.items);
    for (const n of r.research ?? []) this.host.completeResearch(n);
    for (const e of r.events ?? []) this.host.requestEvent(e.id, e.delayTicks);
    const revealed = this.registry.research
      .all()
      .filter((n) => n.revealedBy.some((rule) => rule.kind === 'testPassed' && rule.test === def.id))
      .map((n) => n.id);
    this.bus.emit('parent.testPassed', {
      test: def.id,
      goal: def.goal,
      index: this.indexOf(def.id),
      total: this.registry.tests.size,
      reward: structuredClone(r),
      revealed,
    });
    this.say('testPassed', { important: true, ...(def.passLine ? { text: def.passLine, mood: 'approving' as const } : {}) });
    this.nextStartTick = tick + this.tuning.nextTestDelayTicks;
    if (!this.nextTest() && !this.complete) {
      this.complete = true;
      this.bus.emit('parent.chainComplete', { passed: this.records.length });
    }
  }

  private measure(def: TestDef, a: NonNullable<ParentState['active']>): number {
    const c = def.condition;
    switch (c.kind) {
      case 'build':
        return this.host.countBuildings(c.building);
      case 'hold':
        return this.host.heldItems(c.item);
      case 'catch':
        return a.counted;
      case 'survive':
        return a.survived ? 1 : 0;
      case 'research':
        return this.host.isResearched(c.node) ? 1 : 0;
      case 'drones':
        return this.host.droneCount();
    }
  }

  // ------------------------------------------------------------------ save

  getState(): ParentState {
    return {
      active: this.cur ? { ...this.cur } : null,
      nextStartTick: this.nextStartTick,
      history: this.history(),
      welcomed: this.welcomed,
      firstCatch: this.firstCatch,
      chainComplete: this.complete,
      lastActivityTick: this.lastActivityTick,
      retryTick: this.retryTick,
      voice: this.voice.getState(),
    };
  }

  setState(s: ParentState): void {
    this.cur = s.active ? { ...s.active } : null;
    this.nextStartTick = s.nextStartTick;
    this.records = s.history.map((r) => ({ ...r }));
    this.welcomed = s.welcomed;
    this.firstCatch = s.firstCatch;
    this.complete = s.chainComplete;
    this.lastActivityTick = s.lastActivityTick;
    this.retryTick = s.retryTick;
    this.voice.setState(s.voice);
  }
}

/** A condition's target (count, or 1 for yes/no conditions). */
export function targetOf(c: TestCondition): number {
  return 'count' in c ? c.count : 1;
}
