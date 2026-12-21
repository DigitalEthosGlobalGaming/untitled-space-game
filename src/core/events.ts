/**
 * Typed, tick-buffered event bus.
 *
 * - `emit()` during tick N queues the event.
 * - `flush()` (called by the sim at the end of each tick) delivers queued
 *   events to `on()` listeners and makes them readable via `read()` until the
 *   next flush. Systems therefore see events from the previous tick, which
 *   keeps ordering deterministic regardless of system order.
 *
 * Extend the sim's event map from any module with declaration merging:
 *
 *   declare module '../core/events' {
 *     interface SimEventMap { 'power.brownout': { network: number } }
 *   }
 */

/** Base sim events. Augment via declaration merging (see above). */
export interface SimEventMap {
  'game.paused': { playerId: string };
  'game.resumed': { playerId: string };
  'command.rejected': { type: string; playerId: string; reason: string };
  'entity.spawned': { eid: number; kind: string; def: string };
  'entity.despawned': { eid: number };
  'build.requested': { playerId: string; building: string; x: number; y: number; rotation: number };
  'build.cancelRequested': { playerId: string; x: number; y: number };
  'research.queued': { node: string; playerId: string };
  'research.started': { node: string; playerId: string };
  'research.dequeued': { node: string; playerId: string };
  'research.completed': { node: string };
  'item.discovered': { item: string };
}

export type EventType<M> = keyof M & string;

export interface SimEvent<M, K extends EventType<M> = EventType<M>> {
  type: K;
  payload: M[K];
  tick: number;
}

/** Serializable event queue state. */
export interface EventBusState {
  pending: { type: string; payload: unknown; tick: number }[];
  delivered: { type: string; payload: unknown; tick: number }[];
}

export type EventListener<M, K extends EventType<M>> = (payload: M[K], event: SimEvent<M, K>) => void;

type AnyEvent<M> = { [K in EventType<M>]: SimEvent<M, K> }[EventType<M>];

export class EventBus<M extends object = SimEventMap> {
  private pending: AnyEvent<M>[] = [];
  private delivered: AnyEvent<M>[] = [];
  private byType = new Map<string, AnyEvent<M>[]>();
  private listeners = new Map<string, Set<(payload: unknown, ev: unknown) => void>>();
  private anyListeners = new Set<(ev: AnyEvent<M>) => void>();
  /** Current tick stamp applied to emitted events. Set by the sim. */
  tick = 0;

  emit<K extends EventType<M>>(type: K, payload: M[K]): void {
    this.pending.push({ type, payload, tick: this.tick } as unknown as AnyEvent<M>);
  }

  /** Subscribe to a type; called on flush. Returns an unsubscribe fn. */
  on<K extends EventType<M>>(type: K, listener: EventListener<M, K>): () => void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    const fn = listener as unknown as (payload: unknown, ev: unknown) => void;
    set.add(fn);
    return () => set.delete(fn);
  }

  /** Subscribe to every event (e.g. for network replication / logging). */
  onAny(listener: (ev: AnyEvent<M>) => void): () => void {
    this.anyListeners.add(listener);
    return () => this.anyListeners.delete(listener);
  }

  /** Events of `type` delivered by the most recent flush. */
  read<K extends EventType<M>>(type: K): readonly SimEvent<M, K>[] {
    return (this.byType.get(type) ?? []) as unknown as readonly SimEvent<M, K>[];
  }

  /** All events delivered by the most recent flush. */
  readAll(): readonly AnyEvent<M>[] {
    return this.delivered;
  }

  /** Number of events queued for the next flush. */
  get pendingCount(): number {
    return this.pending.length;
  }

  /**
   * Deliver queued events. Events emitted by listeners during flush are queued
   * for the next flush (no re-entrancy). Returns the delivered events.
   */
  flush(): readonly AnyEvent<M>[] {
    const batch = this.pending;
    this.pending = [];
    this.delivered = batch;
    this.byType.clear();
    for (const ev of batch) {
      let list = this.byType.get(ev.type);
      if (!list) {
        list = [];
        this.byType.set(ev.type, list);
      }
      list.push(ev);
    }
    for (const ev of batch) {
      const set = this.listeners.get(ev.type);
      if (set) for (const fn of set) fn(ev.payload, ev);
      for (const fn of this.anyListeners) fn(ev);
    }
    return batch;
  }

  /** Queued and last-delivered events: systems read the latter on the next tick, so snapshots keep both. */
  getState(): EventBusState {
    return structuredClone({ pending: this.pending, delivered: this.delivered }) as EventBusState;
  }

  /** Restore without calling listeners (they already saw the delivered ones). */
  setState(s: EventBusState): void {
    this.clear();
    this.pending = structuredClone(s.pending) as AnyEvent<M>[];
    this.delivered = structuredClone(s.delivered) as AnyEvent<M>[];
    for (const ev of this.delivered) {
      const list = this.byType.get(ev.type);
      if (list) list.push(ev);
      else this.byType.set(ev.type, [ev]);
    }
  }

  /** Drop all queued and delivered events (e.g. after loading a save). */
  clear(): void {
    this.pending = [];
    this.delivered = [];
    this.byType.clear();
  }
}
