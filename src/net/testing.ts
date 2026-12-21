/**
 * Test helpers for co-op tests (not used by the app): a seeded bot that issues plausible player
 * commands from what it sees in a game, and a snapshot differ that names the first differences.
 */
import { Rng } from '../core/rng';
import type { Game } from '../game/game';
import { Building } from '../sim/ecs/components';
import { queryEntities, store } from '../sim/ecs/world';
import type { CommandPayloads, CommandType } from './commands';

export interface BotAction {
  type: CommandType;
  data: CommandPayloads[CommandType];
}

const act = <K extends CommandType>(type: K, data: CommandPayloads[K]): BotAction => ({ type, data });

/** Plays the game badly but broadly: beams, building, deconstruction, crates, machines, research, pause. */
export class CommandBot {
  private readonly rng: Rng;
  constructor(seed: string) {
    this.rng = new Rng(seed);
  }

  next(g: Game): BotAction | null {
    const r = this.rng;
    if (g.sim.paused) return act('game.resume', {});
    const area = () => {
      const x = Math.round(g.station.grid.width / 2) + r.int(-8, 8);
      const y = Math.round(g.station.grid.height / 2) + r.int(-8, 8);
      return { x, y };
    };
    const buildings = () => [...queryEntities(g.sim.world, [Building])];
    const ofKind = (id: string) => buildings().filter((e) => g.sim.registry.buildings.at(store(g.sim.world, Building).def[e]!).id === id);
    switch (r.int(0, 15)) {
      case 0:
      case 1:
      case 2: {
        const list = g.salvage.field.list;
        if (list.length === 0) return null;
        const d = r.pick(list);
        if (r.chance(0.4)) return act('beam.tug', { entity: d.id });
        return act('beam.aim', { target: { x: g.physics.x(d.id), y: g.physics.z(d.id) }, entity: d.id });
      }
      case 3:
        return act('beam.release', {});
      case 4:
      case 5: {
        const { x, y } = area();
        const tiles: [number, number][] = [];
        for (let i = 0; i < r.int(2, 8); i++) tiles.push([x + i, y]);
        return act('build.placeMany', { building: r.pick(['platform', 'wall', 'door']), tiles });
      }
      case 6:
      case 7: {
        const open = g.sim.registry.buildings.ids().filter((id) => g.sim.isBuildingUnlocked(id));
        if (open.length === 0) return null;
        return act('build.place', { building: r.pick(open), ...area(), rotation: 0 });
      }
      case 8: {
        const { x, y } = area();
        return act(r.chance(0.5) ? 'build.deconstruct' : 'build.cancelArea', { x0: x, y0: y, x1: x + 1, y1: y + 1 });
      }
      case 9: {
        const nodes = g.sim.registry.research.ids();
        return act(r.chance(0.5) ? 'research.start' : 'research.queue', { node: r.pick(nodes) });
      }
      case 10: {
        const crates = ofKind('storage_crate');
        if (crates.length === 0) return null;
        return act('storage.configure', { entity: r.pick(crates), priority: r.int(0, 10), filter: r.pick([null, 'scrap_plate', 'gear', 'wire']) });
      }
      case 11:
        return act('beam.pull', { gentle: r.chance(0.5) });
      case 12:
        return r.chance(0.3) ? act('core.buildDrone', {}) : null;
      case 13:
        return r.chance(0.2) ? act('game.pause', {}) : null;
      case 14: {
        const b = buildings();
        return b.length ? act('power.setPriority', { building: r.pick(b), priority: r.int(0, 10) }) : null;
      }
      default: {
        const s = ofKind('smelter');
        return s.length ? act('smelter.setInput', { building: r.pick(s), item: null }) : null;
      }
    }
  }
}

/** Paths at which two JSON values differ (first `max`), for readable determinism failures. */
export function diffJson(a: unknown, b: unknown, max = 10, path = '', out: string[] = []): string[] {
  if (out.length >= max || Object.is(a, b)) return out;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
    out.push(`${path}: ${String(a).slice(0, 60)} != ${String(b).slice(0, 60)}`);
    return out;
  }
  const oa = a as Record<string, unknown>;
  const ob = b as Record<string, unknown>;
  const ka = Object.keys(oa);
  const kb = Object.keys(ob);
  if (ka.join() !== kb.join() && ka.length === kb.length && [...ka].sort().join() === [...kb].sort().join()) out.push(`${path}: key order`);
  for (const k of new Set([...ka, ...kb])) diffJson(oa[k], ob[k], max, `${path}.${k}`, out);
  return out;
}
