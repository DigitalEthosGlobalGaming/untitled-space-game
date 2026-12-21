/** Tiny DOM helpers for the holo menus. */
import { itemIconUrl } from '../../render/itemIcons';

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

/** Item tooltip text (name, what it smelts into, fuel value), installed by the app. */
let itemTitle: ((item: string) => string) | null = null;

export function setItemTitles(fn: ((item: string) => string) | null): void {
  itemTitle = fn;
}

/** An item icon; it carries the item's tooltip unless `titled` is false (own tooltip nearby). */
export function icon(item: string, cls = 'holo-icon', titled = true): HTMLImageElement {
  const img = h('img', cls);
  img.src = itemIconUrl(item);
  img.alt = '';
  if (titled && itemTitle) img.title = itemTitle(item);
  return img;
}

/** "icon qty" chip; `short` marks it red. */
export function costChip(item: string, qty: number | string, short = false): HTMLElement {
  const s = h('span', `cost-item${short ? ' short' : ''}`);
  s.append(icon(item), h('b', undefined, String(qty)));
  return s;
}

export function button(label: string, onClick: () => void, cls = 'holo-btn'): HTMLButtonElement {
  const b = h('button', cls, label);
  b.type = 'button';
  // Mouse presses never focus a holo button (a focused button would be re-pressed by Space /
  // Enter). Keyboard / controller focus navigation still works.
  b.addEventListener('mousedown', (e) => e.preventDefault());
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    if (e.detail > 0) b.blur();
    onClick();
  });
  return b;
}

export const SHORT_NAMES: Record<string, string> = { scrap_plate: 'scrap', data_core: 'data' };

/** Arrow-key / d-pad focus movement inside a container (controller-navigable later). */
export function arrowNav(root: HTMLElement): void {
  root.addEventListener('keydown', (e) => {
    const keys: Record<string, number> = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 };
    const d = keys[e.key];
    if (!d) return;
    const items = [...root.querySelectorAll<HTMLElement>('button:not(:disabled), input, select')];
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (i < 0 || (document.activeElement as HTMLElement).tagName === 'INPUT') return;
    e.preventDefault();
    items[(i + d + items.length) % items.length]?.focus();
  });
}

const SVG: Record<string, string> = {
  powered: '<path d="M9.5 1 3 9h4.2L6.5 15 13 7H8.8z"/>',
  unpowered: '<path d="M9.5 1 3 9h4.2L6.5 15 13 7H8.8z" opacity=".55"/><path d="M2 2l12 12" stroke="currentColor" stroke-width="2"/>',
  charging:
    '<rect x="1.5" y="4" width="11" height="8" rx="1" fill="none" stroke="currentColor" stroke-width="1.4"/><rect x="12.8" y="6.5" width="1.8" height="3"/><path d="M7.8 5 4.8 8.6h2.1L6.4 11l3-3.6H7.3z"/>',
  battery:
    '<rect x="1.5" y="4" width="11" height="8" rx="1" fill="none" stroke="currentColor" stroke-width="1.4"/><rect x="12.8" y="6.5" width="1.8" height="3"/><rect x="3" y="5.5" width="2.2" height="5"/>',
  waiting: '<path d="M4 1.5h8V4L9.2 8 12 12v2.5H4V12l2.8-4L4 4z" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M5.5 13h5L8 10z"/>',
  building: '<circle cx="8" cy="8" r="2.4"/><path d="M8 1.5v3M8 11.5v3M1.5 8h3M11.5 8h3M3.4 3.4l2.1 2.1M10.5 10.5l2.1 2.1M12.6 3.4l-2.1 2.1M5.5 10.5l-2.1 2.1" stroke="currentColor" stroke-width="1.6"/>',
  marked: '<path d="M3 3l10 10M13 3 3 13" stroke="currentColor" stroke-width="2.4"/>',
  collecting: '<circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="8" cy="8" r="3" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="8" cy="8" r="1"/>',
  idle: '<circle cx="8" cy="8" r="4.5" fill="none" stroke="currentColor" stroke-width="1.6"/>',
  paused: '<rect x="4" y="3" width="2.6" height="10" rx="0.6"/><rect x="9.4" y="3" width="2.6" height="10" rx="0.6"/>',
  ok: '<circle cx="8" cy="8" r="3.5"/>',
  construct: '<path d="M2 14h12M3.5 14V7l4.5-4 4.5 4v7" fill="none" stroke="currentColor" stroke-width="1.5"/><rect x="6.5" y="9" width="3" height="5"/>',
  deconstruct: '<path d="M2 14h12" stroke="currentColor" stroke-width="1.5"/><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="2"/>',
  power: '<path d="M9.5 1 3 9h4.2L6.5 15 13 7H8.8z"/>',
  overlays: '<path d="M8 1.5 14.5 5 8 8.5 1.5 5z" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M1.5 8 8 11.5 14.5 8M1.5 11 8 14.5 14.5 11" fill="none" stroke="currentColor" stroke-width="1.3"/>',
  research: '<circle cx="8" cy="8" r="2.2"/><circle cx="2.8" cy="3.2" r="1.5"/><circle cx="13.2" cy="3.2" r="1.5"/><circle cx="8" cy="14" r="1.5"/><path d="M8 8 2.8 3.2M8 8l5.2-4.8M8 8v6" stroke="currentColor" stroke-width="1.2"/>',
  drone: '<rect x="3" y="5" width="10" height="5.5" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="5" cy="12.5" r="1.6"/><circle cx="11" cy="12.5" r="1.6"/><path d="M8 5V2.5" stroke="currentColor" stroke-width="1.3"/><circle cx="8" cy="2" r="1"/>',
  atmosphere: '<circle cx="5.5" cy="9.5" r="3.5" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="11" cy="6" r="3" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="11.5" cy="12.5" r="1.5"/>',
  /** Bin: destroy (drones). */
  bin: '<path d="M2.5 4h11M6 4V2.5h4V4" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M4 4.5l.8 9.5h6.4l.8-9.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M6.6 6.5v5.5M9.4 6.5v5.5" stroke="currentColor" stroke-width="1.2"/>',
  /** Recycle: deconstruct (buildings; materials partly come back). */
  recycle:
    '<path d="M5.2 6.2 7.4 2.6a.7.7 0 0 1 1.2 0l1.6 2.6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8.9 4.2l1.4 1.1.2-1.8z"/><path d="M11.6 7.4l1.9 3.3a.7.7 0 0 1-.6 1.1H9.8" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M10.6 10.6 9.3 11.8l1.6.8z"/><path d="M7 11.8H3.1a.7.7 0 0 1-.6-1.1L4.1 8" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M3.4 9.1l1.3-1.6-1.8-.3z"/>',
  /** Speaker: audio settings. */
  speaker: '<path d="M2 6h3l4-3.5v11L5 10H2z"/><path d="M11 5.2a4 4 0 0 1 0 5.6M12.8 3.2a6.8 6.8 0 0 1 0 9.6" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>',
  /** Speaker, muted. */
  muted: '<path d="M2 6h3l4-3.5v11L5 10H2z"/><path d="M11 6l4 4M15 6l-4 4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  /** Flame: on fire. */
  fire: '<path d="M8 1.5c.5 2.6 3.8 4 3.8 7.8A3.8 3.8 0 0 1 8 13.2a3.8 3.8 0 0 1-3.8-3.9c0-1.9 1.1-2.9 1.8-4 .3 1.2.9 1.9 1.6 2.2C7.4 5.4 7.4 3.6 8 1.5z"/>',
  /** Air: an O₂ bubble. */
  air: '<circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="6.2" cy="6.2" r="1.3"/>',
  /** Bars: production rates. */
  rates: '<path d="M1.5 14.5h13" stroke="currentColor" stroke-width="1.4"/><rect x="2.5" y="8" width="2.6" height="5"/><rect x="6.7" y="4.5" width="2.6" height="8.5"/><rect x="10.9" y="1.5" width="2.6" height="11.5"/>',
  /** Lines with marks: station log. */
  log: '<path d="M5.5 3.5h9M5.5 8h9M5.5 12.5h6" stroke="currentColor" stroke-width="1.5"/><circle cx="2.4" cy="3.5" r="1.1"/><circle cx="2.4" cy="8" r="1.1"/><circle cx="2.4" cy="12.5" r="1.1"/>',
  /** Clear (X): discard a stack. */
  clear: '<path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
};

/** Small inline status / tool icon (coloured by `currentColor`). */
export function svgIcon(kind: string, cls = 'status-icon'): HTMLElement {
  const s = h('span', cls);
  s.innerHTML = `<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">${SVG[kind] ?? SVG.ok}</svg>`;
  return s;
}
