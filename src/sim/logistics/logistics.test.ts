import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Game } from '../../game/game';
import { BASIC_BUILDINGS, giveCore, makeTestGame, placeBuilt, send, unlock } from '../../game/testing';
import { initRapier } from '../physics/rapier';
import { bump, getBox, STORAGE_FILTER_NONE, storageType } from '../inventory/inventory';
import { dropPile } from './piles';

beforeAll(async () => {
  await initRapier();
});

const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

function game(): Game {
  const g = makeTestGame();
  unlock(g, BASIC_BUILDINGS);
  games.push(g);
  return g;
}

/** A pretend drone standing at the Core. */
const DRONE = 9999;
const at = (g: Game) => ({ x: g.coreX, y: g.coreZ, capacity: 5 });

function crate(g: Game, tx: number, ty: number, priority: number, item?: string, qty = 0): number {
  const eid = placeBuilt(g, 'storage_crate', tx, ty);
  const box = getBox(g.sim.world, eid, 'storage')!;
  box.priority = priority;
  box.filter = null; // new crates accept nothing; these test crates take any item
  if (item) bump(box.items, item, qty);
  return eid;
}

describe('logistics', () => {
  it('matches a request to an offer and reserves items and space so jobs are not double-claimed', () => {
    const g = game();
    giveCore(g, 'scrap_plate', 5);
    expect(g.construction.place('platform', 23, 27)).toBeUndefined();
    const site = g.construction.siteAt(g.station.grid.index(23, 27));
    const core = getBox(g.sim.world, g.coreEid, 'output')!;
    const input = getBox(g.sim.world, site, 'input')!;

    const job = g.logistics.findJob(DRONE, at(g))!;
    expect(job).toMatchObject({ kind: 'request', item: 'scrap_plate', qty: 2, from: g.coreEid, to: site, stage: 'pickup' });
    expect(core.out.scrap_plate).toBe(2);
    expect(input.in.scrap_plate).toBe(2);
    // The site's need is fully promised: nobody else gets a job for it.
    expect(g.logistics.findJob(DRONE + 1, at(g))).toBeNull();

    // Releasing (drone lost / reassigned) frees both reservations.
    g.logistics.cancel(job.id);
    expect(core.out.scrap_plate).toBeUndefined();
    expect(input.in.scrap_plate).toBeUndefined();

    // Capacity limits the claim; the remainder stays open for another drone.
    const a = g.logistics.findJob(DRONE, { ...at(g), capacity: 1 })!;
    const b = g.logistics.findJob(DRONE + 1, { ...at(g), capacity: 1 })!;
    expect([a.qty, b.qty]).toEqual([1, 1]);
    expect(g.logistics.findJob(DRONE + 2, at(g))).toBeNull();

    // Pickup moves items out of the source; delivery fills the input.
    expect(g.logistics.pickup(a.id)).toBe(1);
    expect(core.items.scrap_plate).toBe(4);
    expect(g.logistics.deliver(a.id)).toBe(0);
    expect(input.items.scrap_plate).toBe(1);
    expect(g.logistics.pickup(b.id)).toBe(1);
    expect(g.logistics.deliver(b.id)).toBe(0);
    expect(input.items.scrap_plate).toBe(2);
    expect(core.out).toEqual({});
    expect(input.in).toEqual({});
    expect(g.construction.siteReady(site)).toBe(true);
  });

  it('a request takes from the source nearest the requester, not the one nearest the drone (B4)', () => {
    const g = game();
    const st = g.station;
    // Requester: a platform blueprint east of the station; a crate of scrap right next to it
    // (beside it, so the far pile is the shorter drone->source->requester walk).
    const c = crate(g, 27, 22, 5, 'scrap_plate', 5);
    expect(g.construction.place('platform', 27, 23)).toBeUndefined();
    const site = g.construction.siteAt(st.grid.index(27, 23));
    // A far output (a pile on the west side) with the drone standing on it.
    const px = st.originX + 15.5;
    const pz = st.originZ + 23.5;
    const pile = dropPile(g.sim, st.grid.index(15, 23), px, pz, [{ item: 'scrap_plate', qty: 5 }]);
    expect(pile).toBeGreaterThanOrEqual(0);
    getBox(g.sim.world, g.coreEid, 'output')!.items = {}; // the Core offers nothing
    const job = g.logistics.findJob(DRONE, { x: px, y: pz, capacity: 5 })!;
    expect(job).toMatchObject({ kind: 'request', item: 'scrap_plate', from: c, to: site });
  });

  it('removing an endpoint releases the reservations of jobs that touch it', () => {
    const g = game();
    giveCore(g, 'scrap_plate', 5);
    g.construction.place('platform', 23, 27);
    const site = g.construction.siteAt(g.station.grid.index(23, 27));
    const job = g.logistics.findJob(DRONE, at(g))!;
    g.construction.cancelSite(site);
    expect(g.logistics.get(job.id)).toBeUndefined();
    expect(getBox(g.sim.world, g.coreEid, 'output')!.out).toEqual({});
  });

  it('items flow from a lower-priority crate to a higher one, never the other way', () => {
    const g = game();
    const low = crate(g, 22, 22, 3, 'wire', 4);
    const high = crate(g, 25, 22, 7);
    const job = g.logistics.findJob(DRONE, at(g))!;
    expect(job).toMatchObject({ kind: 'store', from: low, to: high, item: 'wire', qty: 4 });
    // The empty unfiltered crate is now locked to wire by the incoming reservation.
    expect(storageType(getBox(g.sim.world, high, 'storage')!)).toBe('wire');
    g.logistics.cancel(job.id);

    // Swap priorities: the full crate is now the higher one, so nothing moves.
    getBox(g.sim.world, low, 'storage')!.priority = 7;
    getBox(g.sim.world, high, 'storage')!.priority = 3;
    expect(g.logistics.findJob(DRONE, at(g))).toBeNull();
    // Equal priority: no ping-pong either.
    getBox(g.sim.world, high, 'storage')!.priority = 7;
    expect(g.logistics.findJob(DRONE, at(g))).toBeNull();
  });

  it('storage pulls from outputs (piles at minimum priority, the Core) and respects filters', () => {
    const g = game();
    const c = crate(g, 22, 22, 0);
    const grid = g.station.grid;
    const pile = dropPile(g.sim, grid.index(25, 25), 1.5, 1.5, [{ item: 'gear', qty: 3 }]);
    const job = g.logistics.findJob(DRONE, at(g))!;
    expect(job).toMatchObject({ kind: 'store', from: pile, to: c, item: 'gear' });
    g.logistics.cancel(job.id);

    // Filter the crate to wire: the gear pile no longer qualifies; the Core's wire does.
    getBox(g.sim.world, c, 'storage')!.filter = 'wire';
    giveCore(g, 'wire', 2);
    const j2 = g.logistics.findJob(DRONE, at(g))!;
    expect(j2).toMatchObject({ from: g.coreEid, to: c, item: 'wire', qty: 2 });
  });

  it('delivers to input requests before storage, by request priority', () => {
    const g = game();
    giveCore(g, 'scrap_plate', 4);
    crate(g, 22, 22, 10);
    g.construction.place('platform', 23, 27);
    const site = g.construction.siteAt(g.station.grid.index(23, 27));
    const first = g.logistics.findJob(DRONE, at(g))!;
    expect(first).toMatchObject({ kind: 'request', to: site });
    const second = g.logistics.findJob(DRONE, at(g))!;
    expect(second.kind).toBe('store');
  });

  it('piles go to the Core when no crate can take them, up to its caps', () => {
    const g = game();
    giveCore(g, 'scrap_plate', 29);
    const grid = g.station.grid;
    const pile = dropPile(g.sim, grid.index(22, 25), -1.5, 1.5, [{ item: 'scrap_plate', qty: 4 }]);
    const job = g.logistics.findJob(DRONE, at(g))!;
    expect(job).toMatchObject({ kind: 'dump', from: pile, to: g.coreEid, item: 'scrap_plate', qty: 1 });
    expect(g.logistics.findJob(DRONE, at(g))).toBeNull();
  });

  it('new crates (1×1 and 2×2) default to filter none and take nothing; switching to any lets them fill', () => {
    const g = game();
    giveCore(g, 'scrap_plate', 5);
    const small = placeBuilt(g, 'storage_crate', 22, 22);
    const large = placeBuilt(g, 'storage_crate_large', 28, 22);
    for (const eid of [small, large]) expect(getBox(g.sim.world, eid, 'storage')!.filter).toBe(STORAGE_FILTER_NONE);
    expect(g.logistics.demands().filter((d) => d.kind === 'store')).toEqual([]);
    expect(g.logistics.findJob(DRONE, at(g))).toBeNull();
    send(g, 'storage.configure', { entity: small, filter: null });
    g.sim.step();
    expect(getBox(g.sim.world, small, 'storage')!.filter).toBeNull();
    expect(g.logistics.findJob(DRONE, at(g))).toMatchObject({ kind: 'store', to: small, item: 'scrap_plate' });
    // A saved crate keeps its filter (it is part of the box).
    send(g, 'storage.configure', { entity: large, filter: 'wire' });
    g.sim.step();
    expect(getBox(g.sim.world, large, 'storage')!.filter).toBe('wire');
  });

  it('items a crate no longer accepts are hauled out to a crate that does, else to the Core', () => {
    const g = game();
    const a = crate(g, 22, 22, 9, 'scrap_plate', 4);
    const b = crate(g, 25, 22, 0);
    // Same filter: b (lower priority) never pulls from a.
    expect(g.logistics.findJob(DRONE, at(g))).toBeNull();
    getBox(g.sim.world, a, 'storage')!.filter = 'circuit';
    expect(g.logistics.findJob(DRONE, at(g))).toMatchObject({ kind: 'store', from: a, to: b, item: 'scrap_plate', qty: 4 });
    // With nowhere to store it, the Core takes it.
    const g2 = game();
    const c = crate(g2, 22, 22, 5, 'wire', 3);
    getBox(g2.sim.world, c, 'storage')!.filter = STORAGE_FILTER_NONE;
    expect(g2.logistics.findJob(DRONE, at(g2))).toMatchObject({ kind: 'dump', from: c, to: g2.coreEid, item: 'wire', qty: 3 });
  });
});
