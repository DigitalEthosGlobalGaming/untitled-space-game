/**
 * What to do after the page reloads. Leaving a running game always reloads the page (the one
 * teardown that can't leak WebGL, audio or listeners from any part of the game); the next step is
 * carried across in sessionStorage and used once.
 */
export type Intent = { kind: 'menu'; notice?: string } | { kind: 'new' } | { kind: 'load'; slot: string } | { kind: 'scene'; id: string };

const KEY = 'jev.intent';

export function parseIntent(raw: string | null): Intent | null {
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw) as Record<string, unknown> | null;
    if (v?.kind === 'new') return { kind: 'new' };
    if (v?.kind === 'load' && typeof v.slot === 'string') return { kind: 'load', slot: v.slot };
    if (v?.kind === 'scene' && typeof v.id === 'string') return { kind: 'scene', id: v.id };
    if (v?.kind === 'menu') return typeof v.notice === 'string' ? { kind: 'menu', notice: v.notice } : { kind: 'menu' };
  } catch {
    // Not ours.
  }
  return null;
}

/** Read and forget the intent, so a reload by hand (or a crash) lands on the main menu. */
export function takeIntent(): Intent | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    return parseIntent(raw);
  } catch {
    return null;
  }
}

/** Reload into `intent`, dropping URL modes such as ?stress. */
export function reloadInto(intent: Intent): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(intent));
  } catch {
    // No storage: the reload lands on the main menu.
  }
  if (location.search) location.replace(location.pathname);
  else location.reload();
}
