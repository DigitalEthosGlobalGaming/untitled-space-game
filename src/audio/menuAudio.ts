/**
 * Sound for the main menu, before there is a game: the station hum, low, plus button hover and
 * click. Browsers keep a page silent until the first click or key press, so everything waits for
 * that (after which a game started from the menu may play at once).
 */
import { Howl, Howler } from 'howler';
import type { AudioLevels } from './levels';
import { busDbToGain, dbToGain } from './mix';
import { soundDef, type BusId, type SoundId } from './sounds';

/** Hum level under its in-game one (dB). */
const HUM_DB = -4;

export class MenuAudio {
  private readonly levels: AudioLevels;
  private readonly howls = new Map<SoundId, Howl>();
  private readonly listeners = new AbortController();
  private readonly off: () => void;
  private hum: Howl | null = null;
  private over: Element | null = null;

  constructor(root: HTMLElement, levels: AudioLevels) {
    this.levels = levels;
    const { signal } = this.listeners;
    const opts = { capture: true, signal };
    const wake = (): void => this.wake();
    window.addEventListener('pointerdown', wake, opts);
    window.addEventListener('keydown', wake, opts);
    root.addEventListener('pointerover', (e) => {
      const b = enabledButton(e.target);
      if (b && b !== this.over) this.play('uiHover');
      this.over = b;
    }, opts);
    root.addEventListener('focusin', (e) => {
      if (enabledButton(e.target) && root.classList.contains('nav')) this.play('uiHover');
    }, opts);
    root.addEventListener('click', (e) => {
      if (enabledButton(e.target)) this.play('uiClick');
    }, opts);
    this.off = levels.onChange(() => this.apply());
    this.apply();
    if (navigator.userActivation?.hasBeenActive) wake();
  }

  dispose(): void {
    this.listeners.abort();
    this.off();
    this.hum?.unload();
    for (const h of this.howls.values()) h.unload();
    this.howls.clear();
  }

  private wake(): void {
    if (this.hum) return;
    void Howler.ctx?.resume?.();
    this.hum = this.howl('stationHum', true);
    this.hum.volume(0);
    this.hum.play();
    this.hum.once('play', () => this.hum?.fade(0, this.gain('stationHum', 'ambient', HUM_DB), 2500));
  }

  private gain(id: SoundId, bus: BusId, db = 0): number {
    return Math.min(1, busDbToGain(this.levels.settings[bus]) * dbToGain(soundDef(id).db + db));
  }

  private howl(id: SoundId, loop = false): Howl {
    return new Howl({ src: [`${import.meta.env.BASE_URL}assets/audio/${soundDef(id).files[0]}`], loop });
  }

  private play(id: 'uiHover' | 'uiClick'): void {
    if (!this.hum) return;
    let h = this.howls.get(id);
    if (!h) this.howls.set(id, (h = this.howl(id)));
    h.volume(this.gain(id, 'ui'));
    h.play();
  }

  private apply(): void {
    Howler.volume(busDbToGain(this.levels.settings.master));
    Howler.mute(this.levels.settings.muted);
    this.hum?.volume(this.gain('stationHum', 'ambient', HUM_DB));
  }
}

function enabledButton(t: EventTarget | null): Element | null {
  const b = t instanceof Element ? t.closest('button') : null;
  return b && !b.disabled ? b : null;
}
