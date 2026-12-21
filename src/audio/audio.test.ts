import { describe, expect, it } from 'vitest';
import { dbToGain, dbToSlider, sliderToGain, spatialize, VoiceLimiter } from './mix';
import { cueFor, EVENT_CUES, SOUNDS } from './sounds';

describe('VoiceLimiter', () => {
  it('caps concurrent voices and frees them when they end', () => {
    const v = new VoiceLimiter();
    const rule = { maxVoices: 3 };
    let started = 0;
    for (let i = 0; i < 30; i++) if (v.request('buildTick', 0, rule, 500)) started++;
    expect(started).toBe(3);
    expect(v.active('buildTick', 100)).toBe(3);
    expect(v.request('buildTick', 499, rule, 500)).toBe(false);
    expect(v.request('buildTick', 500, rule, 500)).toBe(true);
    expect(v.active('buildTick', 500)).toBe(1);
  });

  it('enforces a cooldown per sound, independent of other sounds', () => {
    const v = new VoiceLimiter();
    const rule = { cooldownMs: 100 };
    expect(v.request('a', 0, rule, 10)).toBe(true);
    expect(v.request('a', 50, rule, 10)).toBe(false);
    expect(v.request('b', 50, rule, 10)).toBe(true);
    expect(v.request('a', 100, rule, 10)).toBe(true);
  });

  it('clear() forgets matching voices', () => {
    const v = new VoiceLimiter();
    v.request('x', 0, { maxVoices: 1 }, 1000);
    v.clear((id) => id === 'x');
    expect(v.request('x', 1, { maxVoices: 1 }, 1000)).toBe(true);
  });
});

describe('event -> sound mapping', () => {
  it('maps catches by quality with position', () => {
    const base = { eid: 1, def: 'scrap', x: 3, z: -4, loot: [], lost: [] };
    expect(cueFor('salvage.captured', { ...base, quality: 'clean' })).toMatchObject({ sound: 'catchClean', x: 3, z: -4 });
    expect(cueFor('salvage.captured', { ...base, quality: 'rough' })?.sound).toBe('catchRough');
    expect(cueFor('salvage.captured', { ...base, quality: 'rough', byCollector: true })?.sound).toBe('collectorCatch');
  });

  it('maps the other key events and stays silent where it should', () => {
    expect(cueFor('inventory.overflow', { eid: 1, x: 0, z: 0, lost: [] })?.sound).toBe('overflow');
    const hit = { tile: 0, x: 0, z: 0, amount: 10, source: 'impact' as const };
    expect(cueFor('salvage.hullHit', { ...hit, destroyed: false })?.sound).toBe('hullHit');
    expect(cueFor('salvage.hullHit', { ...hit, destroyed: true })?.sound).toBe('hullBreach');
    expect(cueFor('salvage.beamBroken', { emitterId: 0, eid: 1, reason: 'destroyed', x: 0, z: 0 })).toBeNull();
    expect(cueFor('construction.placed', { eid: 1, def: 'wall', tx: 0, ty: 0 })?.sound).toBe('blueprintPlaced');
    expect(cueFor('research.completed', { node: 'root' })?.sound).toBe('researchComplete');
    expect(cueFor('command.rejected', { type: 'build.place', playerId: 'p', reason: 'x' })?.sound).toBe('denied');
    expect(cueFor('entity.spawned', { eid: 1, kind: 'x', def: 'y' })).toBeNull();
  });

  it('drops a non-finite position instead of passing NaN', () => {
    const c = cueFor('salvage.exploded', { eid: 1, def: 'd', x: Number.NaN, z: 0, radius: 2, cause: 'impact' });
    expect(c?.sound).toBe('explosion');
    expect(c?.x).toBeUndefined();
  });

  it('every sound has existing files on a valid bus', () => {
    // Lazy glob: lists the files without importing them.
    const onDisk = new Set(Object.keys(import.meta.glob('../../public/assets/audio/**/*.{ogg,mp3}')).map((k) => k.replace('../../public/assets/audio/', '')));
    expect(onDisk.size).toBeGreaterThan(0);
    for (const d of Object.values(SOUNDS)) {
      expect(d.files.length).toBeGreaterThan(0);
      expect(['sfx', 'ui', 'ambient', 'music']).toContain(d.bus);
      for (const f of d.files) expect(onDisk.has(f)).toBe(true);
    }
    expect(Object.keys(EVENT_CUES).length).toBeGreaterThan(10);
  });
});

describe('mix helpers', () => {
  it('slider and dB mapping', () => {
    expect(sliderToGain(0)).toBe(0);
    expect(sliderToGain(1)).toBe(1);
    expect(dbToGain(-6)).toBeCloseTo(0.501, 2);
    expect(sliderToGain(dbToSlider(-12))).toBeCloseTo(dbToGain(-12), 6);
  });

  it('spatialize: full near the centre, silent far away, pan follows screen x', () => {
    expect(spatialize(0, 20, 0)).toEqual({ gain: 1, pan: 0 });
    expect(spatialize(100, 20, 0).gain).toBe(0);
    expect(spatialize(5, 20, -2).pan).toBe(-1);
  });
});
