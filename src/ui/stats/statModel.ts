/**
 * What the rate displays show (T120), as plain data: rate text, the rate line of an inspect panel,
 * and the grouped bars of the production graph. Read-only over sim state; no DOM.
 */
import type { Game } from '../../game/game';
import type { FlowStats } from '../../sim/stats/flowStats';
import { itemName, type DetailRow } from '../menus/inspect';

/** Flow buckets per graph bar (5 s buckets -> 15 s bars). */
export const BUCKETS_PER_BAR = 3;

/** A per-minute figure: one decimal below 10, whole above. */
export function rateNumber(r: number): string {
  if (r >= 9.95) return String(Math.round(r));
  const s = r.toFixed(1);
  return s === '0.0' && r > 0 ? '<0.1' : s.replace(/\.0$/, '');
}

/** "+12 · −4 /min", or null when nothing moved lately. */
export function itemRateText(flows: FlowStats, item: string): string | null {
  const r = flows.rate(item);
  const parts: string[] = [];
  if (r.gained > 0) parts.push(`+${rateNumber(r.gained)}`);
  if (r.spent > 0) parts.push(`−${rateNumber(r.spent)}`);
  return parts.length ? `${parts.join(' · ')} /min` : null;
}

/** The rate line of a machine, collector or the Core; null for anything else. */
export function sourceRateRow(game: Game, eid: number): DetailRow | null {
  const def = game.sim.defOf(eid);
  if (!def) return null;
  const machine = game.production.state(eid)?.kind;
  const beam = 'behaviours' in def && def.behaviours.includes('tractor_beam');
  if (!machine && !beam) return null;
  const label = beam ? 'catching' : machine === 'generator' ? 'burning' : 'making';
  const rates = game.stats.flows.sourceRates(eid).sort((a, b) => b.rate - a.rate || (a.item < b.item ? -1 : 1));
  const value = rates.length ? `${rates.map((r) => `${itemName(game, r.item)} ${rateNumber(r.rate)}`).join(' · ')} /min` : 'nothing lately';
  return { kind: 'text', label, value };
}

export interface FlowBar {
  gained: number;
  spent: number;
  /** Seconds before now the bar starts and ends (the last bar ends at 0 and is still filling). */
  from: number;
  to: number;
}

/**
 * An item's history as bars of `per` buckets, oldest first. Bars are aligned to absolute time, so
 * a finished bar keeps its height as it scrolls left.
 */
export function flowBars(flows: FlowStats, item: string, per = BUCKETS_PER_BAR): FlowBar[] {
  const gained = flows.series(item, 'gained');
  const spent = flows.series(item, 'spent');
  const n = gained.length;
  const secs = flows.tuning.bucketTicks / 20;
  const bars = Math.floor(n / per);
  const filled = (flows.currentBucket % per) + 1;
  const out: FlowBar[] = [];
  for (let b = 0; b < bars; b++) {
    const end = b === bars - 1 ? n : n - filled - (bars - 2 - b) * per;
    const start = b === bars - 1 ? n - filled : end - per;
    const bar: FlowBar = { gained: 0, spent: 0, from: (n - start) * secs, to: (n - end) * secs };
    for (let i = Math.max(0, start); i < end; i++) {
      bar.gained += gained[i]!;
      bar.spent += spent[i]!;
    }
    out.push(bar);
  }
  return out;
}

/** Round axis maximum (1, 2 or 5 × a power of ten) at or above `v`, at least 5. */
export function niceMax(v: number): number {
  if (v <= 5) return 5;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 5, 10].map((k) => k * p).find((m) => m >= v)!;
}

/** Play time of a tick: "4:07", "1:02:09". */
export function playTime(tick: number): string {
  const s = Math.max(0, Math.floor(tick / 20));
  const two = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600);
  const m = Math.floor(s / 60) % 60;
  return h > 0 ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}
