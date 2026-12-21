/**
 * Systems and the per-tick context passed to them.
 */
import type { EventBus, SimEventMap } from '../../core/events';
import type { Rng } from '../../core/rng';
import type { ThinkScheduler } from '../../core/thinkScheduler';
import type { Modifiers } from '../../content/modifiers';
import type { ContentRegistry } from '../../content/registry';
import type { CommandResult } from '../../net/commands';
import type { EcsWorld } from './world';

export type SpawnKind = 'building' | 'robot' | 'debris';

/** Entity lifecycle helpers that run behaviour attach/detach hooks. */
export interface EntityApi {
  /** Spawn an entity from a content def at a world position (tiles). */
  spawn(kind: SpawnKind, defId: string, x: number, y: number): number;
  despawn(eid: number): void;
}

export interface SimContext {
  readonly world: EcsWorld;
  /** Tick being simulated (0-based). */
  readonly tick: number;
  /** Fixed step in seconds (0.05 at 20 Hz). */
  readonly dt: number;
  readonly rng: Rng;
  readonly events: EventBus<SimEventMap>;
  readonly registry: ContentRegistry;
  readonly modifiers: Modifiers;
  /** Results of commands applied at the start of this tick. */
  readonly commandResults: readonly CommandResult[];
  readonly think: ThinkScheduler;
  readonly entities: EntityApi;
}

export interface System {
  readonly id: string;
  /** Lower runs first. See SystemOrder for conventional bands. */
  readonly order: number;
  update(ctx: SimContext): void;
}

/** Conventional ordering bands. Use e.g. `SystemOrder.logistics + 5`. */
export const SystemOrder = {
  input: 0,
  ai: 100,
  movement: 200,
  physics: 300,
  salvage: 350,
  logistics: 400,
  production: 500,
  power: 600,
  atmosphere: 700,
  research: 800,
  cleanup: 900,
} as const;

export class SystemScheduler {
  private systems: System[] = [];
  private dirty = false;
  /** Per-system last update duration in ms (when a clock is supplied). */
  readonly timings = new Map<string, number>();
  private readonly now: (() => number) | undefined;

  constructor(now?: () => number) {
    this.now = now;
  }

  add(system: System): void {
    if (this.systems.some((s) => s.id === system.id)) throw new Error(`System '${system.id}' already added`);
    this.systems.push(system);
    this.dirty = true;
  }

  remove(id: string): boolean {
    const n = this.systems.length;
    this.systems = this.systems.filter((s) => s.id !== id);
    return this.systems.length !== n;
  }

  has(id: string): boolean {
    return this.systems.some((s) => s.id === id);
  }

  list(): readonly System[] {
    this.sort();
    return this.systems;
  }

  run(ctx: SimContext): void {
    this.sort();
    for (const s of this.systems) {
      if (this.now) {
        const t0 = this.now();
        s.update(ctx);
        this.timings.set(s.id, this.now() - t0);
      } else {
        s.update(ctx);
      }
    }
  }

  private sort(): void {
    if (!this.dirty) return;
    // Stable: by order, then id for determinism.
    this.systems.sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    this.dirty = false;
  }
}
