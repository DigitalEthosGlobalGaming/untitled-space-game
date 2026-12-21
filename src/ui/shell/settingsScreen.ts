/**
 * Settings (T130), the same screen from the main and the pause menu: audio levels, graphics,
 * controls with key rebinding, gameplay. Every change applies at once and is kept.
 */
import type { AudioLevels } from '../../audio/levels';
import { AUTOSAVE_MINUTES, PAN_SPEED, presetOf, QUALITY_PRESETS, RATIO_CAPS, type QualityPreset, type SettingsStore } from '../../settings/settings';
import { bindGroups, bindKey, keyFromEvent, keyLabel, keyOwner, keyProblem, MAX_KEYS, resetTarget, resolveKeys, targetLabel, unbindKey, type BindRow, type BindTarget } from '../input/bindings';
import { AudioSliders } from '../menus/audioPanel';
import { button, h } from '../menus/dom';
import type { Screen } from './menuShell';

const TABS = ['Audio', 'Graphics', 'Controls', 'Gameplay'] as const;
type Tab = (typeof TABS)[number];

/** `refocus` puts the focus back in the menu after a rebuild. */
export function settingsScreen(settings: SettingsStore, levels: AudioLevels, refocus: () => void): Screen {
  const root = h('div', 'settings');
  const tabs = h('div', 'settings-tabs');
  tabs.setAttribute('role', 'tablist');
  const page = h('div', 'settings-page');
  root.append(tabs, page);
  const sliders = new AudioSliders(levels);

  /** Waiting for a key for this target's slot, or for the player to settle a conflict. */
  let capture: { target: BindTarget; slot: number; taken?: { key: string; by: BindTarget }; problem?: string } | null = null;
  let tab: Tab = 'Audio';

  /** One row of mutually exclusive buttons. */
  function choice<T>(label: string, options: readonly (readonly [string, T])[], current: T, pick: (v: T) => void): HTMLElement {
    const row = h('div', 'set-row');
    const group = h('div', 'set-choice');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', label);
    for (const [text, value] of options) {
      const b = button(text, () => {
        pick(value);
        render(`${label}|${text}`);
      });
      b.dataset.id = `${label}|${text}`;
      b.classList.toggle('selected', value === current);
      b.setAttribute('aria-pressed', String(value === current));
      group.append(b);
    }
    row.append(h('span', 'set-name', label), group);
    return row;
  }
  const toggle = (label: string, on: boolean, pick: (v: boolean) => void): HTMLElement => choice(label, [['On', true], ['Off', false]], on, pick);

  function graphics(): HTMLElement[] {
    const g = settings.current.graphics;
    const caps = [...new Set<number>([...RATIO_CAPS, g.pixelRatioCap])].toSorted((a, b) => a - b);
    return [
      choice<QualityPreset | null>('Quality', (Object.keys(QUALITY_PRESETS) as QualityPreset[]).map((p) => [p, p] as const), presetOf(g), (p) => p && settings.set('graphics', QUALITY_PRESETS[p])),
      choice('Resolution limit', caps.map((c) => [`${c}×`, c] as const), g.pixelRatioCap, (pixelRatioCap) => settings.set('graphics', { pixelRatioCap })),
      toggle('Shadows', g.shadows, (shadows) => settings.set('graphics', { shadows })),
      toggle('Bloom', g.bloom, (bloom) => settings.set('graphics', { bloom })),
      toggle('Reduce flashing', g.reduceFlash, (reduceFlash) => settings.set('graphics', { reduceFlash })),
    ];
  }

  function keyRow({ target, label, fixed }: BindRow, keys: readonly string[]): HTMLElement {
    const row = h('div', 'set-row key-row');
    const cells = h('div', 'set-choice');
    row.append(h('span', 'set-name', label), cells);
    if (fixed) {
      cells.append(h('span', 'key-fixed', keys.map(keyLabel).join(' ')));
      return row;
    }
    const mine = capture?.target === target ? capture : null;
    for (let slot = 0; slot < Math.max(MAX_KEYS, keys.length); slot++) {
      const key = keys[slot];
      const waiting = mine?.slot === slot && !mine.taken;
      const b = button(waiting ? 'press a key' : key ? keyLabel(key) : '+', () => {
        capture = waiting ? null : { target, slot };
        render(b.dataset.id);
      }, `holo-btn key-cell${key ? '' : ' none'}`);
      b.dataset.id = `key|${target}|${slot}`;
      b.setAttribute('aria-label', `${label}, key ${slot + 1}: ${key ? keyLabel(key) : 'none'}`);
      b.classList.toggle('selected', waiting);
      cells.append(b);
    }
    const set = (next: ReturnType<typeof bindKey>): void => {
      const back = `key|${target}|${mine?.slot ?? 0}`;
      capture = null;
      settings.set('controls', { keys: next });
      render(back);
    };
    const now = settings.current.controls.keys;
    if (mine?.taken) {
      const { key, by } = mine.taken;
      const take = button('Use here', () => set(bindKey(now, target, mine.slot, key)), 'holo-btn small danger');
      take.dataset.autofocus = '';
      cells.append(h('span', 'key-note', `${keyLabel(key)} is ${targetLabel(by)}`), take, button('Cancel', () => cancelCapture(), 'holo-btn small'));
    } else if (mine) {
      if (mine.problem) cells.append(h('span', 'key-note', mine.problem));
      if (keys[mine.slot]) cells.append(button('Clear', () => set(unbindKey(now, target, mine.slot)), 'holo-btn small'));
    } else if (now[target]) cells.append(button('Reset', () => set(resetTarget(now, target)), 'holo-btn small'));
    return row;
  }

  function controls(): HTMLElement[] {
    const c = settings.current.controls;
    const pan = h('label', 'set-row');
    const range = h('input', 'holo-range');
    range.type = 'range';
    range.min = String(PAN_SPEED.min);
    range.max = String(PAN_SPEED.max);
    range.step = String(PAN_SPEED.step);
    range.value = String(c.panSpeed);
    const val = h('span', 'audio-db', `${c.panSpeed.toFixed(1)}×`);
    range.addEventListener('input', () => {
      settings.set('controls', { panSpeed: Number(range.value) });
      val.textContent = `${Number(range.value).toFixed(1)}×`;
    });
    pan.append(h('span', 'set-name', 'Pan speed'), range, val);
    const out = [pan, toggle('Pan at screen edges', c.edgeScroll, (edgeScroll) => settings.set('controls', { edgeScroll }))];
    const keys = resolveKeys(c.keys);
    for (const g of bindGroups()) {
      out.push(h('div', 'menu-heading', g.group));
      for (const r of g.rows) out.push(keyRow(r, keys.get(r.target) ?? []));
    }
    const all = button('Reset all keys', () => {
      capture = null;
      settings.set('controls', { keys: {} });
      render('reset-all');
    });
    all.dataset.id = 'reset-all';
    all.disabled = Object.keys(c.keys).length === 0;
    out.push(all);
    return out;
  }

  const gameplay = (): HTMLElement[] => [
    choice('Autosave every', AUTOSAVE_MINUTES.map((m) => [`${m} min`, m as number] as const), settings.current.gameplay.autosaveMinutes, (autosaveMinutes) => settings.set('gameplay', { autosaveMinutes })),
  ];

  /** Rebuild; `focusId` gets the focus back (keyboard and gamepad players keep their place). */
  function render(focusId?: string): void {
    tabs.replaceChildren(
      ...TABS.map((t) => {
        const b = button(t, () => {
          tab = t;
          capture = null;
          page.scrollTop = 0;
          render(`tab|${t}`);
        }, 'holo-btn settings-tab');
        b.dataset.id = `tab|${t}`;
        b.setAttribute('role', 'tab');
        b.setAttribute('aria-selected', String(t === tab));
        b.classList.toggle('selected', t === tab);
        return b;
      }),
    );
    const at = page.scrollTop;
    page.replaceChildren(...(tab === 'Audio' ? [sliders.root] : tab === 'Graphics' ? graphics() : tab === 'Controls' ? controls() : gameplay()));
    page.scrollTop = at;
    const again = capture?.taken ? null : [...root.querySelectorAll<HTMLButtonElement>('[data-id]')].find((el) => el.dataset.id === focusId && !el.disabled);
    if (again) again.focus({ preventScroll: true });
    else refocus();
  }

  function cancelCapture(): void {
    const id = capture ? `key|${capture.target}|${capture.slot}` : undefined;
    capture = null;
    render(id);
  }

  render();
  return {
    title: 'SETTINGS',
    el: root,
    back: () => {
      if (!capture) return false;
      cancelCapture();
      return true;
    },
    key: (e) => {
      // Settling a conflict is ordinary menu navigation.
      if (!capture || capture.taken) return false;
      if (e.code === 'Escape' || e.repeat) {
        if (!e.repeat) cancelCapture();
        return true;
      }
      const key = keyFromEvent(e);
      if (key === null) return true;
      const { target, slot } = capture;
      const id = `key|${target}|${slot}`;
      const problem = keyProblem(target, key);
      const now = settings.current.controls.keys;
      const by = keyOwner(now, key);
      if (problem) capture = { target, slot, problem };
      else if (by !== null && by !== target) capture = { target, slot, taken: { key, by } };
      else {
        capture = null;
        settings.set('controls', { keys: bindKey(now, target, slot, key) });
      }
      render(id);
      return true;
    },
    dispose: () => sliders.dispose(),
  };
}
