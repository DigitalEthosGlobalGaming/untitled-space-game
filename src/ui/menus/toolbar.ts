/**
 * Screen-edge tool buttons, holo style with key hints:
 * - bottom centre: Construct (C, opens the build menu above it) and Deconstruct (X). Undo is
 *   Ctrl+Z only, with no button;
 * - bottom-left corner: Overlays, which pops a small submenu upward listing the data overlays
 *   (Power V, Atmosphere O; mutually exclusive, pick the active one again for off), with the
 *   active overlay's legend beside it;
 * - top-left corner: Research (R), the tech tree; Production (G) and the station Log (L), icons only.
 *
 * Buttons don't act directly: they tap the same input action as their hotkey, so mouse,
 * keyboard, gamepad and focus navigation all share one path. Each group is a role="toolbar" with
 * a fixed focus order and arrow-key movement, ready for controller navigation. The active tool /
 * overlay is highlighted from the controller's state each frame.
 */
import { O2_STOPS, ROOM_OPEN, type OverlayKind } from '../../render/views/overlayView';
import type { ButtonAction } from '../input/actions';
import { keyBadge, keyTitle } from '../input/keyHints';
import { arrowNav, button, h, svgIcon } from './dom';

/** Overlay types in the Overlays submenu (add new overlays here). */
const OVERLAYS: { kind: Exclude<OverlayKind, 'none'>; label: string; action: ButtonAction; icon: string }[] = [
  { kind: 'power', label: 'Power', action: 'overlayPower', icon: 'power' },
  { kind: 'atmosphere', label: 'Atmosphere', action: 'overlayAtmos', icon: 'atmosphere' },
  { kind: 'rooms', label: 'Rooms', action: 'overlayRooms', icon: 'construct' },
  { kind: 'collectors', label: 'Collectors', action: 'overlayCollectors', icon: 'collecting' },
];

export interface ToolbarState {
  paletteOpen: boolean;
  deconstruct: boolean;
  overlay: OverlayKind;
  researchOpen: boolean;
  /** Open statistics panel, if any. */
  statsPanel?: 'production' | 'log' | null;
}

export class Toolbar {
  /** Bottom-centre tools. */
  readonly root: HTMLElement;
  /** Bottom-left overlays corner (button + legend). */
  private readonly overlayCorner: HTMLElement;
  /** Top-left research corner. */
  private readonly researchCorner: HTMLElement;
  private readonly buttons = new Map<string, HTMLButtonElement>();
  private readonly legend: HTMLElement;
  private readonly overlayMenu: HTMLElement;
  private readonly overlayBtns = new Map<OverlayKind, HTMLButtonElement>();
  private readonly overlayLabel: HTMLElement;
  private overlayIcon: HTMLElement;
  private legendKind: OverlayKind = 'none';
  private shownOverlay: OverlayKind = 'none';

  constructor(parent: HTMLElement, tap: (a: ButtonAction) => void) {
    const stop = (el: HTMLElement) => el.addEventListener('pointerdown', (e) => e.stopPropagation());
    const toolBtn = (id: string, label: string, action: ButtonAction, iconKind: string, cls = '') => {
      const b = button('', () => tap(action), `holo-btn toolbar-btn${cls}`);
      keyTitle(b, label, action);
      b.setAttribute('aria-label', label);
      const ic = svgIcon(iconKind, 'toolbar-icon');
      const lab = h('span', 'toolbar-label', label);
      b.append(ic, lab);
      b.append(keyBadge(action));
      this.buttons.set(id, b);
      return { b, ic, lab };
    };

    // Bottom centre: construct / deconstruct.
    this.root = h('div', 'holo-panel toolbar');
    this.root.setAttribute('role', 'toolbar');
    this.root.setAttribute('aria-label', 'Tools');
    stop(this.root);
    this.root.append(toolBtn('construct', 'Construct', 'buildMenu', 'construct').b, toolBtn('deconstruct', 'Deconstruct', 'deconstruct', 'deconstruct', ' decon').b);
    arrowNav(this.root);

    // Bottom-left: overlays button (+ legend beside it).
    this.overlayCorner = h('div', 'overlay-corner');
    const ovBar = h('div', 'holo-panel toolbar corner-bar');
    ovBar.setAttribute('role', 'toolbar');
    ovBar.setAttribute('aria-label', 'Overlays');
    stop(ovBar);
    const ov = toolBtn('overlays', 'Overlays', 'overlayMenu', 'overlays');
    ov.b.setAttribute('aria-haspopup', 'menu');
    ov.b.append(h('span', 'toolbar-caret', '▴'));
    this.overlayLabel = ov.lab;
    this.overlayIcon = ov.ic;
    ovBar.append(ov.b);
    arrowNav(ovBar);
    this.legend = h('div', 'holo-panel overlay-legend');
    this.legend.style.display = 'none';
    this.overlayCorner.append(ovBar, this.legend);

    // Top-left: research.
    this.researchCorner = h('div', 'holo-panel toolbar corner-bar research-corner');
    this.researchCorner.setAttribute('role', 'toolbar');
    this.researchCorner.setAttribute('aria-label', 'Research, production and log');
    stop(this.researchCorner);
    this.researchCorner.append(
      toolBtn('research', 'Research', 'research', 'research').b,
      toolBtn('production', 'Production', 'production', 'rates', ' icon-only').b,
      toolBtn('log', 'Station log', 'log', 'log', ' icon-only').b,
    );
    arrowNav(this.researchCorner);

    // Overlays submenu (pops up above the Overlays button).
    this.overlayMenu = h('div', 'holo-panel toolbar-popup');
    this.overlayMenu.setAttribute('role', 'menu');
    this.overlayMenu.style.display = 'none';
    stop(this.overlayMenu);
    this.overlayMenu.append(h('div', 'holo-title', 'OVERLAYS'));
    for (const o of OVERLAYS) {
      const b = button('', () => {
        this.closeOverlayMenu();
        tap(o.action);
      }, 'holo-btn popup-item');
      b.setAttribute('role', 'menuitemradio');
      b.append(svgIcon(o.icon, 'toolbar-icon'), h('span', 'popup-name', o.label), keyBadge(o.action));
      this.overlayBtns.set(o.kind, b);
      this.overlayMenu.append(b);
    }
    const off = button('', () => {
      this.closeOverlayMenu();
      const cur = OVERLAYS.find((o) => o.kind === this.shownOverlay);
      if (cur) tap(cur.action);
    }, 'holo-btn popup-item');
    off.append(svgIcon('idle', 'toolbar-icon'), h('span', 'popup-name', 'None'));
    this.overlayBtns.set('none', off);
    this.overlayMenu.append(off);
    arrowNav(this.overlayMenu);

    parent.append(this.overlayCorner, this.researchCorner, this.overlayMenu, this.root);
  }

  /** Screen-edge HUD elements (edge-scroll dead zones). */
  hudElements(): HTMLElement[] {
    return [this.root, this.overlayCorner, this.researchCorner, this.overlayMenu];
  }

  /** Does any toolbar group hold this element (e.g. keyboard focus)? */
  contains(el: Element | null): boolean {
    return !!el && (this.root.contains(el) || this.overlayCorner.contains(el) || this.researchCorner.contains(el));
  }

  get overlayMenuOpen(): boolean {
    return this.overlayMenu.style.display !== 'none';
  }

  /** Screen rect of a toolbar button (popups anchor to it). */
  buttonRect(id: string): DOMRect | null {
    return this.buttons.get(id)?.getBoundingClientRect() ?? null;
  }

  toggleOverlayMenu(focus = false): void {
    if (this.overlayMenuOpen) {
      this.closeOverlayMenu();
      return;
    }
    this.overlayMenu.style.display = '';
    const r = this.buttonRect('overlays');
    if (r) {
      this.overlayMenu.style.left = `${Math.round(r.left)}px`;
      this.overlayMenu.style.bottom = `${Math.round(window.innerHeight - r.top + 8)}px`;
    }
    if (focus) (this.overlayBtns.get(this.shownOverlay) ?? this.overlayBtns.get('power'))?.focus();
  }

  closeOverlayMenu(): void {
    this.overlayMenu.style.display = 'none';
  }

  /** A soft pulse on a button (T100: something new to look at), until `on` is false. */
  setPulse(id: string, on: boolean): void {
    const b = this.buttons.get(id);
    if (b && b.classList.contains('pulse') !== on) b.classList.toggle('pulse', on);
  }

  /** Reflect the active tool / overlay (cheap: class toggles only). */
  update(s: ToolbarState): void {
    this.buttons.get('construct')!.classList.toggle('selected', s.paletteOpen);
    this.buttons.get('deconstruct')!.classList.toggle('selected', s.deconstruct);
    this.buttons.get('overlays')!.classList.toggle('selected', s.overlay !== 'none' || this.overlayMenuOpen);
    this.buttons.get('research')!.classList.toggle('selected', s.researchOpen);
    this.buttons.get('production')!.classList.toggle('selected', s.statsPanel === 'production');
    this.buttons.get('log')!.classList.toggle('selected', s.statsPanel === 'log');
    for (const b of this.buttons.values()) b.setAttribute('aria-pressed', String(b.classList.contains('selected')));
    if (s.overlay !== this.shownOverlay) {
      this.shownOverlay = s.overlay;
      const o = OVERLAYS.find((x) => x.kind === s.overlay);
      this.overlayLabel.textContent = o ? o.label : 'Overlays';
      this.overlayIcon.replaceWith((this.overlayIcon = svgIcon(o?.icon ?? 'overlays', 'toolbar-icon')));
      for (const [k, b] of this.overlayBtns) {
        b.classList.toggle('selected', k === s.overlay);
        b.setAttribute('aria-checked', String(k === s.overlay));
      }
    }
    if (s.overlay !== this.legendKind) this.setLegend(s.overlay);
  }

  private setLegend(kind: OverlayKind): void {
    this.legendKind = kind;
    this.legend.style.display = kind === 'none' ? 'none' : '';
    this.legend.replaceChildren();
    if (kind === 'power') {
      this.legend.append(
        h('div', 'legend-title', 'POWER'),
        swatch('legend-disc', 'node coverage (colour = network)'),
        swatch('legend-good', 'powered'),
        swatch('legend-bad', 'no power'),
        h('div', 'legend-note', 'labels: demand / supply'),
      );
    } else if (kind === 'atmosphere') {
      const stops = O2_STOPS;
      const max = stops[stops.length - 1]![0];
      const grad = stops.map(([f, c]) => `${c} ${Math.round((100 * f) / max)}%`).join(', ');
      const bar = h('div', 'legend-bar');
      bar.style.background = `linear-gradient(90deg, ${grad})`;
      const ticks = h('div', 'legend-ticks');
      ticks.append(h('span', undefined, 'vacuum'), h('span', undefined, 'thin'), h('span', undefined, 'air'));
      this.legend.append(h('div', 'legend-title', 'O₂'), bar, ticks, swatch('legend-breach', 'breach / vacuum edge'));
    } else if (kind === 'rooms') {
      const rooms = h('span', 'legend-swatch');
      rooms.style.background = 'linear-gradient(90deg, #e0574a, #e0c34a, #4ae07a, #4ab8e0, #a24ae0)';
      const open = h('span', 'legend-swatch');
      open.style.background = `#${ROOM_OPEN.getHexString()}`;
      this.legend.append(h('div', 'legend-title', 'ROOMS'), legendRow(rooms, 'sealed room (one colour each)'), legendRow(open, 'open to space'));
    } else if (kind === 'collectors') {
      const range = h('span', 'legend-swatch');
      range.style.cssText = 'border-radius: 50%; border: 2px dashed #5fe3ff';
      const off = h('span', 'legend-swatch');
      off.style.cssText = 'border-radius: 50%; border: 2px dashed #ff6a4a';
      const catchZ = h('span', 'legend-swatch');
      catchZ.style.cssText = 'border-radius: 50%; border: 2px solid #ffd66b; background: rgba(255, 214, 107, 0.25)';
      this.legend.append(h('div', 'legend-title', 'COLLECTORS'), legendRow(range, 'beam range'), legendRow(off, 'range (no power)'), legendRow(catchZ, 'catch zone'));
    }
  }
}

function swatch(cls: string, text: string): HTMLElement {
  const row = h('div', 'legend-row');
  row.append(h('span', `legend-swatch ${cls}`), h('span', undefined, text));
  return row;
}

function legendRow(sw: HTMLElement, text: string): HTMLElement {
  const row = h('div', 'legend-row');
  row.append(sw, h('span', undefined, text));
  return row;
}
