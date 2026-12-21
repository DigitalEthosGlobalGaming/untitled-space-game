/**
 * The parent's lines on screen (T96): a small queue and the typing timer. Pure (no DOM), so it
 * is tested headless; ParentHolo renders the frames.
 *
 * A line types out letter by letter, holds (longer for longer lines), then fades. If more lines
 * wait, the current one holds only briefly. The same text twice in a row is dropped, and the
 * queue keeps at most `maxQueue` lines (oldest waiting dropped first): the parent rarely speaks,
 * so this only matters around busy moments (a storm warning right after a pass).
 */
import type { ParentMood } from '../../content/types';

export interface VoiceTiming {
  /** Typing speed (letters per second). The voice synth uses the same speed. */
  charsPerSec: number;
  /** Hold after typing: base seconds + per letter. */
  holdBase: number;
  holdPerChar: number;
  /** Hold when another line is waiting. */
  hurriedHold: number;
  /** Fade-out seconds. */
  fade: number;
  /** Quiet seconds between two lines. */
  gap: number;
  maxQueue: number;
}

export const VOICE_TIMING: VoiceTiming = {
  charsPerSec: 28,
  holdBase: 2.4,
  holdPerChar: 0.07,
  hurriedHold: 1.1,
  fade: 0.9,
  gap: 0.35,
  maxQueue: 3,
};

export interface VoiceLine {
  text: string;
  mood: ParentMood;
}

export type VoicePhase = 'typing' | 'hold' | 'fade' | 'done';

export interface VoiceFrame {
  /** Letters shown. */
  shown: number;
  /** Opacity 0..1. */
  alpha: number;
  phase: VoicePhase;
}

/** Where a line of `length` letters is `t` seconds after it started. */
export function voiceFrameAt(t: number, length: number, timing: VoiceTiming = VOICE_TIMING, hurried = false): VoiceFrame {
  const typeDur = length / timing.charsPerSec;
  if (t < typeDur) return { shown: Math.min(length, Math.floor(t * timing.charsPerSec) + 1), alpha: 1, phase: 'typing' };
  const hold = hurried ? Math.min(timing.hurriedHold, holdOf(length, timing)) : holdOf(length, timing);
  if (t < typeDur + hold) return { shown: length, alpha: 1, phase: 'hold' };
  const f = (t - typeDur - hold) / timing.fade;
  if (f < 1) return { shown: length, alpha: 1 - f, phase: 'fade' };
  return { shown: length, alpha: 0, phase: 'done' };
}

function holdOf(length: number, timing: VoiceTiming): number {
  return timing.holdBase + timing.holdPerChar * length;
}

export class VoiceQueue {
  private readonly timing: VoiceTiming;
  private readonly waiting: VoiceLine[] = [];
  private cur: VoiceLine | null = null;
  private t = 0;
  /** Seconds left of the gap before the next line. */
  private gapLeft = 0;
  private last: VoiceFrame | null = null;

  constructor(timing: VoiceTiming = VOICE_TIMING) {
    this.timing = timing;
  }

  get current(): VoiceLine | null {
    return this.cur;
  }

  get pending(): number {
    return this.waiting.length;
  }

  push(line: VoiceLine): void {
    const lastText = this.waiting.at(-1)?.text ?? this.cur?.text;
    if (line.text === lastText) return;
    this.waiting.push(line);
    while (this.waiting.length > this.timing.maxQueue) this.waiting.shift();
  }

  /**
   * Advance by `dt`. Returns the current frame (null between lines). A new line starts on the
   * update after the gap.
   */
  update(dt: number): VoiceFrame | null {
    if (this.cur) {
      this.t += dt;
      // Typing is never hurried; the hold is cut short once something waits.
      const f = voiceFrameAt(this.t, this.cur.text.length, this.timing, this.waiting.length > 0);
      if (f.phase !== 'done') return (this.last = f);
      this.cur = null;
      this.gapLeft = this.timing.gap;
    }
    if (this.gapLeft > 0) {
      this.gapLeft -= dt;
      return (this.last = null);
    }
    const next = this.waiting.shift();
    if (!next) return (this.last = null);
    this.cur = next;
    this.t = 0;
    return (this.last = voiceFrameAt(0, next.text.length, this.timing));
  }

  /** The frame from the last update. */
  get frame(): VoiceFrame | null {
    return this.last;
  }
}
