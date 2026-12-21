/**
 * Player commands. Every player-initiated state change goes through a command,
 * even in single-player, so the host can apply the same stream for co-op.
 *
 * Commands are plain JSON. Add a new command type by augmenting
 * CommandPayloads (declaration merging) and registering a handler:
 *
 *   declare module '../net/commands' {
 *     interface CommandPayloads { 'robot.recall': { eid: number } }
 *   }
 *   sim.commands.register('robot.recall', (data, cmd, ctx) => { ... });
 */

export interface Vec2 {
  x: number;
  y: number;
}

/** Command type -> data payload. Augment to add commands. */
export interface CommandPayloads {
  /** Point the Core's tractor beam at a world position or an entity. `gentle` = slow pull. */
  'beam.aim': { target: Vec2; entity?: number; gentle?: boolean };
  'beam.release': Record<string, never>;
  /** Place a building blueprint at a grid cell (top-left of footprint). */
  'build.place': { building: string; x: number; y: number; rotation: 0 | 1 | 2 | 3 };
  /** Cancel a blueprint / deconstruct at a grid cell. */
  'build.cancel': { x: number; y: number };
  /** Higher priority buildings get items/builders first. */
  'building.setPriority': { entity: number; priority: number };
  /** Add a research node to the queue (visible nodes only). */
  'research.queue': { node: string; position?: 'back' | 'front' };
  /** Make a node the active research immediately (the current one goes back to the queue front). */
  'research.start': { node: string };
  /** Remove a node from the queue, or cancel it if active (deliveries are refunded). */
  'research.dequeue': { node: string };
  'game.pause': Record<string, never>;
  'game.resume': Record<string, never>;
}

export type CommandType = keyof CommandPayloads & string;

export interface CommandOf<K extends CommandType> {
  type: K;
  playerId: string;
  /** Tick at which to apply. Commands for past ticks apply on the next tick. */
  tick: number;
  /** Ordering within a tick; assigned by the queue if omitted. */
  seq?: number;
  data: CommandPayloads[K];
}

export type Command = { [K in CommandType]: CommandOf<K> }[CommandType];

export interface CommandResult {
  command: Command;
  ok: boolean;
  /** Reason for rejection. */
  error?: string;
  /** Tick the command was applied on. */
  appliedTick: number;
}

/**
 * Handler. Return a string (or `{ error }`) to reject; anything else accepts.
 * Throwing is also caught and reported as a rejection.
 */
export type CommandHandler<K extends CommandType, Ctx> = (
  data: CommandPayloads[K],
  command: CommandOf<K>,
  ctx: Ctx,
) => void | string | { error: string };

export function makeCommand<K extends CommandType>(
  type: K,
  data: CommandPayloads[K],
  playerId: string,
  tick: number,
): CommandOf<K> {
  return { type, playerId, tick, data };
}

/** Minimal structural check for untrusted/network input (shape only; commandShapes.ts checks payloads from co-op clients). */
export function isCommand(value: unknown): value is Command {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.type === 'string' &&
    typeof v.playerId === 'string' &&
    typeof v.tick === 'number' &&
    typeof v.data === 'object' &&
    v.data !== null
  );
}

export function serializeCommand(cmd: Command): string {
  return JSON.stringify(cmd);
}

export function parseCommand(json: string): Command {
  const v: unknown = JSON.parse(json);
  if (!isCommand(v)) throw new Error('Invalid command');
  return v;
}

export class CommandQueue<Ctx> {
  private pending: Command[] = [];
  private nextSeq = 0;
  private readonly handlers = new Map<string, CommandHandler<CommandType, Ctx>>();
  /** Observers of every accepted enqueue (e.g. the host broadcasting to peers). */
  private readonly enqueueListeners = new Set<(cmd: Command) => void>();

  /** Register a handler. Use `{ replace: true }` to swap a stub for the real thing. */
  register<K extends CommandType>(type: K, handler: CommandHandler<K, Ctx>, opts: { replace?: boolean } = {}): () => void {
    if (this.handlers.has(type) && !opts.replace) throw new Error(`Command handler for '${type}' already registered`);
    const h = handler as unknown as CommandHandler<CommandType, Ctx>;
    this.handlers.set(type, h);
    return () => {
      if (this.handlers.get(type) === h) this.handlers.delete(type);
    };
  }

  hasHandler(type: string): boolean {
    return this.handlers.has(type);
  }

  /** Every command type with a handler. */
  types(): string[] {
    return [...this.handlers.keys()];
  }

  enqueue(cmd: Command): void {
    const c: Command = cmd.seq === undefined ? { ...cmd, seq: this.nextSeq++ } : cmd;
    if (c.seq !== undefined && c.seq >= this.nextSeq) this.nextSeq = c.seq + 1;
    this.pending.push(c);
    for (const fn of this.enqueueListeners) fn(c);
  }

  onEnqueue(fn: (cmd: Command) => void): () => void {
    this.enqueueListeners.add(fn);
    return () => this.enqueueListeners.delete(fn);
  }

  get size(): number {
    return this.pending.length;
  }

  /** Pending commands (for saves / co-op join snapshots). */
  peek(): readonly Command[] {
    return this.pending;
  }

  /**
   * Apply all commands with `tick <= tick`, ordered by (tick, seq). Commands
   * for later ticks stay queued. Optionally restrict to a type filter (used
   * while paused if you want only some commands to apply).
   */
  apply(tick: number, ctx: Ctx, filter?: (cmd: Command) => boolean): CommandResult[] {
    const due: Command[] = [];
    const keep: Command[] = [];
    for (const c of this.pending) (c.tick <= tick && (!filter || filter(c)) ? due : keep).push(c);
    if (due.length === 0) return [];
    this.pending = keep;
    due.sort((a, b) => a.tick - b.tick || (a.seq ?? 0) - (b.seq ?? 0));
    const results: CommandResult[] = [];
    for (const c of due) {
      const h = this.handlers.get(c.type);
      if (!h) {
        results.push({ command: c, ok: false, error: `no handler for '${c.type}'`, appliedTick: tick });
        continue;
      }
      try {
        const r = h(c.data, c as CommandOf<CommandType>, ctx);
        const error = typeof r === 'string' ? r : r && typeof r === 'object' ? r.error : undefined;
        results.push(error === undefined ? { command: c, ok: true, appliedTick: tick } : { command: c, ok: false, error, appliedTick: tick });
      } catch (e) {
        results.push({ command: c, ok: false, error: e instanceof Error ? e.message : String(e), appliedTick: tick });
      }
    }
    return results;
  }

  getState(): { pending: Command[]; nextSeq: number } {
    return { pending: this.pending.map((c) => ({ ...c })), nextSeq: this.nextSeq };
  }

  setState(state: { pending: Command[]; nextSeq: number }): void {
    this.pending = state.pending.map((c) => ({ ...c }));
    this.nextSeq = state.nextSeq;
  }

  clear(): void {
    this.pending = [];
  }
}
