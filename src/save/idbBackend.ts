/**
 * Saves in IndexedDB. Two stores: 'saves' holds `{ meta, snapshot }` records (as in version 1, so
 * old saves stay exactly where they are) and 'meta' (added in version 2) holds the metadata alone,
 * which is what listing and renaming use. Upgrading copies the metadata of every existing record.
 */
import type { SaveSnapshot } from './serializer';
import type { SaveBackend, SaveMeta } from './store';

const DB_VERSION = 2;
const SAVES = 'saves';
const META = 'meta';

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/** Resolves once the transaction is on disk. */
function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('save aborted'));
    tx.onerror = () => reject(tx.error);
  });
}

export class IdbBackend implements SaveBackend {
  private readonly db: IDBDatabase;

  private constructor(db: IDBDatabase) {
    this.db = db;
    // Another tab wants to upgrade the database: get out of its way.
    db.onversionchange = () => db.close();
  }

  static open(name = 'jev-saves', factory: IDBFactory = indexedDB): Promise<IdbBackend> {
    return new Promise((resolve, reject) => {
      const r = factory.open(name, DB_VERSION);
      let blocked = false;
      r.onupgradeneeded = () => {
        const db = r.result;
        if (!db.objectStoreNames.contains(SAVES)) db.createObjectStore(SAVES, { keyPath: 'meta.slot' });
        if (db.objectStoreNames.contains(META)) return;
        const metas = db.createObjectStore(META, { keyPath: 'slot' });
        const cursor = r.transaction!.objectStore(SAVES).openCursor();
        cursor.onsuccess = () => {
          const c = cursor.result;
          if (!c) return;
          metas.put((c.value as { meta: SaveMeta }).meta);
          c.continue();
        };
      };
      r.onblocked = () => {
        blocked = true;
        reject(new Error('the game is open in another tab'));
      };
      r.onsuccess = () => {
        if (blocked) r.result.close();
        else resolve(new IdbBackend(r.result));
      };
      r.onerror = () => reject(r.error);
    });
  }

  listMeta(): Promise<unknown[]> {
    return req(this.db.transaction(META).objectStore(META).getAll());
  }

  async snapshot(slot: string): Promise<SaveSnapshot | undefined> {
    const rec = (await req(this.db.transaction(SAVES).objectStore(SAVES).get(slot))) as { snapshot: SaveSnapshot } | undefined;
    return rec?.snapshot;
  }

  put(meta: SaveMeta, snapshot: SaveSnapshot): Promise<void> {
    const tx = this.db.transaction([SAVES, META], 'readwrite');
    tx.objectStore(SAVES).put({ meta, snapshot });
    tx.objectStore(META).put(meta);
    // Don't wait for the requests: the page may be closing.
    tx.commit?.();
    return done(tx);
  }

  putMeta(meta: SaveMeta): Promise<void> {
    const tx = this.db.transaction(META, 'readwrite');
    tx.objectStore(META).put(meta);
    return done(tx);
  }

  delete(slot: string): Promise<void> {
    const tx = this.db.transaction([SAVES, META], 'readwrite');
    tx.objectStore(SAVES).delete(slot);
    tx.objectStore(META).delete(slot);
    return done(tx);
  }
}
