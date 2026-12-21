import { describe, expect, it } from 'vitest';
import { Rng } from '../../core/rng';
import { PARENT_LINES } from '../../content/base/parentLines';
import { ParentVoice } from './voice';

const tuning = { minGapTicks: 100, keyCooldownTicks: 300, pendingTtlTicks: 150 };

describe('ParentVoice (T96)', () => {
  it('speaks at most once per gap; ambient lines are dropped while resting', () => {
    const v = new ParentVoice(PARENT_LINES, tuning);
    const rng = new Rng('voice');
    expect(v.say('idle', 0, rng)).not.toBeNull();
    expect(v.say('hullBreach', 50, rng)).toBeNull();
    expect(v.update(99)).toBeNull();
    expect(v.say('hullBreach', 100, rng)?.key).toBe('hullBreach');
    // Per-key cooldown: idle again only after keyCooldownTicks.
    expect(v.say('idle', 200, rng)).toBeNull();
    expect(v.say('idle', 300, rng)?.key).toBe('idle');
  });

  it('queues one important line until the gap allows, newest wins, stale ones drop', () => {
    const v = new ParentVoice(PARENT_LINES, tuning);
    const rng = new Rng('voice');
    expect(v.say('testPassed', 0, rng, { important: true })).not.toBeNull();
    expect(v.say('testStarted', 10, rng, { important: true, text: 'Show me.' })).toBeNull();
    expect(v.say('stormWarning', 20, rng, { important: true, text: 'Brace.' })).toBeNull();
    expect(v.update(60)).toBeNull();
    expect(v.update(100)).toEqual({ text: 'Brace.', key: 'stormWarning' });
    expect(v.update(101)).toBeNull();
    // Queued at 110, resting until 200, dropped after 110 + 150.
    expect(v.say('surgeStarted', 110, rng, { important: true })).toBeNull();
    const w = new ParentVoice(PARENT_LINES, { ...tuning, minGapTicks: 1000 });
    w.say('welcome', 0, rng, { important: true });
    w.say('testStarted', 1, rng, { important: true });
    expect(w.update(1000)).toBeNull();
    expect(v.update(200)?.key).toBe('surgeStarted');
  });

  it('never repeats a variant twice in a row, and every line is short', () => {
    const v = new ParentVoice(PARENT_LINES, { minGapTicks: 0, keyCooldownTicks: 0, pendingTtlTicks: 0 });
    const rng = new Rng('variants');
    let prev = '';
    for (let t = 0; t < 50; t++) {
      const u = v.say('testPassed', t, rng)!;
      expect(u.text).not.toBe(prev);
      prev = u.text;
    }
    for (const list of Object.values(PARENT_LINES)) {
      expect(list.length).toBeGreaterThanOrEqual(2);
      for (const l of list) expect(l.text.split(/\s+/).length).toBeLessThanOrEqual(6);
    }
  });
});
