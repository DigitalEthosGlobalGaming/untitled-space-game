/**
 * ParentVoice (T96): picks short parent lines from a content table and rate-limits them. The
 * parent speaks rarely: never more than one line per `minGapTicks`. A line that is said while
 * the voice is resting is dropped, unless it is `important` (test start/pass, event warnings):
 * those wait in a single slot (a newer important line replaces an older one) and are said once
 * the gap allows, or dropped after `pendingTtlTicks`. Ambient keys (idle, breach…) also have a
 * per-key cooldown. Variants are picked with the seeded Rng, never the same one twice in a row.
 */
import type { Rng } from '../../core/rng';
import type { ParentLine, ParentMood } from '../../content/types';

export interface ParentVoiceTuning {
  /** At most one line per this many ticks. */
  minGapTicks: number;
  /** An ambient (not important) key is not repeated within this many ticks. */
  keyCooldownTicks: number;
  /** A queued important line is dropped if it can't be said within this many ticks. */
  pendingTtlTicks: number;
}

export interface ParentUtterance {
  text: string;
  mood?: ParentMood;
  /** The moment key (e.g. 'testPassed', 'stormWarning'). */
  key: string;
}

export interface ParentVoiceState {
  lastTick: number;
  lastByKey: [string, number][];
  lastVariant: [string, number][];
  pending: (ParentUtterance & { tick: number }) | null;
}

export interface SayOptions {
  /** Queue (one slot) instead of dropping when rate-limited; skips the per-key cooldown. */
  important?: boolean;
  /** Say this text instead of a table line (e.g. a test's own line). */
  text?: string;
  mood?: ParentMood;
}

export class ParentVoice {
  private readonly lines: Readonly<Record<string, readonly ParentLine[]>>;
  readonly tuning: ParentVoiceTuning;
  private lastTick = -Infinity;
  private readonly lastByKey = new Map<string, number>();
  private readonly lastVariant = new Map<string, number>();
  private pending: (ParentUtterance & { tick: number }) | null = null;

  constructor(lines: Readonly<Record<string, readonly ParentLine[]>>, tuning: ParentVoiceTuning) {
    this.lines = lines;
    this.tuning = tuning;
  }

  /** Ticks until the voice may speak again (0 = now). */
  restTicks(tick: number): number {
    return Math.max(0, this.lastTick + this.tuning.minGapTicks - tick);
  }

  /**
   * Say a line for `key`. Returns what is said now, or null (rate-limited: dropped, or queued
   * when important; or the key has no lines).
   */
  say(key: string, tick: number, rng: Rng, opts: SayOptions = {}): ParentUtterance | null {
    if (!opts.important) {
      const last = this.lastByKey.get(key);
      if (last !== undefined && tick - last < this.tuning.keyCooldownTicks) return null;
      if (this.restTicks(tick) > 0) return null;
    }
    const line = opts.text !== undefined ? { text: opts.text, mood: opts.mood } : this.pick(key, rng);
    if (!line) return null;
    const u: ParentUtterance = { text: line.text, key, ...(line.mood ? { mood: line.mood } : {}) };
    if (this.restTicks(tick) > 0) {
      this.pending = { ...u, tick };
      return null;
    }
    this.mark(key, tick);
    return u;
  }

  /** Call once per tick: returns a queued important line when it may be said now. */
  update(tick: number): ParentUtterance | null {
    const p = this.pending;
    if (!p) return null;
    if (tick - p.tick > this.tuning.pendingTtlTicks) {
      this.pending = null;
      return null;
    }
    if (this.restTicks(tick) > 0) return null;
    this.pending = null;
    this.mark(p.key, tick);
    return { text: p.text, key: p.key, ...(p.mood ? { mood: p.mood } : {}) };
  }

  private mark(key: string, tick: number): void {
    this.lastTick = tick;
    this.lastByKey.set(key, tick);
  }

  private pick(key: string, rng: Rng): ParentLine | undefined {
    const list = this.lines[key];
    if (!list || list.length === 0) return undefined;
    const prev = this.lastVariant.get(key) ?? -1;
    let i: number;
    if (list.length === 1) i = 0;
    else if (prev < 0 || prev >= list.length) i = rng.int(0, list.length - 1);
    else {
      // Skip the previous variant: pick among the others.
      i = rng.int(0, list.length - 2);
      if (i >= prev) i++;
    }
    this.lastVariant.set(key, i);
    return list[i];
  }

  getState(): ParentVoiceState {
    return {
      lastTick: Number.isFinite(this.lastTick) ? this.lastTick : -1e9,
      lastByKey: [...this.lastByKey].sort((a, b) => (a[0] < b[0] ? -1 : 1)),
      lastVariant: [...this.lastVariant].sort((a, b) => (a[0] < b[0] ? -1 : 1)),
      pending: this.pending ? { ...this.pending } : null,
    };
  }

  setState(s: ParentVoiceState): void {
    this.lastTick = s.lastTick;
    this.lastByKey.clear();
    for (const [k, v] of s.lastByKey) this.lastByKey.set(k, v);
    this.lastVariant.clear();
    for (const [k, v] of s.lastVariant) this.lastVariant.set(k, v);
    this.pending = s.pending ? { ...s.pending } : null;
  }
}
