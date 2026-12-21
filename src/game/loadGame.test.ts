import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { snapshotSim, type SaveSnapshot } from '../save/serializer';
import { initRapier } from '../sim/physics/rapier';
import type { GameOptions } from './config';
import type { Game } from './game';
import { gameFromSnapshot } from './loadGame';
import { BASIC_BUILDINGS, giveCore, makeTestGame, placeBuilt, send, steps, unlock } from './testing';

beforeAll(() => initRapier());
const games: { dispose(): void }[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

const OPTS: GameOptions = { seed: 'other', think: { budgetMs: Infinity }, parent: { enabled: false } };

/** A station with a crate, drones at work, blueprints and debris about. */
function busyGame(): Game {
  const g = makeTestGame({ drones: { startingDrones: 2 }, stream: { spawnRate: 2 } });
  games.push(g);
  unlock(g, BASIC_BUILDINGS);
  giveCore(g, 'scrap_plate', 30);
  const crate = placeBuilt(g, 'storage_crate', 30, 24);
  send(g, 'storage.configure', { entity: crate, filter: 'scrap_plate' });
  placeBuilt(g, 'collector', 30, 28);
  send(g, 'build.placeMany', { building: 'platform', tiles: [[27, 24], [28, 24], [29, 24]] });
  steps(g, 200);
  return g;
}

async function reload(snap: SaveSnapshot) {
  const r = await gameFromSnapshot(snap, OPTS);
  games.push(r.game);
  return r;
}

const replaceAll = (snap: SaveSnapshot, from: string, to: string): SaveSnapshot => JSON.parse(JSON.stringify(snap).replaceAll(`"${from}"`, `"${to}"`)) as SaveSnapshot;

describe('gameFromSnapshot', () => {
  it('loads a current save exactly, with nothing to report', async () => {
    const snap = snapshotSim(busyGame().sim);
    const { game, report } = await reload(snap);
    expect(report).toEqual({ updated: false, lost: [], warnings: [] });
    expect(snapshotSim(game.sim)).toEqual(snap);
  });

  it('keeps the progress of a save from another content version', async () => {
    const g = busyGame();
    const snap = { ...snapshotSim(g.sim), contentVersion: 'base@0' };
    delete snap.sections.parent;
    delete snap.sections.breach;
    const { game, report } = await reload(snap);
    expect(report.updated).toBe(true);
    expect(report.lost).toEqual([]);
    expect(game.sim.tick).toBe(g.sim.tick);
    expect(game.itemCount('scrap_plate')).toBe(g.itemCount('scrap_plate'));
    expect([...game.sim.research.unlocked]).toEqual([...g.sim.research.unlocked]);
    steps(game, 60);
  });

  it('drops content that no longer exists and plays on', async () => {
    const g = busyGame();
    const buildings = g.station.grid.snapshot().buildings.length;
    const debris = g.salvage.field.list[0]!.def.id;
    let snap = snapshotSim(g.sim);
    for (const id of ['storage_crate', 'collector', debris]) snap = replaceAll(snap, id, `old_${id}`);
    snap = JSON.parse(JSON.stringify(snap).replaceAll('"scrap_plate":', '"old_scrap":')) as SaveSnapshot;
    const { game, report } = await reload(snap);
    expect(report.lost).toEqual(expect.arrayContaining(['old_storage_crate', 'old_collector', `old_${debris}`, 'old_scrap']));
    expect(game.station.grid.snapshot().buildings).toHaveLength(buildings - 2);
    expect(game.salvage.field.list.every((d) => d.def.id !== debris)).toBe(true);
    expect(game.physics.bodyCount).toBeLessThan(g.physics.bodyCount + 1);
    expect(game.drones.droneCount).toBe(2);
    steps(game, 200);
    // And it saves and loads clean from here on.
    expect((await reload(snapshotSim(game.sim))).report.updated).toBe(false);
  });

  it('resets a broken side section but refuses a broken station', async () => {
    const snap = snapshotSim(busyGame().sim);
    const side = structuredClone(snap);
    side.sections.logistics = { nextId: 1, jobs: 7 };
    expect((await reload(side)).report.lost).toEqual(['logistics']);
    const broken = structuredClone(snap);
    broken.sections.physics = { rapier: 'AAAA', bodies: [] };
    await expect(gameFromSnapshot(broken, OPTS)).rejects.toThrow(/./);
    await expect(gameFromSnapshot({ ...snap, format: 99 }, OPTS)).rejects.toThrow('format');
  });

  it('fills numbers a save does not have yet', async () => {
    const snap = snapshotSim(busyGame().sim);
    const sim = (snap.sections.salvage as { sim: { tuning: Record<string, number> } }).sim;
    delete sim.tuning.beamRampTime;
    const { game } = await reload(snap);
    expect(game.salvage.tuning.beamRampTime).toBeGreaterThan(0);
  });
});
