import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Game } from '../../game/game';
import { makeTestGame, unlock, unlockAll } from '../../game/testing';
import { initRapier } from '../../sim/physics/rapier';
import { codexEntry, codexItems } from './codexModel';

beforeAll(async () => {
  await initRapier();
});

let g: Game;
afterEach(() => g.dispose());

describe('item codex (T126)', () => {
  it('every item has a one-line description', () => {
    g = makeTestGame();
    for (const d of g.sim.registry.items.all()) {
      expect(d.description).toBeTruthy();
      expect(d.description!.length).toBeLessThanOrEqual(64);
    }
  });

  it('derives uses, products and sources from the defs', () => {
    g = makeTestGame();
    unlockAll(g);
    for (const d of g.sim.registry.items.all()) g.sim.discoverItem(d.id);
    const gear = codexEntry(g, 'gear');
    expect(gear.usedIn).toContainEqual({ kind: 'build', name: 'Smelter', note: '×4', known: true });
    expect(gear.usedIn.some((l) => l.kind === 'research' && l.name === 'Bulk Storage')).toBe(true);
    expect(gear.becomes).toContainEqual({ kind: 'smelt', name: 'Iron', item: 'iron', note: '×1', known: true });
    expect(gear.becomes).toContainEqual({ kind: 'recycle', name: 'Scrap Plate', item: 'scrap_plate', note: '×1 · 50%', known: true });
    expect(gear.sources).toContainEqual({ kind: 'craft', name: 'Fabricator', note: '×1', known: true });
    expect(gear.sources).toContainEqual({ kind: 'salvage', name: 'Hull Chunk', known: true });
    expect(codexEntry(g, 'fuel_cell').usedIn.some((l) => l.kind === 'fuel')).toBe(true);
    expect(codexEntry(g, 'iron').sources.map((l) => l.name)).toContain('Gear');
    // Ejected cargo rolls no loot of its own, so it is not a source.
    expect(codexEntry(g, 'scrap_plate').sources.map((l) => l.name)).not.toContain('Ejected Cargo');
    for (const l of [...gear.usedIn, ...gear.becomes, ...gear.sources]) expect(l.known).toBe(true);
  });

  it('marks what the station has not met as unknown', () => {
    g = makeTestGame();
    g.sim.discoverItem('gear');
    expect(codexItems(g).filter((i) => i.found).map((i) => i.id)).toEqual(['gear']);
    const line = (kind: string, name: string) => {
      const e = codexEntry(g, 'gear');
      return [...e.usedIn, ...e.becomes].find((l) => l.kind === kind && l.name === name)!.known;
    };
    expect(line('build', 'Smelter')).toBe(false);
    expect(line('smelt', 'Iron')).toBe(false);
    unlock(g, ['smelter']);
    g.sim.discoverItem('iron');
    expect(line('build', 'Smelter')).toBe(true);
    expect(line('smelt', 'Iron')).toBe(true);
  });
});
