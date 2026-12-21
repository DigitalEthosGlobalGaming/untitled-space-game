import { describe, expect, it } from 'vitest';
import { VOICE_TIMING, voiceFrameAt, VoiceQueue, type VoiceTiming } from './voiceLine';

const T: VoiceTiming = { charsPerSec: 10, holdBase: 1, holdPerChar: 0.1, hurriedHold: 0.5, fade: 1, gap: 0.5, maxQueue: 2 };

describe('voiceFrameAt (typing timer)', () => {
  it('types, holds, fades, ends', () => {
    // 10 letters at 10/s: typing for 1 s, hold 1 + 1 = 2 s, fade 1 s.
    expect(voiceFrameAt(0, 10, T)).toEqual({ shown: 1, alpha: 1, phase: 'typing' });
    expect(voiceFrameAt(0.55, 10, T)).toMatchObject({ shown: 6, phase: 'typing' });
    expect(voiceFrameAt(1.5, 10, T)).toEqual({ shown: 10, alpha: 1, phase: 'hold' });
    expect(voiceFrameAt(3.5, 10, T)).toMatchObject({ shown: 10, phase: 'fade' });
    expect(voiceFrameAt(3.5, 10, T).alpha).toBeCloseTo(0.5);
    expect(voiceFrameAt(4.01, 10, T).phase).toBe('done');
  });

  it('a waiting line cuts the hold short', () => {
    expect(voiceFrameAt(1.6, 10, T, true).phase).toBe('fade');
  });

  it('default timing reads a short parent line in a few seconds', () => {
    const len = 'Something dense approaches.'.length;
    let t = 0;
    while (voiceFrameAt(t, len, VOICE_TIMING).phase !== 'done') t += 0.05;
    expect(t).toBeGreaterThan(3);
    expect(t).toBeLessThan(8);
  });
});

function run(q: VoiceQueue, secs: number): void {
  for (let t = 0; t < secs - 1e-9; t += 0.05) q.update(0.05);
}

describe('VoiceQueue', () => {
  it('plays lines in order with a gap between them', () => {
    const q = new VoiceQueue(T);
    q.push({ text: 'One.', mood: 'dry' });
    q.push({ text: 'Two.', mood: 'warning' });
    expect(q.update(0.05)).not.toBeNull();
    expect(q.current?.text).toBe('One.');
    // 'One.' types in 0.4 s, hurried hold 0.5 s (Two waits), fade 1 s.
    run(q, 2);
    expect(q.current).toBeNull();
    run(q, 0.6);
    expect(q.current?.text).toBe('Two.');
    expect(q.current?.mood).toBe('warning');
  });

  it('drops repeats and keeps the queue short', () => {
    const q = new VoiceQueue(T);
    q.push({ text: 'A', mood: 'dry' });
    q.push({ text: 'A', mood: 'dry' });
    expect(q.pending).toBe(1);
    q.push({ text: 'B', mood: 'dry' });
    q.push({ text: 'C', mood: 'dry' });
    expect(q.pending).toBe(2);
    q.update(0.01);
    expect(q.current?.text).toBe('B');
  });
});
