/**
 * Station log (T121): notable moments as structured data. The UI phrases them
 * (ui/stats/logText.ts); nothing here is text. Capped (oldest dropped). A repeat of the same thing
 * within `mergeTicks` of its last occurrence only raises that entry's count.
 */

export type LogKind =
  /** First of an item / first finished building of a def. */
  | 'item'
  | 'building'
  | 'research'
  | 'level'
  | 'quota'
  | 'jackpot'
  | 'breach'
  | 'sealed'
  | 'storm'
  | 'surge'
  | 'derelictCaught'
  | 'derelictMissed'
  | 'droneEjected'
  | 'droneRecovered'
  | 'droneLost'
  | 'droneDestroyed'
  /** Biggest catch so far. */
  | 'record';

export type LogParams = Record<string, string | number>;

export interface LogEntry {
  /** Counts up from 0 for the whole run; also picks the phrasing. */
  id: number;
  tick: number;
  kind: LogKind;
  params: LogParams;
  /** World position, when it happened somewhere. */
  at?: { x: number; z: number };
  /** Times it happened (repeats merged into this entry), and when last. */
  n: number;
  last: number;
}

export interface LogTuning {
  /** Entries kept. */
  cap: number;
  /** A repeat within this many ticks merges into the earlier entry. */
  mergeTicks: number;
  /** The first catch worth a "biggest catch" entry has at least this many units… */
  recordMin: number;
  /** …and each later one beats the last logged by this factor. */
  recordFactor: number;
}

export interface LogState {
  nextId: number;
  entries: LogEntry[];
}

export class StationLog {
  readonly tuning: LogTuning;
  private list: LogEntry[] = [];
  private nextId = 0;
  /** Bumped on every change (UI refresh check; not saved). */
  version = 0;

  constructor(tuning: LogTuning) {
    this.tuning = tuning;
  }

  /** Oldest first. */
  entries(): readonly LogEntry[] {
    return this.list;
  }

  /** Id the next new entry gets (entries added since a UI last looked have ids from there on). */
  get next(): number {
    return this.nextId;
  }

  /** Add a moment. `mergeOn`: params that must match for a repeat to merge (default: kind only). */
  add(tick: number, kind: LogKind, params: LogParams = {}, at?: { x: number; z: number }, mergeOn: readonly string[] = []): void {
    this.version++;
    for (let i = this.list.length - 1; i >= 0; i--) {
      const e = this.list[i]!;
      if (e.kind !== kind || !mergeOn.every((k) => e.params[k] === params[k])) continue;
      if (tick - e.last > this.tuning.mergeTicks) break;
      e.n++;
      e.last = tick;
      if (at) e.at = { ...at };
      return;
    }
    const entry: LogEntry = { id: this.nextId++, tick, kind, params: { ...params }, n: 1, last: tick };
    if (at) entry.at = { ...at };
    this.list.push(entry);
    if (this.list.length > this.tuning.cap) this.list.splice(0, this.list.length - this.tuning.cap);
  }

  clear(): void {
    this.version++;
    this.list = [];
    this.nextId = 0;
  }

  getState(): LogState {
    return { nextId: this.nextId, entries: structuredClone(this.list) };
  }

  setState(d: LogState): void {
    this.version++;
    this.nextId = d.nextId;
    this.list = structuredClone(d.entries).slice(-this.tuning.cap);
  }
}
