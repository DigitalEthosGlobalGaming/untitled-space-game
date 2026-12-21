import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Game } from '../../game/game';
import { giveCore, makeTestGame, placeBuilt, send, steps } from '../../game/testing';
import { makeCommand } from '../../net/commands';
import { bump, getBox } from '../../sim/inventory/inventory';
import { initRapier } from '../../sim/physics/rapier';
import { pickAt, pickDetails, pickStatus, pickValid, type DetailRow } from './inspect';

beforeAll(async () => {
  await initRapier();
});

const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

const items = (rows: DetailRow[]) => rows.flatMap((r) => (r.kind === 'item' ? [r.item] : []));

describe('inspect details (headless)', () => {
  it('Core panel: status has charging x/y and no drone count; stores list base items, later tiers only when held', () => {
    const g = makeTestGame({ drones: { startingDrones: 2 } });
    games.push(g);
    const core = { kind: 'core', eid: g.coreEid } as const;
    const secs = pickDetails(g, core);
    const status = secs.find((s) => s.title === 'Status')!;
    expect(status.rows.some((r) => r.kind === 'text' && r.label === 'charging' && /^\d+\/3/.test(r.value))).toBe(true);
    expect(JSON.stringify(secs)).not.toMatch(/drones?:|"drones"/);
    const stores = secs.find((s) => s.title === 'Stores')!;
    expect(items(stores.rows)).toEqual(['scrap_plate', 'gear', 'wire', 'circuit', 'data_core']);
    expect(items(stores.rows)).not.toContain('silicon');
    giveCore(g, 'silicon', 3);
    const after = pickDetails(g, core).find((s) => s.title === 'Stores')!;
    expect(after.rows.find((r) => r.kind === 'item' && r.item === 'silicon')).toMatchObject({ count: 3 });
    expect(pickStatus(g, core).label).not.toBe('');
  });

  it('Core panel has no Research section (research shows only in the tech tree)', () => {
    const g = makeTestGame();
    games.push(g);
    const core = { kind: 'core', eid: g.coreEid } as const;
    expect(pickDetails(g, core).some((s) => s.title === 'Research')).toBe(false);
    giveCore(g, 'data_core', 1);
    g.sim.enqueue(makeCommand('research.start', { node: 'core_uplink' }, 'p1', g.sim.tick));
    for (let i = 0; i < 3; i++) g.sim.step();
    const secs = pickDetails(g, core);
    expect(secs.some((s) => s.title === 'Research')).toBe(false);
    // Research deliveries don't show up as a raw Core input either.
    expect(secs.some((s) => s.title === 'Input')).toBe(false);
  });

  it('crate shows what it holds, not its filter (scrap crate filtered to circuits)', () => {
    const g = makeTestGame();
    games.push(g);
    const eid = placeBuilt(g, 'storage_crate', 22, 22);
    const box = getBox(g.sim.world, eid, 'storage')!;
    const cap = box.capacity!;
    bump(box.items, 'scrap_plate', cap);
    send(g, 'storage.configure', { entity: eid, filter: 'circuit' });
    steps(g, 1);
    expect(box.filter).toBe('circuit');
    const crate = { kind: 'building', eid } as const;
    const sec = pickDetails(g, crate).find((s) => s.title === 'Storage')!;
    expect(sec.rows.filter((r) => r.kind === 'item')).toEqual([{ kind: 'item', item: 'scrap_plate', count: cap, cap, box: 'storage' }]);
    // The filter shows on the filter buttons, not as a row (T88).
    expect(sec.rows.some((r) => r.kind === 'text' && r.label === 'filter')).toBe(false);
    const st = pickStatus(g, crate);
    expect(st.icon).toEqual({ item: 'scrap_plate' });
    expect(st.label).toBe(`${cap}/${cap}`);

    // A new crate: nothing held, filter "none" (accepts nothing until the player picks).
    const empty = placeBuilt(g, 'storage_crate', 25, 22);
    const esec = pickDetails(g, { kind: 'building', eid: empty }).find((s) => s.title === 'Storage')!;
    expect(esec.rows.some((r) => r.kind === 'item')).toBe(false);
    expect(esec.rows.some((r) => r.kind === 'text' && r.label === 'filter')).toBe(false);
    expect(pickStatus(g, { kind: 'building', eid: empty }).label).toBe('empty');
  });
});

describe('platform picks (T111)', () => {
  it('a bare platform is selectable; the starting station says it is permanent', () => {
    const g = makeTestGame();
    games.push(g);
    const st = g.station;
    const p = pickAt(g, st.tileCenterX(22), st.tileCenterZ(22), new Map());
    expect(p).toEqual({ kind: 'platform', eid: st.grid.index(22, 22) });
    expect(pickValid(g, p)).toBe(true);
    const rows = pickDetails(g, p!).flatMap((s) => s.rows);
    expect(rows.some((r) => r.kind === 'text' && r.value === 'part of the starting station')).toBe(true);
    expect(pickAt(g, st.tileCenterX(2), st.tileCenterZ(2), new Map())).toBeNull(); // space
  });
});
