/**
 * Sim: owns the ECS world, RNG, events, commands, systems, think scheduler,
 * modifiers and the small amount of non-ECS core state (pause, research,
 * beam targets). One `step()` = one fixed 20 Hz tick.
 *
 * Feature modules add state via `registerSection()` so saves and co-op join
 * snapshots include it automatically.
 */
import { EventBus, type SimEventMap } from '../core/events';
import { Rng, type RngState } from '../core/rng';
import { ThinkScheduler, type ThinkSchedulerOptions, type ThinkSchedulerState } from '../core/thinkScheduler';
import type { BehaviourModule, BehaviourRegistry, SpawnableDef } from '../content/behaviours';
import { Modifiers, type ModifierState } from '../content/modifiers';
import type { ContentRegistry } from '../content/registry';
import { isResearchAvailable, type ResearchView } from '../content/research';
import { CommandQueue, type Command, type CommandResult, type Vec2 } from '../net/commands';
import type { ComponentDef } from './ecs/component';
import { Battery, Building, CORE_COMPONENTS, Debris, Position, Robot, Slots } from './ecs/components';
import { SystemScheduler, type EntityApi, type SimContext, type SpawnKind } from './ecs/system';
import {
  addComponent,
  createEcsWorld,
  despawn as ecsDespawn,
  exists,
  hasComponent,
  registerComponent,
  spawn as ecsSpawn,
  store,
  type EcsWorld,
} from './ecs/world';

export const SIM_HZ = 20;
export const SIM_DT = 1 / SIM_HZ;

/** A named piece of serializable state outside the ECS. */
export interface StateSection<T = unknown> {
  readonly id: string;
  /** Return JSON-serializable data (must not alias live state). */
  save(): T;
  load(data: T): void;
}

export interface SimOptions {
  seed: string | number;
  registry: ContentRegistry;
  behaviours: BehaviourRegistry;
  /** Extra components to register up front (core components are always registered). */
  components?: readonly ComponentDef[];
  capacity?: number;
  think?: ThinkSchedulerOptions;
  /** Clock for system timings (ms). Optional. */
  now?: () => number;
}

export interface ResearchStateData {
  unlocked: string[];
  queue: string[];
  active: string | null;
  /** Items delivered toward the active node. */
  delivered: Record<string, number>;
  discoveredItems: string[];
  /** Parent tests passed (research reveal gates). Absent in older saves. */
  passedTests?: string[];
}

export class ResearchState implements ResearchView {
  unlocked = new Set<string>();
  queue: string[] = [];
  active: string | null = null;
  delivered: Record<string, number> = {};
  discoveredItems = new Set<string>();
  /** Parent tests passed: research nodes gated by `testPassed` reveal once their test is in here. */
  passedTests = new Set<string>();

  isUnlocked(id: string): boolean {
    return this.unlocked.has(id);
  }
  isItemDiscovered(item: string): boolean {
    return this.discoveredItems.has(item);
  }
  isTestPassed(id: string): boolean {
    return this.passedTests.has(id);
  }
  save(): ResearchStateData {
    return {
      unlocked: [...this.unlocked],
      queue: [...this.queue],
      active: this.active,
      delivered: { ...this.delivered },
      discoveredItems: [...this.discoveredItems],
      passedTests: [...this.passedTests],
    };
  }
  load(d: ResearchStateData): void {
    this.unlocked = new Set(d.unlocked);
    this.queue = [...d.queue];
    this.active = d.active;
    this.delivered = { ...d.delivered };
    this.discoveredItems = new Set(d.discoveredItems);
    this.passedTests = new Set(d.passedTests ?? []);
  }
}

interface CoreStateData {
  paused: boolean;
  research: ResearchStateData;
  beams: Record<string, { target: Vec2; entity?: number }>;
}

export class Sim {
  readonly registry: ContentRegistry;
  readonly behaviours: BehaviourRegistry;
  readonly rng: Rng;
  readonly events = new EventBus<SimEventMap>();
  readonly commands = new CommandQueue<SimContext>();
  readonly systems: SystemScheduler;
  readonly think: ThinkScheduler;
  readonly modifiers: Modifiers;
  readonly research = new ResearchState();
  readonly entities: EntityApi;
  /** Per-player tractor beam target (salvage system reads this). */
  beams: Record<string, { target: Vec2; entity?: number }> = {};

  private _world: EcsWorld;
  private _tick = 0;
  private _paused = false;
  private lastResults: CommandResult[] = [];
  private readonly sections = new Map<string, StateSection>();
  private readonly modules = new Map<string, BehaviourModule>();
  private readonly componentDefs: ComponentDef[];
  private readonly despawnHooks: ((eid: number) => void)[] = [];
  private readonly researchRefundHooks: ((items: Record<string, number>) => void)[] = [];

  constructor(opts: SimOptions) {
    this.registry = opts.registry;
    this.behaviours = opts.behaviours;
    this.rng = new Rng(opts.seed);
    this.systems = new SystemScheduler(opts.now);
    this.think = new ThinkScheduler(opts.think);
    this.modifiers = new Modifiers(opts.registry);
    this.componentDefs = [...CORE_COMPONENTS, ...(opts.components ?? [])];
    this._world = createEcsWorld({ components: this.componentDefs, capacity: opts.capacity, registry: opts.registry });
    this.entities = {
      spawn: (kind, defId, x, y) => this.spawn(kind, defId, x, y),
      despawn: (eid) => this.despawn(eid),
    };

    for (const id of this.behaviours.ids()) this.install(this.behaviours.create(id));
    this.registerCoreSections();
    this.registerCoreCommands();
  }

  get world(): EcsWorld {
    return this._world;
  }
  get tick(): number {
    return this._tick;
  }
  get paused(): boolean {
    return this._paused;
  }
  /** Results of the commands applied during the last step. */
  get commandResults(): readonly CommandResult[] {
    return this.lastResults;
  }
  /** All component defs registered with the world (core + behaviours + options). */
  get components(): readonly ComponentDef[] {
    return this.componentDefs;
  }

  /** Queue a player command (local input, or received from the network). */
  enqueue(cmd: Command): void {
    this.commands.enqueue(cmd);
  }

  /**
   * One fixed tick. Commands for this tick are applied first (also while
   * paused, so players can keep queueing build/research orders). When not
   * paused, systems run, thinking runs, and the tick advances.
   */
  step(): void {
    this.events.tick = this._tick;
    const pre = this.context([]);
    this.lastResults = this.commands.apply(this._tick, pre);
    for (const r of this.lastResults) {
      if (!r.ok)
        this.events.emit('command.rejected', { type: r.command.type, playerId: r.command.playerId, reason: r.error ?? '' });
    }
    if (!this._paused) {
      const ctx = this.context(this.lastResults);
      this.systems.run(ctx);
      this.think.update(this._tick);
      this._tick++;
    }
    this.events.flush();
  }

  /** Context for systems / handlers at the current tick. */
  context(commandResults: readonly CommandResult[] = this.lastResults): SimContext {
    return {
      world: this._world,
      tick: this._tick,
      dt: SIM_DT,
      rng: this.rng,
      events: this.events,
      registry: this.registry,
      modifiers: this.modifiers,
      commandResults,
      think: this.think,
      entities: this.entities,
    };
  }

  // ------------------------------------------------------------ entities

  spawn(kind: SpawnKind, defId: string, x: number, y: number): number {
    const w = this._world;
    let def: SpawnableDef;
    const eid = ecsSpawn(w);
    addComponent(w, eid, Position, { x, y });
    if (kind === 'building') {
      const b = this.registry.buildings.get(defId);
      def = b;
      addComponent(w, eid, Building, { def: defId, built: 1, priority: 1 });
      if (b.inputSlots > 0 || b.outputSlots > 0) {
        addComponent(w, eid, Slots, {
          input: Array.from({ length: b.inputSlots }, () => null),
          output: Array.from({ length: b.outputSlots }, () => null),
        });
      }
      // Buildings hold no ECS Battery: stored energy (powerStorage) lives in the PowerGrid (T91).
    } else if (kind === 'robot') {
      const r = this.registry.robots.get(defId);
      def = r;
      addComponent(w, eid, Robot, { def: defId });
      addComponent(w, eid, Slots, { input: [], output: [null] });
      if (r.batteryCapacity) addComponent(w, eid, Battery, { charge: r.batteryCapacity, capacity: r.batteryCapacity });
    } else {
      const d = this.registry.debris.get(defId);
      def = d;
      addComponent(w, eid, Debris, { def: defId, hp: d.breakTime });
    }
    const ctx = this.context();
    for (const id of behaviourIdsOf(def)) this.modules.get(id)?.attach?.(ctx, eid, def);
    this.events.emit('entity.spawned', { eid, kind, def: defId });
    return eid;
  }

  /**
   * Run `fn(eid)` just before any entity is despawned (components still readable). Feature
   * modules use it to release references (job reservations, claims) synchronously, because
   * entity ids are recycled.
   */
  onDespawn(fn: (eid: number) => void): void {
    this.despawnHooks.push(fn);
  }

  despawn(eid: number): void {
    const w = this._world;
    if (!exists(w, eid)) return;
    for (const fn of this.despawnHooks) fn(eid);
    const def = this.defOf(eid);
    if (def) {
      const ctx = this.context();
      for (const id of behaviourIdsOf(def)) this.modules.get(id)?.detach?.(ctx, eid);
    }
    ecsDespawn(w, eid);
    this.events.emit('entity.despawned', { eid });
  }

  /** Building/robot/debris def for an entity, if any. */
  defOf(eid: number): SpawnableDef | undefined {
    const w = this._world;
    if (hasComponent(w, eid, Building)) return this.registry.buildings.at(store(w, Building).def[eid]!);
    if (hasComponent(w, eid, Robot)) return this.registry.robots.at(store(w, Robot).def[eid]!);
    if (hasComponent(w, eid, Debris)) return this.registry.debris.at(store(w, Debris).def[eid]!);
    return undefined;
  }

  // ------------------------------------------------------------ research & unlocks

  isBuildingUnlocked(id: string): boolean {
    const b = this.registry.buildings.tryGet(id);
    if (!b) return false;
    if (b.startsUnlocked) return true;
    return this.unlockedBy('buildings', id);
  }

  isRecipeUnlocked(id: string): boolean {
    const r = this.registry.recipes.tryGet(id);
    if (!r) return false;
    return !!r.startsUnlocked || this.unlockedBy('recipes', id);
  }

  isRobotUnlocked(id: string): boolean {
    const r = this.registry.robots.tryGet(id);
    if (!r) return false;
    return !!r.startsUnlocked || this.unlockedBy('robots', id);
  }

  /**
   * Mark a node complete: unlocks, modifiers, events. The research system calls it once every
   * cost item has been delivered (and consumed); the debug panel may call it directly, in which
   * case anything already delivered toward this node is refunded.
   */
  completeResearch(id: string): void {
    const def = this.registry.research.get(id);
    if (this.research.unlocked.has(id)) return;
    this.research.unlocked.add(id);
    if (def.modifiers.length > 0) this.modifiers.add(`research:${id}`, def.modifiers);
    this.research.queue = this.research.queue.filter((q) => q !== id);
    if (this.research.active === id) {
      this.refundDelivered();
      this.advanceResearch();
    }
    this.events.emit('research.completed', { node: id });
  }

  /**
   * Called with the items delivered toward a node that was switched away from or cancelled, so a
   * feature module can return them (the Game puts them back in the Core).
   */
  onResearchRefund(fn: (items: Record<string, number>) => void): void {
    this.researchRefundHooks.push(fn);
  }

  /** Make the next queued (still researchable) node active, or none. */
  advanceResearch(): void {
    this.research.active = null;
    this.research.delivered = {};
    while (this.research.queue.length > 0) {
      const next = this.research.queue.shift()!;
      const def = this.registry.research.tryGet(next);
      if (def && isResearchAvailable(def, this.research)) {
        this.research.active = next;
        this.events.emit('research.started', { node: next, playerId: '' });
        return;
      }
    }
  }

  private refundDelivered(): void {
    const items = this.research.delivered;
    this.research.delivered = {};
    if (Object.values(items).some((n) => n > 0)) for (const fn of this.researchRefundHooks) fn({ ...items });
  }

  discoverItem(item: string): void {
    if (this.research.discoveredItems.has(item)) return;
    this.research.discoveredItems.add(item);
    this.events.emit('item.discovered', { item });
  }

  // ------------------------------------------------------------ state sections & world replacement

  registerSection<T>(section: StateSection<T>): void {
    if (this.sections.has(section.id)) throw new Error(`State section '${section.id}' already registered`);
    this.sections.set(section.id, section as StateSection);
  }

  getSections(): ReadonlyMap<string, StateSection> {
    return this.sections;
  }

  /** Used by the save loader: swap in a restored world and tick. */
  replaceWorld(world: EcsWorld, tick: number, rngState: RngState): void {
    for (const c of this.componentDefs) registerComponent(world, c);
    this._world = world;
    this._tick = tick;
    this.rng.setState(rngState);
    this.events.clear();
    this.lastResults = [];
  }

  // ------------------------------------------------------------ internals

  private unlockedBy(key: 'buildings' | 'recipes' | 'robots', id: string): boolean {
    for (const n of this.research.unlocked) {
      if (this.registry.research.tryGet(n)?.unlocks[key]?.includes(id)) return true;
    }
    return false;
  }

  private install(m: BehaviourModule): void {
    if (this.modules.has(m.id)) return;
    this.modules.set(m.id, m);
    for (const c of m.components ?? []) {
      if (!this.componentDefs.includes(c)) this.componentDefs.push(c);
      registerComponent(this._world, c);
    }
    for (const s of m.systems ?? []) if (!this.systems.has(s.id)) this.systems.add(s);
    for (const [kind, fn] of Object.entries(m.think ?? {})) this.think.register(kind, fn);
  }

  private registerCoreSections(): void {
    this.registerSection<CoreStateData>({
      id: 'core',
      save: () => ({ paused: this._paused, research: this.research.save(), beams: structuredClone(this.beams) }),
      load: (d) => {
        this._paused = d.paused;
        this.research.load(d.research);
        this.beams = structuredClone(d.beams);
      },
    });
    this.registerSection<ModifierState>({
      id: 'modifiers',
      save: () => structuredClone(this.modifiers.getState()),
      load: (d) => this.modifiers.setState(structuredClone(d)),
    });
    this.registerSection<ThinkSchedulerState>({
      id: 'think',
      save: () => this.think.getState(),
      load: (d) => this.think.setState(d),
    });
    this.registerSection<{ pending: Command[]; nextSeq: number }>({
      id: 'commands',
      save: () => this.commands.getState(),
      load: (d) => this.commands.setState(d),
    });
  }

  /** Real handlers where state lives here; stubs that emit events for others to replace. */
  private registerCoreCommands(): void {
    const c = this.commands;
    c.register('game.pause', (_d, cmd) => {
      if (this._paused) return;
      this._paused = true;
      this.events.emit('game.paused', { playerId: cmd.playerId });
    });
    c.register('game.resume', (_d, cmd) => {
      if (!this._paused) return;
      this._paused = false;
      this.events.emit('game.resumed', { playerId: cmd.playerId });
    });
    c.register('beam.aim', (d, cmd) => {
      this.beams[cmd.playerId] = d.entity === undefined ? { target: { ...d.target } } : { target: { ...d.target }, entity: d.entity };
    });
    c.register('beam.release', (_d, cmd) => {
      delete this.beams[cmd.playerId];
    });
    // Stub: grid/construction module replaces this with real placement.
    c.register('build.place', (d, cmd) => {
      const b = this.registry.buildings.tryGet(d.building);
      if (!b) return `unknown building '${d.building}'`;
      if (b.unbuildable) return `'${d.building}' cannot be built`;
      if (!this.isBuildingUnlocked(d.building)) return `'${d.building}' is locked`;
      this.events.emit('build.requested', { playerId: cmd.playerId, building: d.building, x: d.x, y: d.y, rotation: d.rotation });
    });
    c.register('build.cancel', (d, cmd) => {
      this.events.emit('build.cancelRequested', { playerId: cmd.playerId, x: d.x, y: d.y });
    });
    c.register('building.setPriority', (d) => {
      if (!exists(this._world, d.entity) || !hasComponent(this._world, d.entity, Building)) return 'not a building';
      store(this._world, Building).priority[d.entity] = Math.max(0, Math.min(255, Math.round(d.priority)));
    });
    c.register('research.queue', (d, cmd) => {
      const err = this.checkResearchable(d.node);
      if (err) return err;
      if (this.research.active === d.node || this.research.queue.includes(d.node)) return;
      if (d.position === 'front') this.research.queue.unshift(d.node);
      else this.research.queue.push(d.node);
      this.events.emit('research.queued', { node: d.node, playerId: cmd.playerId });
      if (this.research.active === null) this.advanceResearch();
    });
    c.register('research.start', (d, cmd) => {
      const err = this.checkResearchable(d.node);
      if (err) return err;
      if (this.research.active === d.node) return;
      // The interrupted node goes back to the front of the queue; its deliveries are refunded.
      if (this.research.active !== null) {
        this.research.queue.unshift(this.research.active);
        this.refundDelivered();
      }
      this.research.queue = this.research.queue.filter((q) => q !== d.node);
      this.research.active = d.node;
      this.research.delivered = {};
      this.events.emit('research.started', { node: d.node, playerId: cmd.playerId });
    });
    c.register('research.dequeue', (d, cmd) => {
      if (this.research.active === d.node) {
        this.refundDelivered();
        this.advanceResearch();
      } else if (this.research.queue.includes(d.node)) {
        this.research.queue = this.research.queue.filter((q) => q !== d.node);
      } else return 'not queued';
      this.events.emit('research.dequeued', { node: d.node, playerId: cmd.playerId });
    });
  }

  private checkResearchable(id: string): string | undefined {
    const def = this.registry.research.tryGet(id);
    if (!def) return `unknown research '${id}'`;
    if (this.research.isUnlocked(id)) return 'already researched';
    if (!isResearchAvailable(def, this.research)) return 'not visible';
    return undefined;
  }
}

function behaviourIdsOf(def: SpawnableDef): readonly string[] {
  return 'behaviours' in def ? def.behaviours : [];
}
