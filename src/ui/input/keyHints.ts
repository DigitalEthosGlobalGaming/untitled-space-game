/**
 * Live key badges: `keyBadge(action)` makes a <kbd> showing the action's current key, and
 * `keyTitle(el, text, action)` a tooltip ending in it. `setKeyHints` (called when the bindings
 * change) refreshes every one of them on the page.
 */
import type { ButtonAction } from './actions';
import { keyLabel, resolveKeys, type KeyOverrides } from './bindings';

let keys = resolveKeys({});

/** The action's first key, short (e.g. "C"), or '' when it has none. */
export function keyHint(action: ButtonAction): string {
  const k = keys.get(action)?.[0];
  return k ? keyLabel(k) : '';
}

function showBadge(el: HTMLElement): void {
  el.textContent = keyHint(el.dataset.keyAction as ButtonAction);
  el.hidden = el.textContent === '';
}

function showTitle(el: HTMLElement): void {
  const hint = keyHint(el.dataset.titleAction as ButtonAction);
  el.title = hint ? `${el.dataset.titleText} (${hint})` : (el.dataset.titleText ?? '');
}

export function keyBadge(action: ButtonAction): HTMLElement {
  const el = document.createElement('kbd');
  el.dataset.keyAction = action;
  showBadge(el);
  return el;
}

export function keyTitle(el: HTMLElement, text: string, action: ButtonAction): void {
  el.dataset.titleAction = action;
  el.dataset.titleText = text;
  showTitle(el);
}

export function setKeyHints(overrides: KeyOverrides): void {
  keys = resolveKeys(overrides);
  for (const el of document.querySelectorAll<HTMLElement>('[data-key-action]')) showBadge(el);
  for (const el of document.querySelectorAll<HTMLElement>('[data-title-action]')) showTitle(el);
}
