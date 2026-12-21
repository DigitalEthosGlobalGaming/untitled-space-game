import { beforeEach, describe, expect, it } from 'vitest';
import type { SaveSnapshot } from './serializer';
import { cleanName, LEGACY_GAME, MemoryBackend, nextStationName, playSeconds, SaveStore, type GameIdentity } from './store';

const snap = (tick: number, level?: number): SaveSnapshot => ({
  format: 1,
  contentVersion: 'base@1',
  tick,
  rng: {} as SaveSnapshot['rng'],
  ecs: { dense: [], aliveCount: 0, maxId: 0, components: {} },
  sections: level === undefined ? {} : { progress: { level } },
});

const A: GameIdentity = { gameId: 'a', name: 'Station 1' };
const B: GameIdentity = { gameId: 'b', name: 'Station 2' };

let db: MemoryBackend;
let store: SaveStore;
let clock = 0;
beforeEach(() => {
  db = new MemoryBackend();
  clock = 1000;
  store = new SaveStore(db, () => ++clock);
});

describe('SaveStore', () => {
  it('gives each game its own autosave', async () => {
    await store.autosave(A, snap(100));
    await store.autosave(B, snap(5));
    await store.autosave(B, snap(10));
    const list = await store.list();
    expect(list.map((m) => [m.name, m.tick, m.kind])).toEqual([['Station 2', 10, 'auto'], ['Station 1', 100, 'auto']]);
  });

  it('keeps the old single autosave, as a game of its own', async () => {
    db.metas.set('autosave', { slot: 'autosave', name: 'Autosave', savedAt: 5, tick: 4000, contentVersion: 'base@0' });
    db.snapshots.set('autosave', snap(4000));
    const [old] = await store.list();
    expect(old).toMatchObject({ kind: 'auto', gameId: LEGACY_GAME, level: 1, tick: 4000 });
    expect(playSeconds(old!)).toBe(200);
    // A new game doesn't touch it; playing on from it does update it.
    await store.autosave(A, snap(1));
    expect((await store.load('autosave'))!.tick).toBe(4000);
    await store.autosave(old!, snap(4100));
    expect((await store.load('autosave'))!.tick).toBe(4100);
    expect(await store.list()).toHaveLength(2);
  });

  it('saves, overwrites, renames and deletes named saves', async () => {
    const m = await store.saveNew(A, '  my   base ', snap(20, 3));
    expect(m).toMatchObject({ name: 'my base', kind: 'manual', level: 3 });
    await store.overwrite(m.slot, A, snap(40));
    expect((await store.load(m.slot))!.tick).toBe(40);
    await store.rename(m.slot, 'other');
    expect((await store.list())[0]).toMatchObject({ name: 'other', tick: 40 });
    await store.rename(m.slot, '   ');
    expect((await store.list())[0]!.name).toBe('other');
    const auto = await store.autosave(A, snap(50));
    await expect(store.overwrite(auto.slot, B, snap(1))).rejects.toThrow('not a named save');
    await store.delete(m.slot);
    expect(await store.list()).toHaveLength(1);
  });

  it('lists without reading snapshots', async () => {
    await store.saveNew(A, 'x', snap(20));
    db.snapshot = () => Promise.reject(new Error('read'));
    expect(await store.list()).toHaveLength(1);
  });

  it('sets a further autosave aside before an older save is resumed, keeping the furthest', async () => {
    const old = await store.saveNew(A, 'old', snap(100));
    await store.autosave(A, snap(500));
    await store.protectAutosave(old.slot);
    const aside = (await store.list()).find((m) => m.name.includes('earlier'))!;
    expect(aside).toMatchObject({ tick: 500, kind: 'manual', gameId: 'a' });
    await store.autosave(A, snap(200));
    await store.protectAutosave(old.slot);
    expect((await store.load(aside.slot))!.tick).toBe(500);
    expect(await store.list()).toHaveLength(3);
    // Nothing to protect: the save is the newest state.
    await store.protectAutosave(aside.slot);
    expect(await store.list()).toHaveLength(3);
  });

  it('exports and imports as a separate game', async () => {
    const m = await store.saveNew(A, 'base', snap(20, 2));
    const file = (await store.exportText(m.slot))!;
    const back = await store.importText(file.text);
    expect(back).toMatchObject({ name: 'base', tick: 20, level: 2 });
    expect(back.gameId).not.toBe('a');
    for (const bad of ['{}', 'nope', '{"jev-save":1}', '{"jev-save":1,"snapshot":{"format":1,"ecs":{}}}']) await expect(store.importText(bad)).rejects.toThrow(/./);
  });

  it('names', () => {
    expect(nextStationName([])).toBe('Station 1');
    expect(nextStationName([{ name: 'Station 3 (backup)' }, { name: 'base' }])).toBe('Station 4');
    expect(cleanName('x'.repeat(99), '')).toHaveLength(40);
  });
});
