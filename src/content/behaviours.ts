/**
 * Behaviour modules: the code half of content. A building/robot/event def
 * lists behaviour ids; each id maps to a factory producing a module that can
 * register ECS components and systems, attach per-entity state on spawn, and
 * (for storyteller events) run when triggered.
 *
 * Adding a new kind of thing (e.g. a wandering creature) = a def entry plus,
 * if needed, one behaviour module registered here.
 */
import type { ThinkFn } from '../core/thinkScheduler';
import type { ComponentDef } from '../sim/ecs/component';
import type { SimContext, System } from '../sim/ecs/system';
import type { BuildingDef, DebrisDef, EventDef, RobotDef } from './types';

export type SpawnableDef = BuildingDef | RobotDef | DebrisDef;

export interface BehaviourModule {
  readonly id: string;
  /** Components this behaviour uses (registered with the world on install). */
  readonly components?: readonly ComponentDef[];
  /** Systems installed once, the first time any entity uses this behaviour. */
  readonly systems?: readonly System[];
  /** Think functions by agent kind, registered with the ThinkScheduler. */
  readonly think?: Readonly<Record<string, ThinkFn>>;
  /** Called after an entity with this behaviour is spawned. */
  attach?(ctx: SimContext, eid: number, def: SpawnableDef): void;
  /** Called before the entity is despawned. */
  detach?(ctx: SimContext, eid: number): void;
  /** Storyteller events: run the event. */
  trigger?(ctx: SimContext, event: EventDef): void;
}

export type BehaviourFactory = () => BehaviourModule;

export class BehaviourRegistry {
  private readonly factories = new Map<string, BehaviourFactory>();

  /** Define a behaviour. Pass `{ replace: true }` to swap a placeholder for a real module. */
  define(id: string, factory: BehaviourFactory, opts: { replace?: boolean } = {}): this {
    if (this.factories.has(id) && !opts.replace) throw new Error(`Behaviour '${id}' already defined`);
    this.factories.set(id, factory);
    return this;
  }

  has(id: string): boolean {
    return this.factories.has(id);
  }

  ids(): string[] {
    return [...this.factories.keys()];
  }

  create(id: string): BehaviourModule {
    const f = this.factories.get(id);
    if (!f) throw new Error(`Unknown behaviour '${id}'`);
    const m = f();
    if (m.id !== id) throw new Error(`Behaviour factory '${id}' returned module with id '${m.id}'`);
    return m;
  }
}

/** Convenience for modules with no code yet. */
export function noopBehaviour(id: string): BehaviourFactory {
  return () => ({ id });
}
