import { afterEach, describe, expect, it } from 'vitest';
import { initRapier } from '../sim/physics/rapier';
import { makeTestGame, send, steps } from '../game/testing';
import type { Game } from '../game/game';
import { snapshotSim } from '../save/serializer';
import { PauseHold } from './pauseHold';

let g: Game;
afterEach(() => g.dispose());

async function setup() {
  await initRapier();
  g = makeTestGame();
  return new PauseHold(g.sim, (type) => send(g, type, {}));
}

describe('PauseHold', () => {
  it('pauses, saves as running, and resumes', async () => {
    const hold = await setup();
    hold.hold();
    expect((hold.unhold(snapshotSim(g.sim)).sections.commands as { pending: unknown[] }).pending).toEqual([]);
    steps(g, 1);
    expect(g.sim.paused).toBe(true);
    expect((hold.unhold(snapshotSim(g.sim)).sections.core as { paused: boolean }).paused).toBe(false);
    hold.release();
    steps(g, 1);
    expect(g.sim.paused).toBe(false);
  });

  it('leaves a game the player had paused paused', async () => {
    const hold = await setup();
    send(g, 'game.pause', {});
    // Still queued when the menu opens.
    hold.hold();
    steps(g, 2);
    hold.release();
    steps(g, 1);
    expect(g.sim.paused).toBe(true);
    expect((snapshotSim(g.sim).sections.core as { paused: boolean }).paused).toBe(true);
  });
});
