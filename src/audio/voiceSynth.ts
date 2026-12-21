/**
 * The parent's voice (T96): not speech, a processed "machine murmur" synthesised with WebAudio.
 * Each word becomes a few short band-passed blips timed to the on-screen typing, pitched by mood
 * (warning low and clipped, curious rising at the end, approving a little brighter).
 *
 * `voicePattern` is pure (testable); `playVoice` schedules it on Howler's AudioContext through
 * Howler's master gain, so the master volume and mute apply.
 */
import type { ParentMood } from '../content/types';

export interface VoiceBlip {
  /** Start, seconds from the line start. */
  t: number;
  /** Fundamental (Hz). */
  freq: number;
  /** Seconds. */
  dur: number;
  /** 0..1 relative level. */
  level: number;
}

interface MoodVoice {
  base: number;
  /** Pitch spread between syllables (fraction of base). */
  spread: number;
  /** Pitch change over the last word (fraction): curious rises, warning falls. */
  tail: number;
  blipDur: number;
  /** Band-pass centre as a multiple of the fundamental. */
  formant: number;
}

export const MOOD_VOICE: Record<ParentMood, MoodVoice> = {
  dry: { base: 170, spread: 0.12, tail: -0.05, blipDur: 0.07, formant: 5 },
  curious: { base: 215, spread: 0.2, tail: 0.3, blipDur: 0.065, formant: 6 },
  approving: { base: 200, spread: 0.15, tail: 0.12, blipDur: 0.075, formant: 6 },
  testing: { base: 185, spread: 0.18, tail: 0.08, blipDur: 0.06, formant: 5.5 },
  warning: { base: 140, spread: 0.08, tail: -0.15, blipDur: 0.055, formant: 8 },
};

/** Small deterministic string hash (pitch contour per word, so a line always sounds the same). */
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * Blips for a line typed at `charsPerSec`: about one per three letters of each word, starting
 * when the word starts typing. Punctuation adds no blips.
 */
export function voicePattern(text: string, mood: ParentMood = 'dry', charsPerSec = 28): VoiceBlip[] {
  const v = MOOD_VOICE[mood] ?? MOOD_VOICE.dry;
  const out: VoiceBlip[] = [];
  const words = text.split(/\s+/).filter(Boolean);
  let cursor = 0;
  words.forEach((word, wi) => {
    const letters = word.replace(/[^\p{L}\p{N}]/gu, '');
    const start = cursor / charsPerSec;
    cursor += word.length + 1;
    if (letters.length === 0) return;
    const n = Math.max(1, Math.round(letters.length / 3));
    const span = Math.max(v.blipDur, letters.length / charsPerSec);
    const h = hash(letters.toLowerCase());
    const last = wi === words.length - 1;
    for (let i = 0; i < n; i++) {
      const r = ((h >>> (i * 5)) & 31) / 31; // 0..1
      let f = v.base * (1 + (r - 0.5) * 2 * v.spread);
      if (last) f *= 1 + v.tail * ((i + 1) / n);
      out.push({ t: start + (span * i) / n, freq: f, dur: v.blipDur, level: i === 0 ? 1 : 0.8 });
    }
  });
  return out;
}

/** Schedule a pattern now. `gain` is the linear output level (bus × def). */
export function playVoice(ctx: AudioContext, dest: AudioNode, pattern: readonly VoiceBlip[], mood: ParentMood, gain: number): void {
  if (gain <= 0.001 || pattern.length === 0) return;
  const v = MOOD_VOICE[mood] ?? MOOD_VOICE.dry;
  const t0 = ctx.currentTime + 0.02;
  const out = ctx.createGain();
  out.gain.value = gain;
  out.connect(dest);
  let end = t0;
  for (const b of pattern) {
    const t = t0 + b.t;
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(b.freq, t);
    // A second, detuned square an octave and a fifth up: the metallic "processed" edge.
    const ring = ctx.createOscillator();
    ring.type = 'square';
    ring.frequency.setValueAtTime(b.freq * 3.01, t);
    const ringGain = ctx.createGain();
    ringGain.gain.value = 0.18;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(b.freq * v.formant, t);
    bp.Q.value = 3.5;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(b.level, t + 0.006);
    env.gain.exponentialRampToValueAtTime(0.001, t + b.dur);
    osc.connect(bp);
    ring.connect(ringGain).connect(bp);
    bp.connect(env).connect(out);
    osc.start(t);
    ring.start(t);
    osc.stop(t + b.dur + 0.02);
    ring.stop(t + b.dur + 0.02);
    end = Math.max(end, t + b.dur + 0.05);
  }
  setTimeout(() => out.disconnect(), (end - ctx.currentTime + 0.2) * 1000);
}
