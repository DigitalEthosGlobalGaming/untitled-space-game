import { describe, expect, it } from 'vitest';
import { ACTION_INFO, type ButtonAction } from './actions';
import { bindGroups, bindKey, defaultKeys, keyFromEvent, keyLabel, keyOwner, keyProblem, keyTables, parseOverrides, resetTarget, resolveKeys, unbindKey } from './bindings';
import { DEFAULT_CTRL_BINDINGS, DEFAULT_KEY_BINDINGS, DEFAULT_PAN_KEYS } from './defaultKeys';

describe('key bindings', () => {
  it('without overrides gives exactly the default tables', () => {
    const t = keyTables({});
    expect(t.keys).toEqual(DEFAULT_KEY_BINDINGS);
    expect(t.ctrl).toEqual(DEFAULT_CTRL_BINDINGS);
    expect(t.pan).toEqual(DEFAULT_PAN_KEYS);
  });

  it('lists every action that is not hidden, once', () => {
    const listed = bindGroups().flatMap((g) => g.rows.map((r) => r.target));
    expect(new Set(listed).size).toBe(listed.length);
    for (const a of Object.keys(ACTION_INFO) as ButtonAction[]) expect(listed.includes(a)).toBe(!ACTION_INFO[a].hidden);
    // Anything with a default key can be seen and changed.
    for (const a of Object.values(DEFAULT_KEY_BINDINGS)) expect(listed).toContain(a);
  });

  it('takes a key from its old action and back on reset', () => {
    let o = bindKey({}, 'research', 0, 'KeyX');
    expect(keyTables(o).keys.KeyX).toBe('research');
    expect(resolveKeys(o).get('deconstruct')).toEqual([]);
    expect(keyTables(o).keys.KeyR).toBeUndefined();
    o = resetTarget(o, 'deconstruct');
    expect(keyTables(o).keys.KeyX).toBe('deconstruct');
    expect(resolveKeys(o).get('research')).toEqual([]);
    expect(resetTarget(o, 'research')).toEqual({});
  });

  it('binds a second key and chords, and unbinds', () => {
    let o = bindKey({}, 'research', 1, 'Ctrl+KeyJ');
    expect(keyTables(o)).toMatchObject({ keys: { KeyR: 'research' }, ctrl: { KeyJ: 'research' } });
    o = unbindKey(o, 'research', 1);
    expect(o).toEqual({});
    expect(resolveKeys(unbindKey({}, 'pullGentle', 0)).get('pullGentle')).toEqual(['ShiftRight']);
  });

  it('pan keys share the key space with actions', () => {
    const o = bindKey({}, 'panUp', 0, 'KeyC');
    const t = keyTables(o);
    expect(t.pan.KeyC).toEqual(['panY', -1]);
    expect(t.keys.KeyC).toBeUndefined();
    expect(keyOwner(o, 'KeyC')).toBe('panUp');
  });

  it('refuses Esc and browser keys', () => {
    expect(keyProblem('research', 'Escape')).not.toBeNull();
    expect(keyProblem('research', 'Ctrl+KeyW')).not.toBeNull();
    expect(keyProblem('panUp', 'Ctrl+KeyJ')).not.toBeNull();
    expect(keyProblem('research', 'KeyJ')).toBeNull();
  });

  it('drops bad saved data', () => {
    expect(parseOverrides(null)).toEqual({});
    expect(parseOverrides({ nope: ['KeyA'], cancel: ['KeyJ'], research: ['KeyJ', 5, 'Escape'], pause: ['KeyJ'], undo: [] })).toEqual({ research: ['KeyJ'], undo: [] });
  });

  it('names keys', () => {
    expect([...defaultKeys().get('undo')!].map(keyLabel)).toEqual(['Ctrl+Z']);
    expect(keyLabel('Digit1')).toBe('1');
    expect(keyFromEvent({ code: 'ControlLeft', ctrlKey: true, metaKey: false })).toBeNull();
    expect(keyFromEvent({ code: 'KeyK', ctrlKey: false, metaKey: true })).toBe('Ctrl+KeyK');
  });
});
