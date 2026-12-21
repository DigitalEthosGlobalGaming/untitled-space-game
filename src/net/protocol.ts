/**
 * Co-op wire protocol. Host-authoritative lockstep: the host numbers its sim steps and sends each
 * one with the commands to apply in it; every peer runs the same deterministic sim. A step is one
 * `sim.step()`. It is not the sim tick, which stands still while the game is paused.
 *
 * Messages are JSON text, except snapshot chunks, which are raw slices of the snapshot's JSON
 * behind a short header (wrapping them in JSON would escape every quote). Everything received is
 * untrusted: both decoders return null for anything malformed.
 */
import type { Command } from './commands';
import { checkClientCommand } from './commandShapes';

/** Bump on any change to the messages or to what the sim does with the same commands. */
export const PROTOCOL_VERSION = 1;

/** The host's player id, the same as in single player, so a co-op save carries on alone. */
export const HOST_PLAYER_ID = 'local';
export const MAX_NAME_LENGTH = 20;

export interface PlayerInfo {
  id: string;
  name: string;
}

/** Where a player is looking and pointing (world x, z). The cursor is null when off the map. */
export interface PresenceData {
  cursor: { x: number; z: number } | null;
  camera: { x: number; z: number };
}

/** Why a session ended. */
export type CloseCode =
  | 'left' // this side closed it
  | 'hostLeft'
  | 'lost' // the link dropped or went quiet
  | 'full'
  | 'version'
  | 'content'
  | 'protocol' // malformed or too many messages
  | 'desync' // kept diverging
  | 'slow'
  | 'joinFailed';

export const CLOSE_CODES: readonly CloseCode[] = [
  'left', 'hostLeft', 'lost', 'full', 'version', 'content', 'protocol', 'desync', 'slow', 'joinFailed',
];

export type StepCommand = Pick<Command, 'playerId' | 'type' | 'data'>;

export type ClientMessage =
  | { t: 'hello'; v: number; content: string; build: string; name: string }
  /** Snapshot loaded; the client is running. */
  | { t: 'ready' }
  | { t: 'cmd'; command: Pick<Command, 'type' | 'data'> | null }
  | { t: 'hash'; s: number; h: number }
  /** Lost track (too far behind): please send a snapshot. */
  | { t: 'resync' }
  | { t: 'pres'; data: PresenceData }
  | { t: 'ping'; n: number }
  | { t: 'pong'; n: number };

export type HostMessage =
  | { t: 'welcome'; you: string; players: PlayerInfo[]; options: Record<string, unknown> }
  | { t: 'bye'; code: CloseCode; detail: string }
  /** Step `s` is confirmed, with its commands in order. */
  | { t: 'step'; s: number; c: StepCommand[] }
  /** Part `i` of `n` of the state after step `s`. */
  | { t: 'snap'; id: number; i: number; n: number; s: number; text: string }
  | { t: 'players'; players: PlayerInfo[] }
  | { t: 'pres'; list: { id: string; data: PresenceData }[] }
  | { t: 'ping'; n: number }
  | { t: 'pong'; n: number };

// ------------------------------------------------------------------ encoding

const round = (v: number): number => Math.round(v * 100) / 100;

function packPresence(p: PresenceData): (number | null)[] {
  return [p.cursor ? round(p.cursor.x) : null, p.cursor ? round(p.cursor.z) : null, round(p.camera.x), round(p.camera.z)];
}

export function encodeClient(m: ClientMessage): string {
  if (m.t === 'cmd') return JSON.stringify({ t: 'cmd', k: m.command!.type, d: m.command!.data });
  if (m.t === 'pres') return JSON.stringify({ t: 'pres', p: packPresence(m.data) });
  return JSON.stringify(m);
}

export function encodeHost(m: HostMessage): string {
  if (m.t === 'snap') return `S${m.id},${m.i},${m.n},${m.s}|${m.text}`;
  if (m.t === 'step') {
    if (m.c.length === 0) return `{"t":"step","s":${m.s}}`;
    return JSON.stringify({ t: 'step', s: m.s, c: m.c.map((c) => [c.playerId, c.type, c.data]) });
  }
  if (m.t === 'pres') return JSON.stringify({ t: 'pres', l: m.list.map((e) => [e.id, ...packPresence(e.data)]) });
  return JSON.stringify(m);
}

// ------------------------------------------------------------------ decoding

type Raw = Record<string, unknown>;
const isObject = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const isPlayerId = (v: unknown): v is string => typeof v === 'string' && /^(local|p\d{1,6})$/.test(v);

/**
 * JSON.parse that returns undefined on bad input, and refuses `__proto__` keys (also when written
 * with \u escapes) anywhere: they would become a prototype as soon as the object is copied.
 */
export function parseUntrusted(text: string): unknown {
  if (text.includes('__proto__') || /\\u005f/i.test(text)) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Printable, trimmed, short. */
export function cleanName(name: string): string {
  return [...name.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').replace(/\s+/g, ' ').trim()].slice(0, MAX_NAME_LENGTH).join('').trim();
}

const isCoord = (n: unknown): n is number => isTime(n) && Math.abs(n) <= 1e5;

function unpackPresence(v: readonly unknown[]): PresenceData | null {
  const [x, z, cx, cz] = v;
  if (v.length !== 4 || !isCoord(cx) || !isCoord(cz)) return null;
  if (x === null && z === null) return { cursor: null, camera: { x: cx, z: cz } };
  return isCoord(x) && isCoord(z) ? { cursor: { x, z }, camera: { x: cx, z: cz } } : null;
}

/** Host side. A command with an unknown type or bad payload decodes with `command: null`. */
export function decodeClient(text: string): ClientMessage | null {
  const m = parseUntrusted(text);
  if (!isObject(m)) return null;
  switch (m.t) {
    case 'hello':
      if (!isCount(m.v) || !isText(m.content, 500) || !isText(m.build, 200) || !isText(m.name, 200)) return null;
      return { t: 'hello', v: m.v, content: m.content, build: m.build, name: cleanName(m.name) };
    case 'ready':
    case 'resync':
      return { t: m.t };
    case 'cmd':
      return { t: 'cmd', command: checkClientCommand(m.k, m.d) };
    case 'hash':
      return isCount(m.s) && isCount(m.h) ? { t: 'hash', s: m.s, h: m.h } : null;
    case 'pres': {
      const data = Array.isArray(m.p) ? unpackPresence(m.p) : null;
      return data && { t: 'pres', data };
    }
    case 'ping':
    case 'pong':
      return isTime(m.n) ? { t: m.t, n: m.n } : null;
    default:
      return null;
  }
}

function decodePlayers(v: unknown): PlayerInfo[] | null {
  if (!Array.isArray(v) || v.length > 16) return null;
  const out: PlayerInfo[] = [];
  for (const p of v) {
    if (!isObject(p) || !isPlayerId(p.id) || !isText(p.name, 200)) return null;
    out.push({ id: p.id, name: cleanName(p.name) });
  }
  return out;
}

const SNAP_HEADER = /^S(\d{1,9}),(\d{1,9}),(\d{1,9}),(\d{1,15})\|/;

/** Client side. */
export function decodeHost(text: string): HostMessage | null {
  if (text.startsWith('S')) {
    const h = SNAP_HEADER.exec(text.slice(0, 64));
    if (!h) return null;
    const [id, i, n, s] = [Number(h[1]), Number(h[2]), Number(h[3]), Number(h[4])];
    return i < n ? { t: 'snap', id, i, n, s, text: text.slice(h[0].length) } : null;
  }
  const m = parseUntrusted(text);
  if (!isObject(m)) return null;
  switch (m.t) {
    case 'welcome': {
      const players = decodePlayers(m.players);
      if (!isPlayerId(m.you) || !players || !isObject(m.options)) return null;
      return { t: 'welcome', you: m.you, players, options: m.options };
    }
    case 'bye':
      if (!CLOSE_CODES.includes(m.code as CloseCode) || !isText(m.detail, 500)) return null;
      return { t: 'bye', code: m.code as CloseCode, detail: m.detail };
    case 'step': {
      if (!isCount(m.s)) return null;
      const c: StepCommand[] = [];
      if (m.c !== undefined) {
        if (!Array.isArray(m.c)) return null;
        for (const e of m.c) {
          if (!Array.isArray(e) || !isPlayerId(e[0]) || !isText(e[1], 64) || !isObject(e[2])) return null;
          c.push({ playerId: e[0], type: e[1], data: e[2] } as unknown as StepCommand);
        }
      }
      return { t: 'step', s: m.s, c };
    }
    case 'players': {
      const players = decodePlayers(m.players);
      return players && { t: 'players', players };
    }
    case 'pres': {
      if (!Array.isArray(m.l) || m.l.length > 16) return null;
      const list: { id: string; data: PresenceData }[] = [];
      for (const e of m.l) {
        const data = Array.isArray(e) && isPlayerId(e[0]) ? unpackPresence(e.slice(1)) : null;
        if (!data) return null;
        list.push({ id: (e as [string])[0], data });
      }
      return { t: 'pres', list };
    }
    case 'ping':
    case 'pong':
      return isTime(m.n) ? { t: m.t, n: m.n } : null;
    default:
      return null;
  }
}
