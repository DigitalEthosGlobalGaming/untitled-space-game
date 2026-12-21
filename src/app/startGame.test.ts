import { afterEach, describe, expect, it, vi } from 'vitest';
import { snapshotSim } from '../save/serializer';
import { MemoryBackend, SaveStore } from '../save/store';
import type { Game } from '../game/game';
import { startFromSlot, startNew, stressFromUrl } from './startGame';

const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

describe('startGame', () => {
  it('a broken save fails, stays as it was, and a new game never writes over it', async () => {
    const db = new MemoryBackend();
    const saves = new SaveStore(db);
    const a = await startNew(saves);
    games.push(a.game);
    const good = snapshotSim(a.game.sim);
    // The slot from before there were several saves.
    db.metas.set('autosave', { slot: 'autosave', name: 'Autosave', savedAt: 1, tick: 9, contentVersion: 'base@0' });
    const broken = { ...good, contentVersion: 'base@0', sections: { ...good.sections, physics: null } };
    db.snapshots.set('autosave', broken);
    await expect(startFromSlot(saves, 'autosave')).rejects.toThrow(/rapier/);
    const b = await startNew(saves);
    games.push(b.game);
    await saves.autosave(b.who, snapshotSim(b.game.sim));
    expect(db.snapshots.get('autosave')).toEqual(broken);
    expect(b.who.gameId).not.toBe(a.who.gameId);
  });

  it('backs a save up before playing on without something it had', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const db = new MemoryBackend();
    const saves = new SaveStore(db);
    const a = await startNew(saves);
    games.push(a.game);
    const snap = snapshotSim(a.game.sim);
    (snap.sections.core as { research: { discoveredItems: string[] } }).research.discoveredItems.push('gone_item');
    const meta = await saves.autosave(a.who, snap);
    const r = await startFromSlot(saves, meta.slot);
    games.push(r.game);
    vi.restoreAllMocks();
    expect(r.who).toEqual(a.who);
    expect(r.report!.lost).toEqual(['gone_item']);
    expect((await saves.list()).map((m) => m.name).toSorted()).toEqual(['Station 1', 'Station 1 (backup)']);
  });

  it('reads the stress URL modes', () => {
    expect(stressFromUrl('')).toBeNull();
    expect(stressFromUrl('?stress=0')).toBeNull();
    expect(stressFromUrl('?stress=1')).toBe(64);
    expect(stressFromUrl('?stress=96')).toBe(96);
    expect(stressFromUrl('?stress=saved')).toBe('saved');
  });
});
