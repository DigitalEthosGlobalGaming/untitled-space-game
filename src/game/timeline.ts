/**
 * Unlock timeline (T118): when each new thing first happened in this run (research done, a building
 * type first built, a drone made, a test or quota given, a station level reached). Used by the debug
 * panel and by the pacing simulation (pacing.ts). Saved with the 'progress' section.
 */
import type { EventBus, SimEventMap } from '../core/events';
import { SIM_HZ } from '../sim/world';

export type UnlockKind = 'research' | 'building' | 'drone' | 'test' | 'quota' | 'level';

export interface UnlockEntry {
  tick: number;
  kind: UnlockKind;
  /** Def id (research / building / test / quota); the drone count or level as text. */
  id: string;
}

export class UnlockTimeline {
  private list: UnlockEntry[] = [];
  private readonly seen = new Set<string>();
  private drones = 0;

  constructor(events: EventBus<SimEventMap>) {
    events.on('research.completed', (e, ev) => this.add(ev.tick, 'research', e.node));
    events.on('construction.completed', (e, ev) => this.add(ev.tick, 'building', e.def));
    events.on('drone.fabricated', (_e, ev) => this.add(ev.tick, 'drone', String(++this.drones)));
    events.on('parent.testStarted', (e, ev) => this.add(ev.tick, 'test', e.test));
    events.on('quota.started', (e, ev) => this.add(ev.tick, 'quota', e.id));
    events.on('station.levelUp', (e, ev) => this.add(ev.tick, 'level', String(e.level)));
  }

  /** Oldest first. */
  entries(): readonly UnlockEntry[] {
    return this.list;
  }

  private add(tick: number, kind: UnlockKind, id: string): void {
    const key = `${kind}:${id}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.list.push({ tick, kind, id });
  }

  getState(): UnlockEntry[] {
    return this.list.map((e) => ({ ...e }));
  }

  setState(list: readonly UnlockEntry[]): void {
    this.list = list.map((e) => ({ ...e }));
    this.seen.clear();
    for (const e of this.list) this.seen.add(`${e.kind}:${e.id}`);
    this.drones = this.list.filter((e) => e.kind === 'drone').length;
  }
}

/** One line per entry: time, seconds since the one before, what. */
export function timelineText(list: readonly UnlockEntry[]): string {
  if (list.length === 0) return '(nothing yet)';
  let prev = 0;
  return list
    .map((e) => {
      const s = Math.floor(e.tick / SIM_HZ);
      const line = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}  +${String(s - prev).padEnd(4)} ${e.kind} ${e.id}`;
      prev = s;
      return line;
    })
    .join('\n');
}
