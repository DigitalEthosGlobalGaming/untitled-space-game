import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { COLLECTOR, type Game } from '../../game/game';
import { makeTestGame, placeBuilt, send } from '../../game/testing';
import { initRapier } from '../../sim/physics/rapier';
import { isPowerConsumer, pickDetails, pickStatus, powerText } from './inspect';

beforeAll(async () => {
  await initRapier();
});

const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

const powerRow = (g: Game, eid: number) =>
  pickDetails(g, { kind: 'building', eid })
    .find((s) => s.title === 'Status')
    ?.rows.find((r) => r.kind === 'text' && r.label === 'power');

describe('power panel (T99)', () => {
  it('consumers get the priority control; generators and batteries do not', () => {
    const g = makeTestGame();
    games.push(g);
    expect(isPowerConsumer(g.buildingDef(COLLECTOR))).toBe(true);
    expect(isPowerConsumer(g.buildingDef('charger'))).toBe(true);
    expect(isPowerConsumer(g.buildingDef('solar_panel'))).toBe(false);
    expect(isPowerConsumer(g.buildingDef('battery'))).toBe(false);
  });

  it('a shed consumer says so, with its priority; a tripped generator says surge', () => {
    const g = makeTestGame();
    games.push(g);
    const col = placeBuilt(g, COLLECTOR, 17, 22);
    send(g, 'power.setPriority', { building: col, priority: 0 });
    g.sim.step();
    expect(g.power.priority(col)).toBe(0);
    // Force a brownout: far more draw than the grid has.
    g.power.addDemand(col, 1e7);
    g.sim.step();
    expect(g.power.status(col)).toBe('unpowered');
    expect(g.power.networkOf(col)?.brownout).toBe(true);
    {
      expect(powerText(g, col, g.buildingDef(COLLECTOR))?.[0]).toBe('shed: brownout (low priority)');
      expect(powerRow(g, col)).toMatchObject({ value: 'shed: brownout (low priority)', tone: 'bad' });
      expect(pickStatus(g, { kind: 'building', eid: col }).label).toBe('shed: brownout');
    }
    g.power.setOutage(col, g.sim.tick + 100);
    expect(powerText(g, col, g.buildingDef(COLLECTOR))).toEqual(['offline: power surge', 'bad']);
  });
});
