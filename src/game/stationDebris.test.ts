import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { makeCommand } from '../net/commands';
import { loadSnapshot, parseSnapshot, serializeSnapshot, snapshotSim } from '../save/serializer';
import { TileKind } from '../sim/grid/tileGrid';
import { initRapier } from '../sim/physics/rapier';
import type { Game } from './game';
import { floorRect, makeTestGame, steps } from './testing';

beforeAll(async () => {
  await initRapier();
});

const games: Game[] = [];
afterEach(() => {
  for (const g of games) g.dispose();
  games.length = 0;
});

function game(seed = 'station-debris'): Game {
  const g = makeTestGame({ seed });
  games.push(g);
  return g;
}

/** Is a world point on a platform tile? */
function onFloor(g: Game, x: number, z: number): boolean {
  const st = g.station;
  const tx = st.worldToTileX(x);
  const ty = st.worldToTileY(z);
  return st.grid.inBounds(tx, ty) && st.grid.kinds[st.grid.index(tx, ty)] === TileKind.Floor;
}

describe('debris vs station platforms', () => {
  it('a drifting piece slides around a platform instead of crossing it', () => {
    const g = game();
    // A platform block upstream (west) of the station: tiles x 8..12, y 18..29 (world x -16..-11).
    floorRect(g, 8, 18, 12, 29);
    g.sim.step();
    expect(g.physics.floorChunkRects().length).toBeGreaterThan(0);
    const id = g.salvage.field.spawn('hull_chunk', -24, 0.5, 1.3, 0, 0.3, g.sim.tick);
    let passed = false;
    for (let i = 0; i < 900 && !passed; i++) {
      g.sim.step();
      const x = g.physics.x(id);
      const z = g.physics.z(id);
      expect(onFloor(g, x, z), `debris on a platform at ${x.toFixed(2)},${z.toFixed(2)} (tick ${g.sim.tick})`).toBe(false);
      passed = x > -10;
    }
    expect(passed).toBe(true);
  });

  it('beam-held debris passes over platforms and is still captured at the Core', () => {
    const g = game();
    // Platform apron west of the station's west wall (tiles x 14..20 -> world x -10..-3).
    floorRect(g, 14, 20, 20, 27);
    g.sim.step();
    const id = g.salvage.field.spawn('hull_chunk', -12, 0.5, 0, 0, 0, g.sim.tick);
    g.sim.enqueue(makeCommand('beam.aim', { target: { x: 0, y: 0 }, entity: id }, 'p1', g.sim.tick));
    let captured = false;
    g.sim.events.on('salvage.captured', (e) => e.eid === id && (captured = true));
    steps(g, 600, () => captured);
    expect(captured).toBe(true);
  });

  it('a tile built under a piece lets it pass until clear, then it collides again; survives save/load', () => {
    const g = game();
    const id = g.salvage.field.spawn('rubble', -16.5, 0.5, 1.3, 0, 0, g.sim.tick);
    floorRect(g, 7, 24, 7, 24); // the tile under the piece (world x -17..-16)
    g.sim.step();
    const d = g.salvage.field.get(id)!;
    expect(d.ghost).toBe(true);
    expect(g.physics.collidesWithFloor(id)).toBe(false);

    const json = serializeSnapshot(snapshotSim(g.sim));
    const b = game('other');
    expect(loadSnapshot(b.sim, parseSnapshot(json))).toEqual([]);
    expect(snapshotSim(b.sim)).toEqual(snapshotSim(g.sim));

    for (let i = 0; i < 80; i++) {
      g.sim.step();
      b.sim.step();
    }
    expect(d.ghost).toBe(false);
    expect(g.physics.collidesWithFloor(id)).toBe(true);
    expect(snapshotSim(b.sim)).toEqual(snapshotSim(g.sim));
  });
});
