/**
 * Save slots (T128). `SaveStore` is the slot logic (who may write where, names, metadata) over a
 * small `SaveBackend`: IndexedDB in the browser (idbBackend.ts), memory in tests.
 *
 * Every game has an id. Its autosave slot is `auto:<gameId>`, so games never overwrite each
 * other's autosave; named saves are `save:<n>`. The single 'autosave' slot from before keeps its
 * key and is the autosave of the game 'legacy'. The metadata lives beside the snapshots, so
 * listing never reads a snapshot.
 */
import type { SaveSnapshot } from './serializer';
import { checkSnapshot } from './serializer';

export const LEGACY_SLOT = 'autosave';
export const LEGACY_GAME = 'legacy';
export const STRESS_SLOT = 'stress';
const TICKS_PER_SECOND = 20;

export type SaveKind = 'auto' | 'manual' | 'stress';

export interface SaveMeta {
  slot: string;
  kind: SaveKind;
  /** The game this save belongs to (its autosave slot follows from it). */
  gameId: string;
  name: string;
  /** Wall-clock ms; metadata only, never used by the sim. */
  savedAt: number;
  tick: number;
  contentVersion: string;
  /** Station level. */
  level: number;
}

/** What the store needs from a database. `put` must be atomic (meta and snapshot together). */
export interface SaveBackend {
  listMeta(): Promise<unknown[]>;
  snapshot(slot: string): Promise<SaveSnapshot | undefined>;
  put(meta: SaveMeta, snapshot: SaveSnapshot): Promise<void>;
  putMeta(meta: SaveMeta): Promise<void>;
  delete(slot: string): Promise<void>;
}

/** Who is playing: decides the autosave slot and the default name. */
export interface GameIdentity {
  gameId: string;
  name: string;
}

export function autosaveSlot(gameId: string): string {
  if (gameId === LEGACY_GAME) return LEGACY_SLOT;
  return gameId === STRESS_SLOT ? STRESS_SLOT : `auto:${gameId}`;
}

/** Where an autosave goes when an older save of the same game is loaded over it. */
export function asideSlot(gameId: string): string {
  return `aside:${gameId}`;
}

export function playSeconds(m: Pick<SaveMeta, 'tick'>): number {
  return Math.floor(m.tick / TICKS_PER_SECOND);
}

export function levelOf(snap: SaveSnapshot): number {
  const level = (snap.sections.progress as { level?: unknown } | undefined)?.level;
  return typeof level === 'number' && Number.isFinite(level) ? level : 1;
}

export function kindOf(slot: string): SaveKind {
  if (slot === STRESS_SLOT) return 'stress';
  return slot === LEGACY_SLOT || slot.startsWith('auto:') ? 'auto' : 'manual';
}

/** Metadata from any version of the store, or null if it isn't any. */
export function parseMeta(raw: unknown): SaveMeta | null {
  const m = raw as Partial<SaveMeta> | null;
  if (typeof m !== 'object' || m === null || typeof m.slot !== 'string') return null;
  const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const legacy = m.slot === LEGACY_SLOT;
  return {
    slot: m.slot,
    kind: kindOf(m.slot),
    gameId: typeof m.gameId === 'string' ? m.gameId : legacy ? LEGACY_GAME : m.slot,
    // The old autosave was just called 'Autosave'.
    name: typeof m.name !== 'string' || (legacy && m.gameId === undefined) ? 'First station' : m.name,
    savedAt: num(m.savedAt, 0),
    tick: num(m.tick, 0),
    contentVersion: typeof m.contentVersion === 'string' ? m.contentVersion : '',
    level: num(m.level, 1),
  };
}

export const MAX_NAME = 40;
export function cleanName(name: string, fallback: string): string {
  return name.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME) || fallback;
}

/** The next free "Station N". */
export function nextStationName(saves: readonly Pick<SaveMeta, 'name'>[]): string {
  let n = 1;
  for (const s of saves) {
    const m = /^Station (\d+)\b/.exec(s.name);
    if (m) n = Math.max(n, Number(m[1]) + 1);
  }
  return `Station ${n}`;
}

export function newId(): string {
  return `${Date.now().toString(36)}${Math.floor(Math.random() * 36 ** 5).toString(36).padStart(5, '0')}`;
}

const FILE_TAG = 'jev-save';

export class SaveStore {
  private readonly db: SaveBackend;
  private readonly now: () => number;

  constructor(db: SaveBackend, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  /** Every save, newest first. */
  async list(): Promise<SaveMeta[]> {
    const all = (await this.db.listMeta()).map(parseMeta).filter((m) => m !== null);
    return all.sort((a, b) => b.savedAt - a.savedAt);
  }

  load(slot: string): Promise<SaveSnapshot | undefined> {
    return this.db.snapshot(slot);
  }

  /**
   * Write the game's own autosave slot. Reaches the backend without awaiting anything, so a save
   * started while the page is being closed still gets in.
   */
  autosave(who: GameIdentity, snapshot: SaveSnapshot): Promise<SaveMeta> {
    return this.write(autosaveSlot(who.gameId), who, snapshot);
  }

  /** A new named save. */
  saveNew(who: GameIdentity, name: string, snapshot: SaveSnapshot): Promise<SaveMeta> {
    return this.write(`save:${newId()}`, { gameId: who.gameId, name: cleanName(name, who.name) }, snapshot);
  }

  /** Replace a named save, keeping its name. Autosave slots belong to their game: refused. */
  async overwrite(slot: string, who: GameIdentity, snapshot: SaveSnapshot): Promise<SaveMeta> {
    const old = (await this.list()).find((m) => m.slot === slot);
    if (!old || old.kind !== 'manual') throw new Error('not a named save');
    return this.write(slot, { gameId: who.gameId, name: old.name }, snapshot);
  }

  async rename(slot: string, name: string): Promise<void> {
    const meta = (await this.list()).find((m) => m.slot === slot);
    if (meta) await this.db.putMeta({ ...meta, name: cleanName(name, meta.name) });
  }

  delete(slot: string): Promise<void> {
    return this.db.delete(slot);
  }

  /**
   * Call before playing on from `slot`: if the game's autosave is further along than the save, it
   * is set aside as a named save, because the resumed game will write over it. Only the furthest
   * one is kept per game.
   */
  async protectAutosave(slot: string): Promise<void> {
    const all = await this.list();
    const from = all.find((m) => m.slot === slot);
    if (!from) return;
    const auto = all.find((m) => m.slot === autosaveSlot(from.gameId));
    if (!auto || auto.slot === slot || auto.tick <= from.tick) return;
    const aside = asideSlot(from.gameId);
    const kept = all.find((m) => m.slot === aside);
    if (slot !== aside && kept && kept.tick >= auto.tick) return;
    const snap = await this.db.snapshot(auto.slot);
    if (!snap) return;
    // Resuming from the kept one itself: don't write over it while it is being loaded.
    const to = slot === aside ? `save:${newId()}` : aside;
    await this.db.put({ ...auto, slot: to, kind: 'manual', name: cleanName(`${auto.name.slice(0, MAX_NAME - 10)} (earlier)`, auto.name) }, snap);
  }

  /** Keep a copy of a save as it was, before an adapted version of it is saved over it. */
  async backup(slot: string): Promise<void> {
    const meta = (await this.list()).find((m) => m.slot === slot);
    const snap = meta && (await this.db.snapshot(slot));
    if (!snap) return;
    await this.db.put({ ...meta, slot: `save:${newId()}`, kind: 'manual', name: cleanName(`${meta.name.slice(0, MAX_NAME - 9)} (backup)`, meta.name) }, snap);
  }

  /** A save as file text. */
  async exportText(slot: string): Promise<{ name: string; text: string } | null> {
    const meta = (await this.list()).find((m) => m.slot === slot);
    const snapshot = await this.db.snapshot(slot);
    return meta && snapshot ? { name: meta.name, text: JSON.stringify({ [FILE_TAG]: 1, name: meta.name, savedAt: meta.savedAt, snapshot }) } : null;
  }

  /** Add a save from a file, as a game of its own. Throws if the text isn't a save. */
  async importText(text: string): Promise<SaveMeta> {
    const v = JSON.parse(text) as { name?: unknown; snapshot?: unknown } & Record<string, unknown>;
    if (typeof v !== 'object' || v === null || v[FILE_TAG] !== 1) throw new Error('not a save file');
    const snapshot = checkSnapshot(v.snapshot);
    if (typeof snapshot.tick !== 'number' || typeof snapshot.sections !== 'object' || snapshot.sections === null) throw new Error('not a save file');
    const name = cleanName(typeof v.name === 'string' ? v.name : '', 'Imported station');
    return this.write(`save:${newId()}`, { gameId: newId(), name }, snapshot);
  }

  private async write(slot: string, who: GameIdentity, snapshot: SaveSnapshot): Promise<SaveMeta> {
    const meta: SaveMeta = {
      slot,
      kind: kindOf(slot),
      gameId: who.gameId,
      name: who.name,
      savedAt: this.now(),
      tick: snapshot.tick,
      contentVersion: String(snapshot.contentVersion),
      level: levelOf(snapshot),
    };
    await this.db.put(meta, snapshot);
    return meta;
  }
}

/** Saves in memory: tests, and playing on when the browser gives no storage. */
export class MemoryBackend implements SaveBackend {
  readonly metas = new Map<string, unknown>();
  readonly snapshots = new Map<string, SaveSnapshot>();

  listMeta(): Promise<unknown[]> {
    return Promise.resolve([...this.metas.values()]);
  }
  snapshot(slot: string): Promise<SaveSnapshot | undefined> {
    return Promise.resolve(this.snapshots.get(slot));
  }
  put(meta: SaveMeta, snapshot: SaveSnapshot): Promise<void> {
    this.metas.set(meta.slot, meta);
    this.snapshots.set(meta.slot, structuredClone(snapshot));
    return Promise.resolve();
  }
  putMeta(meta: SaveMeta): Promise<void> {
    this.metas.set(meta.slot, meta);
    return Promise.resolve();
  }
  delete(slot: string): Promise<void> {
    this.metas.delete(slot);
    this.snapshots.delete(slot);
    return Promise.resolve();
  }
}
