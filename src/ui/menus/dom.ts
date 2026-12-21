/** Tiny DOM helpers for the holo menus. */
import { itemIconUrl } from '../../render/itemIcons';

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

export function icon(item: string, cls = 'holo-icon'): HTMLImageElement {
  const img = h('img', cls);
  img.src = itemIconUrl(item);
  img.alt = '';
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
};

/** Small inline status / tool icon (coloured by `currentColor`). */
export function svgIcon(kind: string, cls = 'status-icon'): HTMLElement {
  const s = h('span', cls);
  s.innerHTML = `<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">${SVG[kind] ?? SVG.ok}</svg>`;
  return s;
}
