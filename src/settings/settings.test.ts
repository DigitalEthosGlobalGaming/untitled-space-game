import { describe, expect, it } from 'vitest';
import { defaultGameSettings, parseGameSettings, presetOf, serializeGameSettings, SettingsStore } from './settings';

describe('game settings', () => {
  it('round-trips, and falls back per field', () => {
    const s = defaultGameSettings();
    s.graphics.shadows = false;
    s.controls = { panSpeed: 1.7, edgeScroll: false, keys: { research: ['KeyJ'] } };
    s.gameplay.autosaveMinutes = 5;
    expect(parseGameSettings(serializeGameSettings(s))).toEqual(s);
    const bad = parseGameSettings(JSON.stringify({ v: 1, graphics: { shadows: 'yes', bloom: false, pixelRatioCap: 99 }, controls: 3, gameplay: { autosaveMinutes: 0 } }));
    expect(bad).toEqual({ ...defaultGameSettings(), graphics: { pixelRatioCap: 3, shadows: true, bloom: false, reduceFlash: false } });
  });

  it('survives junk and newer versions, and keeps the old pixel ratio cap', () => {
    for (const raw of ['{', 'null', '[]', '{"v":99,"graphics":{"bloom":false}}']) expect(parseGameSettings(raw)).toEqual(defaultGameSettings());
    expect(parseGameSettings(null, '1.25').graphics.pixelRatioCap).toBe(1.25);
    expect(parseGameSettings(null, 'x').graphics.pixelRatioCap).toBe(1.5);
  });

  it('names the preset', () => {
    expect(presetOf(defaultGameSettings().graphics)).toBe('High');
    expect(presetOf({ ...defaultGameSettings().graphics, bloom: false })).toBeNull();
  });

  it('stores and tells listeners', () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    const a = new SettingsStore(storage);
    const seen: number[] = [];
    const off = a.watch((s) => seen.push(s.controls.panSpeed));
    a.set('controls', { panSpeed: 2 });
    off();
    a.set('controls', { panSpeed: 1.5 });
    expect(seen).toEqual([1, 2]);
    expect(new SettingsStore(storage).current.controls.panSpeed).toBe(1.5);
  });
});
