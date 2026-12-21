import { beforeAll, describe, expect, it } from 'vitest';
import { makeTestGame } from '../game/testing';
import { initRapier } from '../sim/physics/rapier';
import { checkClientCommand, hasShape, isHostOnly } from './commandShapes';

beforeAll(() => initRapier());

describe('command shapes', () => {
  it('cover every command the game handles (add yours to commandShapes.ts)', () => {
    const g = makeTestGame();
    const missing = g.sim.commands.types().filter((t) => !isHostOnly(t) && !hasShape(t));
    g.dispose();
    expect(missing).toEqual([]);
  });

  it('accept good payloads and refuse bad ones', () => {
    const ok = (type: string, data: unknown) => checkClientCommand(type, data) !== null;
    expect(ok('beam.aim', { target: { x: 1.5, y: -2 }, entity: 7 })).toBe(true);
    expect(ok('beam.aim', { target: { x: NaN, y: 0 } })).toBe(false);
    expect(ok('beam.aim', { target: { x: 0, y: 0 }, extra: 1 })).toBe(false);
    expect(ok('build.placeMany', { building: 'wall', tiles: [[1, 2]] })).toBe(true);
    expect(ok('build.placeMany', { building: 'wall', tiles: [[1, 2.5]] })).toBe(false);
    expect(ok('build.placeMany', { building: 'wall', tiles: Array.from({ length: 5000 }, () => [1, 1]) })).toBe(false);
    expect(ok('storage.configure', { entity: 3, filter: null })).toBe(true);
    expect(ok('storage.configure', { entity: 3, filter: 'constructor' })).toBe(false);
    expect(ok('storage.configure', { entity: '3' })).toBe(false);
    expect(ok('game.pause', [])).toBe(false);
    expect(ok('game.pause', {})).toBe(true);
    expect(ok('debug.freeResearch', { on: true })).toBe(false);
    expect(ok('player.left', { name: 'x' })).toBe(false);
    expect(ok('nope', {})).toBe(false);
    expect(ok('toString', {})).toBe(false);
  });
});
