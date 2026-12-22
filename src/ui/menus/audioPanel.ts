/**
 * `AudioSliders` is the sliders alone (also used by the settings screen, T130). `AudioPanel` is a speaker button in the bottom-right corner (N mutes, shown as its key
 * badge) that pops a small holo panel above it with one dB slider per bus (master, music,
 * effects, ambience, UI), a mute toggle and a reset. Values persist in localStorage through
 * AudioLevels (a UI preference, not sim state). Keyboard: Tab / arrows move between controls,
 * arrow keys move a focused slider, Esc closes.
 */
import { BUS_DB_MAX, BUS_DB_MIN, formatDb } from '../../audio/mix';
import type { AudioLevels } from '../../audio/levels';
import { SLIDER_KEYS, type BusKey } from '../../audio/settings';
import { keyBadge, keyHint } from '../input/keyHints';
import { arrowNav, button, h, svgIcon } from './dom';

/** Presses inside the panel never reach the game canvas (or the close-on-outside-press listener). */
const stop = (el: HTMLElement) => el.addEventListener('pointerdown', (e) => e.stopPropagation());

const BUS_LABELS: Record<BusKey, string> = { master: 'Master', music: 'Music', sfx: 'Effects', ambient: 'Ambience', ui: 'Interface' };

/** One dB slider per bus, a mute toggle and a reset, kept in step with the levels. */
export class AudioSliders {
  readonly root = h('div', 'audio-sliders');
  private readonly levels: AudioLevels;
  private readonly sliders = new Map<BusKey, { range: HTMLInputElement; val: HTMLElement }>();
  private readonly mute: HTMLButtonElement;
  private readonly off: () => void;

  constructor(levels: AudioLevels) {
    this.levels = levels;
    for (const k of SLIDER_KEYS) {
      const row = h('label', 'audio-row');
      const range = h('input', 'holo-range');
      range.type = 'range';
      range.min = String(BUS_DB_MIN);
      range.max = String(BUS_DB_MAX);
      range.step = '1';
      range.setAttribute('aria-label', `${BUS_LABELS[k]} volume (dB)`);
      const val = h('span', 'audio-db');
      range.addEventListener('input', () => {
        levels.setBusDb(k, Number(range.value));
        val.textContent = formatDb(Number(range.value));
        levels.sample(k);
      });
      row.append(h('span', 'audio-name', BUS_LABELS[k]), range, val);
      this.sliders.set(k, { range, val });
      this.root.append(row);
    }
    const actions = h('div', 'menu-row audio-actions');
    this.mute = button('', () => levels.toggleMute(), 'holo-btn small');
    actions.append(this.mute, button('Reset', () => levels.resetLevels(), 'holo-btn small'));
    this.root.append(actions);
    this.off = levels.onChange(() => this.sync());
    this.sync();
  }

  sync(): void {
    const s = this.levels.settings;
    for (const [k, el] of this.sliders) {
      if (Number(el.range.value) !== s[k]) el.range.value = String(s[k]);
      el.val.textContent = formatDb(s[k]);
    }
    this.mute.textContent = s.muted ? 'Unmute' : 'Mute';
    this.mute.classList.toggle('selected', s.muted);
    this.root.classList.toggle('muted', s.muted);
  }

  dispose(): void {
    this.off();
  }
}

export class AudioPanel {
  /** Bottom-right corner (speaker button). */
  readonly corner: HTMLElement;
  private readonly popup: HTMLElement;
  private readonly btn: HTMLButtonElement;
  private btnIcon: HTMLElement;
  private shownMuted: boolean | null = null;
  private readonly levels: AudioLevels;
  private readonly sliders: AudioSliders;
  private readonly off: () => void;
  private readonly listeners = new AbortController();

  constructor(parent: HTMLElement, levels: AudioLevels) {
    this.levels = levels;
    this.corner = h('div', 'holo-panel toolbar corner-bar audio-corner');
    this.corner.setAttribute('role', 'toolbar');
    this.corner.setAttribute('aria-label', 'Audio');
    stop(this.corner);
    this.btn = button('', () => this.toggle(), 'holo-btn toolbar-btn');
    this.btn.setAttribute('aria-haspopup', 'dialog');
    this.btnIcon = svgIcon('speaker', 'toolbar-icon');
    this.btn.append(this.btnIcon, keyBadge('mute'));
    this.btn.addEventListener('pointerenter', () => this.title());
    this.corner.append(this.btn);

    this.popup = h('div', 'holo-panel toolbar-popup audio-popup');
    this.popup.setAttribute('role', 'dialog');
    this.popup.setAttribute('aria-label', 'Audio levels');
    this.popup.style.display = 'none';
    stop(this.popup);
    this.sliders = new AudioSliders(levels);
    this.popup.append(h('div', 'holo-title', 'AUDIO'), this.sliders.root);
    this.popup.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      this.setOpen(false);
      this.btn.focus();
    });
    arrowNav(this.popup);
    // A press anywhere else closes it (presses inside the corner / popup don't propagate).
    window.addEventListener(
      'pointerdown',
      () => {
        if (this.isOpen) this.setOpen(false);
      },
      { signal: this.listeners.signal },
    );
    this.off = levels.onChange(() => this.sync());
    parent.append(this.corner, this.popup);
    this.sync();
  }

  dispose(): void {
    this.listeners.abort();
    this.sliders.dispose();
    this.off();
  }

  get isOpen(): boolean {
    return this.popup.style.display !== 'none';
  }

  /** Screen-edge HUD elements (edge-scroll dead zones). */
  hudElements(): HTMLElement[] {
    return [this.corner, this.popup];
  }

  toggle(): void {
    this.setOpen(!this.isOpen);
  }

  setOpen(open: boolean): void {
    this.popup.style.display = open ? '' : 'none';
    this.btn.classList.toggle('selected', open);
    this.btn.setAttribute('aria-expanded', String(open));
    if (!open) return;
    const r = this.btn.getBoundingClientRect();
    this.popup.style.right = `${Math.round(window.innerWidth - r.right)}px`;
    this.popup.style.bottom = `${Math.round(window.innerHeight - r.top + 8)}px`;
    this.sliders.sync();
  }

  private title(): void {
    const key = keyHint('mute');
    this.btn.title = (this.levels.settings.muted ? 'Audio (muted)' : 'Audio levels') + (key ? ` · ${key} toggles mute` : '');
    this.btn.setAttribute('aria-label', this.btn.title);
  }

  /** Reflect the current settings (called on every change, e.g. the mute key). */
  private sync(): void {
    const { muted } = this.levels.settings;
    if (this.shownMuted === muted) return;
    this.shownMuted = muted;
    this.btnIcon.replaceWith((this.btnIcon = svgIcon(muted ? 'muted' : 'speaker', 'toolbar-icon')));
    this.title();
  }
}
