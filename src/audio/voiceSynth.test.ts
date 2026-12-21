import { describe, expect, it } from 'vitest';
import { MOOD_VOICE, voicePattern } from './voiceSynth';

function avg(m: 'warning' | 'curious'): number {
  const p = voicePattern('Idle cycles. Curious.', m);
  return p.reduce((s, b) => s + b.freq, 0) / p.length;
}

describe('voicePattern', () => {
  it('a few blips per word, timed with the typing', () => {
    const p = voicePattern('Catch something.', 'testing', 28);
    // "Catch" (5 letters) -> 2 blips, "something" (9) -> 3.
    expect(p.length).toBe(5);
    expect(p[0]!.t).toBe(0);
    // The second word starts after "Catch " (6 chars) at 28 chars/s.
    expect(p[2]!.t).toBeCloseTo(6 / 28);
    for (let i = 1; i < p.length; i++) expect(p[i]!.t).toBeGreaterThan(p[i - 1]!.t);
  });

  it('is deterministic and pitched by mood', () => {
    expect(voicePattern('Breach.', 'warning')).toEqual(voicePattern('Breach.', 'warning'));
    expect(avg('warning')).toBeLessThan(avg('curious'));
    for (const b of voicePattern('Waiting is also data.', 'dry')) {
      expect(b.freq).toBeGreaterThan(MOOD_VOICE.dry.base * 0.7);
      expect(b.freq).toBeLessThan(MOOD_VOICE.dry.base * 1.3);
    }
  });

  it('punctuation alone makes no sound', () => {
    expect(voicePattern('...', 'dry')).toEqual([]);
    expect(voicePattern('', 'dry')).toEqual([]);
  });
});
