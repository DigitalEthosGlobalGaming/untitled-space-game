/** Short join codes: made, read, and turned into links and broker ids. Pure, except for the random numbers. */

/** 32 letters and digits that can't be mistaken for each other (no 0/O, 1/I). */
export const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export const CODE_LENGTH = 6;
/** Keeps our codes apart from everyone else's ids on a shared broker. */
const PEER_PREFIX = 'jev-station-';
const FRAGMENT = 'join=';

export function randomCode(fill: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array = (b) => crypto.getRandomValues(b)): string {
  // 256 is a multiple of 32: every character is equally likely.
  return Array.from(fill(new Uint8Array(CODE_LENGTH)), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

/** ABCDEF -> ABC-DEF. */
export function showCode(code: string): string {
  return `${code.slice(0, 3)}-${code.slice(3)}`;
}

/** What a player typed or pasted (any case, spaces, dashes, or a whole join link) as a code, or null. */
export function readCode(text: string): string | null {
  const at = text.indexOf(`#${FRAGMENT}`);
  const code = (at < 0 ? text : text.slice(at + 1 + FRAGMENT.length)).toUpperCase().replace(/[\s\p{Pd}_]+/gu, '');
  return code.length === CODE_LENGTH && [...code].every((c) => CODE_ALPHABET.includes(c)) ? code : null;
}

export function peerIdOf(code: string): string {
  return PEER_PREFIX + code;
}

/** A link that opens the join screen with the code filled in. The fragment never reaches the web server. */
export function joinLink(code: string, page: Pick<Location, 'origin' | 'pathname'>): string {
  return `${page.origin}${page.pathname}#${FRAGMENT}${showCode(code)}`;
}

/** The code in a page's fragment: null when it isn't a join link, '' when it is one without a proper code. */
export function codeFromHash(hash: string): string | null {
  return hash.startsWith(`#${FRAGMENT}`) ? (readCode(hash) ?? '') : null;
}
