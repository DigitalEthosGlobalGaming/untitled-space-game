/**
 * Station log phrasing (T121): turns a structured entry into one terse line in the station's own
 * voice. A few variants per kind; the entry's id picks one, so a line never changes on re-render,
 * reload or another player's screen.
 */
import type { LogEntry, LogKind } from '../../sim/stats/stationLog';
import type { Tone } from '../menus/inspect';

export interface LogNames {
  item(id: string): string;
  building(id: string): string;
  research(id: string): string;
}

const s = (n: number) => (n === 1 ? '' : 's');

type Phrase = (p: Record<string, string>, n: Record<string, number>) => string;

const PHRASES: Record<LogKind, readonly Phrase[]> = {
  item: [(p) => `New material: ${p.item}.`, (p) => `${p.item} catalogued.`, (p) => `First sample: ${p.item}.`],
  building: [(p) => `First ${p.def} online.`, (p) => `${p.def} added to the plan.`, (p) => `New structure: ${p.def}.`],
  research: [(p) => `Research complete: ${p.node}.`, (p) => `${p.node}: understood.`, (p) => `${p.node} filed as solved.`],
  level: [(_, n) => `Station level ${n.level}.`, (_, n) => `Rated level ${n.level}.`, (_, n) => `Level ${n.level} reached. Limits raised.`],
  quota: [(p) => `Quota met: ${p.item}.`, (p) => `${p.item} quota closed.`, (p) => `${p.item}: demand satisfied.`],
  jackpot: [(p, n) => `Jackpot: ${n.qty} ${p.item}.`, (p, n) => `Improbable yield: ${n.qty} ${p.item}.`, (p, n) => `${n.qty} ${p.item} in one piece. Outlier noted.`],
  breach: [() => 'Hull breach. Venting.', () => 'Pressure lost: hull open.', () => 'Breach detected.'],
  sealed: [() => 'Room sealed. Pressure holding.', () => 'Breach closed.', () => 'Hull whole again.'],
  storm: [
    (_, n) => (n.hits ? `Storm passed. ${n.hits} hit${s(n.hits)}.` : 'Storm passed. No hits.'),
    (_, n) => (n.breaches ? `Storm over. ${n.breaches} hull section${s(n.breaches)} lost.` : 'Storm over. Hull intact.'),
    (_, n) => `Storm survived: ${n.hits} hit${s(n.hits!)}, ${n.breaches} hull section${s(n.breaches!)} lost.`,
  ],
  surge: [(p) => `Power surge: ${p.def} tripped.`, (p) => `${p.def} offline: surge.`, (p) => `Surge took the ${p.def}.`],
  derelictCaught: [() => 'Derelict secured.', () => 'Derelict caught. Stripped for parts.', () => 'Signal source recovered.'],
  derelictMissed: [() => 'Derelict missed.', () => 'Derelict gone. Signal lost.', () => 'Signal faded. Nothing recovered.'],
  droneEjected: [() => 'Drone blown out through the breach.', () => 'Drone adrift.', () => 'Drone lost footing. Now debris.'],
  droneRecovered: [() => 'Drone recovered.', () => 'Drone back aboard.', () => 'Stray drone caught. Resuming work.'],
  droneLost: [() => 'Drone drifted out of reach.', () => 'Drone signal ended.', () => 'Drone written off.'],
  droneDestroyed: [() => 'Drone scrapped.', () => 'Drone destroyed.', () => 'One drone fewer.'],
  record: [(_, n) => `Biggest catch so far: ${n.qty} units.`, (_, n) => `Catch record: ${n.qty} units.`, (_, n) => `${n.qty} units in one catch. New maximum.`],
};

const TONES: Partial<Record<LogKind, Tone>> = {
  level: 'good',
  quota: 'good',
  jackpot: 'good',
  record: 'good',
  sealed: 'good',
  derelictCaught: 'good',
  droneRecovered: 'good',
  breach: 'bad',
  droneEjected: 'bad',
  droneLost: 'bad',
  droneDestroyed: 'warn',
  surge: 'warn',
  derelictMissed: 'warn',
};

export function logTone(kind: LogKind): Tone {
  return TONES[kind] ?? 'info';
}

export function logText(e: LogEntry, names: LogNames): string {
  const text: Record<string, string> = {};
  const nums: Record<string, number> = {};
  for (const [k, v] of Object.entries(e.params)) {
    if (typeof v === 'number') nums[k] = v;
    else text[k] = k === 'item' ? names.item(v) : k === 'def' ? names.building(v) : k === 'node' ? names.research(v) : v;
  }
  const list = PHRASES[e.kind] ?? [];
  // Mixed so neighbouring entries of one kind don't step through the variants in order.
  const pick = list[(Math.imul(e.id + 1, 0x9e3779b1) >>> 16) % Math.max(1, list.length)];
  if (!pick) return e.kind;
  const line = pick(text, nums);
  return line.charAt(0).toUpperCase() + line.slice(1);
}
