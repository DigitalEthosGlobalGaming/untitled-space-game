/**
 * Keyboard rebinding, pure logic. The defaults come from the tables in keyboardMouse.ts, so an
 * action (or default key) added there is rebindable at once. A player's choices are stored as
 * overrides per target ("these are its keys now"); everything else keeps its defaults. When an
 * override takes a key that is another action's default, the override wins.
 *
 * A key is a KeyboardEvent.code, or `Ctrl+<code>` for a chord (Cmd counts as Ctrl).
 */
import { ACTION_GROUPS, ACTION_INFO, type AxisAction, type ButtonAction } from './actions';
import { DEFAULT_CTRL_BINDINGS, DEFAULT_KEY_BINDINGS, DEFAULT_PAN_KEYS } from './defaultKeys';

export const PAN_TARGETS = ['panUp', 'panDown', 'panLeft', 'panRight'] as const;
export type PanTarget = (typeof PAN_TARGETS)[number];
export type BindTarget = ButtonAction | PanTarget;
export type KeyOverrides = Partial<Record<BindTarget, string[]>>;

const PAN: Record<PanTarget, { label: string; axis: [AxisAction, number] }> = {
  panUp: { label: 'Pan up', axis: ['panY', -1] },
  panDown: { label: 'Pan down', axis: ['panY', 1] },
  panLeft: { label: 'Pan left', axis: ['panX', -1] },
  panRight: { label: 'Pan right', axis: ['panX', 1] },
};

/** Keys kept per target. */
export const MAX_KEYS = 2;
const CTRL = 'Ctrl+';

const isPan = (t: string): t is PanTarget => (PAN_TARGETS as readonly string[]).includes(t);
export const isBindTarget = (t: string): t is BindTarget => isPan(t) || Object.hasOwn(ACTION_INFO, t);

export function targetLabel(t: BindTarget): string {
  return isPan(t) ? PAN[t].label : ACTION_INFO[t].label;
}

export interface BindRow {
  target: BindTarget;
  label: string;
  fixed: boolean;
}

/** Everything listed on the controls screen, grouped. */
export function bindGroups(): { group: string; rows: BindRow[] }[] {
  return ACTION_GROUPS.map((group) => {
    const rows: BindRow[] = group === 'Camera' ? PAN_TARGETS.map((target) => ({ target, label: PAN[target].label, fixed: false })) : [];
    for (const target of Object.keys(ACTION_INFO) as ButtonAction[]) {
      const info = ACTION_INFO[target];
      if (info.group === group && !info.hidden) rows.push({ target, label: info.label, fixed: !!info.fixed });
    }
    return { group, rows };
  }).filter((g) => g.rows.length > 0);
}

/** Default keys per target. */
export function defaultKeys(): Map<BindTarget, string[]> {
  const out = new Map<BindTarget, string[]>();
  const add = (t: BindTarget, key: string) => out.set(t, [...(out.get(t) ?? []), key]);
  for (const [code, [axis, dir]] of Object.entries(DEFAULT_PAN_KEYS)) {
    const t = PAN_TARGETS.find((p) => PAN[p].axis[0] === axis && PAN[p].axis[1] === dir);
    if (t) add(t, code);
  }
  for (const [code, a] of Object.entries(DEFAULT_KEY_BINDINGS)) add(a, code);
  for (const [code, a] of Object.entries(DEFAULT_CTRL_BINDINGS)) add(a, CTRL + code);
  return out;
}

/** Keys per target with the overrides applied. Every key belongs to one target only. */
export function resolveKeys(overrides: KeyOverrides): Map<BindTarget, string[]> {
  const out = new Map<BindTarget, string[]>();
  const taken = new Set<string>();
  for (const [t, keys] of Object.entries(overrides) as [BindTarget, string[]][]) {
    const free = keys.filter((k) => !taken.has(k));
    free.forEach((k) => taken.add(k));
    out.set(t, free);
  }
  for (const [t, keys] of defaultKeys()) if (!out.has(t)) out.set(t, keys.filter((k) => !taken.has(k)));
  return out;
}

/** The lookup tables the keyboard source uses. */
export interface KeyTables {
  keys: Record<string, ButtonAction>;
  ctrl: Record<string, ButtonAction>;
  pan: Record<string, [AxisAction, number]>;
}

export function keyTables(overrides: KeyOverrides): KeyTables {
  const out: KeyTables = { keys: {}, ctrl: {}, pan: {} };
  for (const [t, keys] of resolveKeys(overrides))
    for (const k of keys) {
      if (isPan(t)) out.pan[k] = PAN[t].axis;
      else if (k.startsWith(CTRL)) out.ctrl[k.slice(CTRL.length)] = t;
      else out.keys[k] = t;
    }
  return out;
}

/** Which target a key belongs to now. */
export function keyOwner(overrides: KeyOverrides, key: string): BindTarget | null {
  for (const [t, keys] of resolveKeys(overrides)) if (keys.includes(key)) return t;
  return null;
}

/** Why a key can't be bound to a target, or null. */
export function keyProblem(target: BindTarget, key: string): string | null {
  if (key === 'Escape') return 'Esc is always back';
  if (/^(F5|F11|F12|Tab|Meta|OS|Unidentified)/.test(key) || /^Ctrl\+Key[WTNRQ]$/.test(key) || key === '') return 'the browser uses that key';
  if (isPan(target) && key.startsWith(CTRL)) return 'pan needs a plain key';
  return null;
}

/**
 * Put `key` in a target's slot, taking it from whatever had it. The two targets touched become
 * overrides; the input is not changed.
 */
export function bindKey(overrides: KeyOverrides, target: BindTarget, slot: number, key: string): KeyOverrides {
  const now = resolveKeys(overrides);
  const out: KeyOverrides = { ...overrides };
  const owner = keyOwner(overrides, key);
  if (owner !== null && owner !== target) out[owner] = (now.get(owner) ?? []).filter((k) => k !== key);
  const keys = [...(now.get(target) ?? [])];
  keys[Math.min(slot, keys.length)] = key;
  out[target] = [...new Set(keys)].slice(0, Math.max(MAX_KEYS, keys.length));
  return prune(out);
}

export function unbindKey(overrides: KeyOverrides, target: BindTarget, slot: number): KeyOverrides {
  const keys = (resolveKeys(overrides).get(target) ?? []).filter((_, i) => i !== slot);
  return prune({ ...overrides, [target]: keys });
}

/** Back to a target's defaults, taking those keys back from targets that were given them. */
export function resetTarget(overrides: KeyOverrides, target: BindTarget): KeyOverrides {
  const out: KeyOverrides = { ...overrides };
  delete out[target];
  const mine = new Set(defaultKeys().get(target) ?? []);
  for (const [t, keys] of Object.entries(out) as [BindTarget, string[]][]) if (keys.some((k) => mine.has(k))) out[t] = keys.filter((k) => !mine.has(k));
  return prune(out);
}

/** Drop overrides that equal the defaults. */
function prune(o: KeyOverrides): KeyOverrides {
  const def = defaultKeys();
  const out: KeyOverrides = {};
  for (const [t, keys] of Object.entries(o) as [BindTarget, string[]][]) {
    const d = def.get(t) ?? [];
    if (d.length !== keys.length || d.some((k, i) => k !== keys[i])) out[t] = keys;
  }
  return out;
}

/** Saved overrides, validated: unknown or fixed targets and bad or duplicate keys are dropped. */
export function parseOverrides(raw: unknown): KeyOverrides {
  const out: KeyOverrides = {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out;
  const seen = new Set<string>();
  for (const [t, keys] of Object.entries(raw)) {
    if (!isBindTarget(t) || (!isPan(t) && ACTION_INFO[t].fixed) || !Array.isArray(keys)) continue;
    const ok = keys.filter((k): k is string => typeof k === 'string' && k.length < 40 && keyProblem(t, k) === null && !seen.has(k));
    if (ok.length === 0 && keys.length > 0) continue;
    ok.forEach((k) => seen.add(k));
    out[t] = [...new Set(ok)];
  }
  return out;
}

/** The binding key for a key press, or null while only a chord modifier is down. */
export function keyFromEvent(e: { code: string; ctrlKey: boolean; metaKey: boolean }): string | null {
  if (/^(Control|Meta|OS)/.test(e.code)) return null;
  return e.ctrlKey || e.metaKey ? CTRL + e.code : e.code;
}

const NAMES: Record<string, string> = {
  Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/',
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Escape: 'Esc', Delete: 'Del', Insert: 'Ins', PageUp: 'PgUp', PageDown: 'PgDn',
  ShiftLeft: 'Shift', ShiftRight: 'R Shift', AltLeft: 'Alt', AltRight: 'R Alt', Backspace: '⌫',
};

/** Short name of a key for badges: KeyC -> C, Digit1 -> 1, Ctrl+KeyZ -> Ctrl+Z. */
export function keyLabel(key: string): string {
  if (key.startsWith(CTRL)) return CTRL + keyLabel(key.slice(CTRL.length));
  return NAMES[key] ?? key.replace(/^(Key|Digit)/, '').replace(/^Numpad/, 'Num ');
}
