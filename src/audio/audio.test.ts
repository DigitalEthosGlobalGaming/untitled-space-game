import { describe, expect, it } from 'vitest';
import { BUS_DB_MAX, BUS_DB_MIN, busDbToGain, clampBusDb, dbToGain, dbToSlider, formatDb, gainToDb, humForPower, legacySliderToDb, muffleCutoff, sliderToGain, spatialize, VoiceLimiter } from './mix';
import { crackleData } from './noiseSynth';
import { defaultSettings, parseSettings } from './settings';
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

describe('bus sliders in dB (T107)', () => {
  it('maps dB to gain with the bottom stop as silence', () => {
    expect(busDbToGain(0)).toBe(1);
    expect(busDbToGain(-6)).toBeCloseTo(0.501, 2);
    expect(busDbToGain(BUS_DB_MIN)).toBe(0);
    expect(busDbToGain(-100)).toBe(0);
    // Howler ignores a gain above 1, so the top of every slider has to stay at or below it.
    expect(busDbToGain(BUS_DB_MAX)).toBeLessThanOrEqual(1);
    expect(busDbToGain(100)).toBeCloseTo(dbToGain(BUS_DB_MAX));
    expect(clampBusDb(Number.NaN)).toBe(BUS_DB_MIN);
    expect(formatDb(-12)).toBe('−12 dB');
    expect(formatDb(3)).toBe('0 dB');
    expect(formatDb(0)).toBe('0 dB');
    expect(formatDb(BUS_DB_MIN)).toBe('off');
  });

  it('migrates old 0..1 sliders and ignores bad saved values', () => {
    expect(legacySliderToDb(1)).toBeCloseTo(0);
    expect(legacySliderToDb(0)).toBe(BUS_DB_MIN);
    expect(legacySliderToDb(dbToSlider(-12))).toBeCloseTo(-12);
    const fresh = parseSettings(null, null);
    expect(fresh).toEqual(defaultSettings());
    const s = parseSettings(JSON.stringify({ sfx: -20, ui: 'loud', muted: true, master: 99 }), null);
    expect(s.sfx).toBe(-20);
    expect(s.ui).toBe(defaultSettings().ui);
    expect(s.master).toBe(BUS_DB_MAX);
    expect(s.muted).toBe(true);
    const old = parseSettings(null, JSON.stringify({ ambient: 0.5 }));
    expect(old.ambient).toBeCloseTo(gainToDb(0.25));
    expect(parseSettings('{bad json', null)).toEqual(defaultSettings());
  });
});

describe('station sound rules (T107)', () => {
  it('the hum drops out without power, sags in a brownout, is normal when powered', () => {
    expect(humForPower(false, false).db).toBe(-Infinity);
    expect(humForPower(false, true).db).toBe(-Infinity);
    const b = humForPower(true, true);
    expect(b.db).toBeLessThan(0);
    expect(b.rate).toBeLessThan(1);
    expect(humForPower(true, false)).toEqual({ db: 0, rate: 1 });
  });

  it('the breach muffle closes from wide open as the breach builds', () => {
    expect(muffleCutoff(0)).toBe(20000);
    expect(muffleCutoff(1)).toBeCloseTo(650);
    expect(muffleCutoff(0.5)).toBeLessThan(muffleCutoff(0.2));
    expect(muffleCutoff(-1)).toBe(20000);
  });

  it('fire crackle data stays in range and is deterministic', () => {
    const a = crackleData(4410, 44100);
    const b = crackleData(4410, 44100);
    expect(a).toEqual(b);
    expect(Math.max(...a.map(Math.abs))).toBeLessThanOrEqual(1);
    expect(Math.max(...a.map(Math.abs))).toBeGreaterThan(0.2); // has pops
  });

  it('station events have sounds', () => {
    expect(cueFor('atmo.breach', { room: 1, tile: 0, x: 1, z: 2, pressure: 1 })?.sound).toBe('airBreach');
    expect(cueFor('generator.fire', { eid: 1, x: 0, z: 0, cause: 'overload', seconds: 10 })?.sound).toBe('generatorFire');
    expect(cueFor('smelter.smelted', { eid: 1, item: 'scrap_plate', outputs: [], x: 0, z: 0 })?.sound).toBe('smelted');
  });
});
