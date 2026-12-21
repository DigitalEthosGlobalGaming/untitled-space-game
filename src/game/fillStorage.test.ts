import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { getBox, total } from '../sim/inventory/inventory';
import { initRapier } from '../sim/physics/rapier';
import type { Game } from './game';
import { makeTestGame, placeBuilt, send, steps } from './testing';

beforeAll(async () => {
  await initRapier();
});

const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

describe('debug.fillStorage', () => {
  it('fills a crate with its filter item (or the default) to capacity', () => {
    const g = makeTestGame();
    games.push(g);
    const a = placeBuilt(g, 'storage_crate', 22, 22);
    const b = placeBuilt(g, 'storage_crate', 25, 22);
    send(g, 'storage.configure', { entity: b, filter: 'wire' });
    send(g, 'debug.fillStorage', { entity: a });
    send(g, 'debug.fillStorage', { entity: b });
    steps(g, 1);
    const sa = getBox(g.sim.world, a, 'storage')!;
    const sb = getBox(g.sim.world, b, 'storage')!;
    expect(sa.items[g.config.debugFillItem]).toBe(sa.capacity);
    expect(sb.items.wire).toBe(sb.capacity);
  });

  it('fills the Core output to its caps', () => {
    const g = makeTestGame();
    games.push(g);
    send(g, 'debug.fillStorage', { entity: g.coreEid });
    steps(g, 1);
    const out = getBox(g.sim.world, g.coreEid, 'output')!;
    const capped = Object.entries(out.caps ?? {}).filter(([item, cap]) => item !== '*' && Number.isFinite(cap));
    expect(capped.length).toBeGreaterThan(0);
    for (const [item, cap] of capped) expect(out.items[item]).toBe(cap);
    expect(total(out.items)).toBeGreaterThan(0);
  });

  it('rejects non-buildings', () => {
    const g = makeTestGame();
    games.push(g);
    expect(g.fillStorage(99999)).toBe(0);
  });
});
