import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Game } from '../../game/game';
import { BASIC_BUILDINGS, floorRect, giveCore, makeTestGame, placeBuilt, send, steps, unlock } from '../../game/testing';
import { loadSnapshot, parseSnapshot, serializeSnapshot, snapshotSim } from '../../save/serializer';
import { queryEntities } from '../ecs/world';
import { bump, getBox } from '../inventory/inventory';
import { Pile } from '../logistics/piles';
import { initRapier } from '../physics/rapier';

beforeAll(async () => {
  await initRapier();
});

const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

function game(drones = 0, seed = 'test'): Game {
  const g = makeTestGame({ seed, drones: { startingDrones: drones } });
  unlock(g, BASIC_BUILDINGS);
  games.push(g);
  return g;
}

function lastError(g: Game): string | undefined {
  return g.sim.commandResults[g.sim.commandResults.length - 1]?.error;
}

/** A crate blueprint inside the starter ring (22, 25). */
function crateSite(g: Game): number {
  send(g, 'build.place', { building: 'storage_crate', x: 22, y: 25, rotation: 0 });
  g.sim.step();
  const site = g.construction.siteAt(g.station.grid.index(22, 25));
  expect(site).toBeGreaterThan(0);
  return site;
}

describe('blueprint pause and settings', () => {
  it('a paused site gets no deliveries and no build work, keeps its materials, and resumes', () => {
    const g = game(1);
    giveCore(g, 'scrap_plate', 4);
    giveCore(g, 'gear', 1);
    const c = g.construction;
    const site = crateSite(g);
    const input = getBox(g.sim.world, site, 'input')!;
    steps(g, 600, () => (input.items.scrap_plate ?? 0) > 0);
    expect(input.items.scrap_plate).toBeGreaterThan(0);

    send(g, 'build.setSitePaused', { site, paused: true });
    g.sim.step();
    expect(c.isPaused(site)).toBe(true);
    expect(g.drones.siteStatus(site)).toBe('paused');
    expect(c.siteReady(site)).toBe(false);
    expect(g.logistics.list().some((j) => j.to === site)).toBe(false);
    expect(g.logistics.demands().some((d) => d.to === site)).toBe(false);
    const kept = { ...input.items };
    let delivered = 0;
    g.sim.events.on('drone.dropoff', (e) => e.to === site && delivered++);
    steps(g, 600);
    expect(delivered).toBe(0);
    expect(input.items).toEqual(kept);
    expect(c.sites()).toContain(site);
    const d = g.drones.drones()[0]!;
    const t = g.drones.mind(d)!.task;
    expect(t?.kind === 'build' && t.site === site).toBe(false);

    send(g, 'build.setSitePaused', { site, paused: false });
    let done = false;
    g.sim.events.on('construction.completed', (e) => e.def === 'storage_crate' && (done = true));
    steps(g, 1200, () => done);
    expect(done).toBe(true);
    expect(c.isPaused(site)).toBe(false);
  });

  it('configureSite stores storage settings and the crate gets them on completion', () => {
    const g = game(1);
    giveCore(g, 'scrap_plate', 4);
    giveCore(g, 'gear', 1);
    const c = g.construction;
    const site = crateSite(g);
    expect(c.siteSettings(site)).toEqual({});

    send(g, 'build.configureSite', { site, settings: { filter: 'wire', priority: 9 } });
    g.sim.step();
    expect(c.siteSettings(site)).toEqual({ filter: 'wire', priority: 9 });
    // Only given keys change; priority is clamped to 0..10.
    send(g, 'build.configureSite', { site, settings: { priority: 15 } });
    g.sim.step();
    expect(c.siteSettings(site)).toEqual({ filter: 'wire', priority: 10 });
    send(g, 'build.configureSite', { site, settings: { filter: 'unobtainium' } });
    g.sim.step();
    expect(lastError(g)).toBe("unknown item 'unobtainium'");
    expect(c.siteSettings(site).filter).toBe('wire');
    // Not a storage blueprint.
    send(g, 'build.place', { building: 'platform', x: 23, y: 27, rotation: 0 });
    g.sim.step();
    const plat = c.siteAt(g.station.grid.index(23, 27));
    send(g, 'build.configureSite', { site: plat, settings: { priority: 3 } });
    g.sim.step();
    expect(lastError(g)).toBe('not a storage blueprint');
    send(g, 'build.cancel', { x: 23, y: 27 });

    let crate = -1;
    g.sim.events.on('construction.completed', (e) => e.def === 'storage_crate' && (crate = e.eid));
    steps(g, 1500, () => crate >= 0);
    expect(crate).toBeGreaterThan(0);
    const box = getBox(g.sim.world, crate, 'storage')!;
    expect(box.filter).toBe('wire');
    expect(box.priority).toBe(10);
    // Settings die with the blueprint.
    expect(c.siteSettings(site)).toEqual({});
  });

  it("filter 'none' and null (any) are kept as given", () => {
    const g = game();
    const c = g.construction;
    const site = crateSite(g);
    expect(c.configureSite(site, { filter: 'none' })).toBeUndefined();
    expect(c.siteSettings(site)).toEqual({ filter: 'none' });
    expect(c.configureSite(site, { filter: null })).toBeUndefined();
    expect(c.siteSettings(site)).toEqual({ filter: null });
    expect(c.setSitePaused(123456, true)).toBe('not a blueprint');
  });

  it('paused state and settings survive save/load', () => {
    const a = game(0, 'site-save');
    const site = crateSite(a);
    send(a, 'build.setSitePaused', { site, paused: true });
    send(a, 'build.configureSite', { site, settings: { filter: 'gear', priority: 2 } });
    a.sim.step();
    const b = game(0, 'other');
    expect(loadSnapshot(b.sim, parseSnapshot(serializeSnapshot(snapshotSim(a.sim))))).toEqual([]);
    expect(b.construction.isPaused(site)).toBe(true);
    expect(b.construction.siteSettings(site)).toEqual({ filter: 'gear', priority: 2 });
    expect(b.drones.siteStatus(site)).toBe('paused');
    expect(snapshotSim(b.sim)).toEqual(snapshotSim(a.sim));
  });

  it('cancelling a paused blueprint forgets it', () => {
    const g = game();
    const c = g.construction;
    const site = crateSite(g);
    c.setSitePaused(site, true);
    c.configureSite(site, { priority: 1 });
    send(g, 'build.cancel', { x: 22, y: 25 });
    g.sim.step();
    expect(c.isPaused(site)).toBe(false);
    expect(c.getState().pausedSites).toEqual([]);
    expect(c.getState().siteSettings).toEqual([]);
  });
});

describe('deconstructing storage', () => {
  it('drops the full contents plus the half-cost refund in one pile', () => {
    const g = game(1);
    const crate = placeBuilt(g, 'storage_crate', 22, 22); // 4 scrap + 1 gear -> refund 2 scrap
    const box = getBox(g.sim.world, crate, 'storage')!;
    box.filter = 'wire';
    bump(box.items, 'wire', 6);
    let piles: number[] = [];
    g.sim.events.on('construction.deconstructed', () => (piles = [...queryEntities(g.sim.world, [Pile])]));
    send(g, 'build.deconstruct', { x0: 22, y0: 22, x1: 22, y1: 22 });
    steps(g, 600, () => piles.length > 0);
    expect(piles.length).toBe(1);
    expect(getBox(g.sim.world, piles[0]!, 'output')!.items).toEqual({ scrap_plate: 2, wire: 6 });
  });

  it('a Large Storage crate holding its refund item stacks both in the same pile', () => {
    const g = game(1);
    unlock(g, ['storage_crate_large']);
    // South of the airlock (23, 26), joined to it by a platform at (23, 27).
    floorRect(g, 23, 27, 23, 27);
    const crate = placeBuilt(g, 'storage_crate_large', 23, 28); // 12 scrap + 3 gear -> 6 scrap + 1 gear
    const box = getBox(g.sim.world, crate, 'storage')!;
    box.filter = 'scrap_plate';
    bump(box.items, 'scrap_plate', 20);
    let piles: number[] = [];
    g.sim.events.on('construction.deconstructed', () => (piles = [...queryEntities(g.sim.world, [Pile])]));
    send(g, 'build.deconstruct', { x0: 23, y0: 28, x1: 23, y1: 28 });
    steps(g, 800, () => piles.length > 0);
    expect(piles.length).toBe(1);
    expect(getBox(g.sim.world, piles[0]!, 'output')!.items).toEqual({ scrap_plate: 26, gear: 1 });
  });
});
