/**
 * IndexedDB save slots: one autosave slot plus named manual slots.
 * Snapshots are stored as structured-cloned objects (no JSON step needed).
 */
import type { SaveSnapshot } from './serializer';

export const AUTOSAVE_SLOT = 'autosave';

export interface SaveMeta {
  slot: string;
  name: string;
  /** Wall-clock ms; metadata only, never used by the sim. */
  savedAt: number;
  tick: number;
  contentVersion: string;
}

interface SaveRecord {
  meta: SaveMeta;
  snapshot: SaveSnapshot;
}

const STORE = 'saves';

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

export class SaveStore {
  private db: IDBDatabase | null = null;
  private readonly dbName: string;
  private readonly factory: IDBFactory;

  constructor(dbName = 'jev-saves', factory: IDBFactory = indexedDB) {
    this.dbName = dbName;
    this.factory = factory;
  }

  async open(): Promise<void> {
    if (this.db) return;
    const r = this.factory.open(this.dbName, 1);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'meta.slot' });
    };
    this.db = await req(r);
  }

  close(): void {
    this.db?.close();
    this.db = null;
  }

  async save(slot: string, snapshot: SaveSnapshot, name = slot): Promise<SaveMeta> {
    const meta: SaveMeta = { slot, name, savedAt: Date.now(), tick: snapshot.tick, contentVersion: snapshot.contentVersion };
    const record: SaveRecord = { meta, snapshot };
    await req(this.tx('readwrite').put(record));
    return meta;
  }

  autosave(snapshot: SaveSnapshot): Promise<SaveMeta> {
    return this.save(AUTOSAVE_SLOT, snapshot, 'Autosave');
  }

  async load(slot: string): Promise<SaveSnapshot | undefined> {
    const rec = (await req(this.tx('readonly').get(slot))) as SaveRecord | undefined;
    return rec?.snapshot;
  }

  async list(): Promise<SaveMeta[]> {
    const all = (await req(this.tx('readonly').getAll())) as SaveRecord[];
    return all.map((r) => r.meta).sort((a, b) => b.savedAt - a.savedAt);
  }

  async delete(slot: string): Promise<void> {
    await req(this.tx('readwrite').delete(slot));
  }

  private tx(mode: IDBTransactionMode): IDBObjectStore {
    if (!this.db) throw new Error('SaveStore not open; call open() first');
    return this.db.transaction(STORE, mode).objectStore(STORE);
  }
}
