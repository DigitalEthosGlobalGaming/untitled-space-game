/**
 * Payload shapes of the commands a co-op client may send. The host checks every incoming command
 * against these, so a broken or hostile client can't put garbage (NaN, wrong types, huge lists)
 * into everyone's game. Handlers still check meaning (does the building exist, is it unlocked).
 *
 * Adding a command? Add its shape here; `commandShapes.test.ts` fails until you do.
 */
import type { Command } from './commands';

type Check = (v: unknown) => boolean;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const LIMIT = 1e6;
/** Names that mean something to JS objects; item and def ids are used as object keys. */
const RESERVED = new Set(['__proto__', 'constructor', 'prototype', 'hasOwnProperty', 'toString', 'valueOf']);

const num: Check = (v) => typeof v === 'number' && Math.abs(v) <= LIMIT;
const int: Check = (v) => num(v) && Number.isInteger(v);
const bool: Check = (v) => typeof v === 'boolean';
const id: Check = (v) => typeof v === 'string' && v.length > 0 && v.length <= 64 && !RESERVED.has(v);
const oneOf = (...values: unknown[]): Check => (v) => values.includes(v);
const nullable = (c: Check): Check => (v) => v === null || c(v);
const list = (c: Check, max: number): Check => (v) => Array.isArray(v) && v.length <= max && v.every(c);
const pair: Check = (v) => Array.isArray(v) && v.length === 2 && int(v[0]) && int(v[1]);

/** An object with these keys and no others; keys ending in '?' may be missing. */
function shape(fields: Record<string, Check>): Check {
  const checks = new Map<string, { check: Check; optional: boolean }>();
  for (const [k, check] of Object.entries(fields)) checks.set(k.replace(/\?$/, ''), { check, optional: k.endsWith('?') });
  return (v) => {
    if (!isObject(v)) return false;
    for (const k of Object.keys(v)) if (!checks.has(k)) return false;
    for (const [k, { check, optional }] of checks) {
      if (!Object.hasOwn(v, k)) {
        if (!optional) return false;
      } else if (!check(v[k])) return false;
    }
    return true;
  };
}

const none = shape({});
const tile = { x: int, y: int };
const rect = shape({ x0: int, y0: int, x1: int, y1: int });

const SHAPES = new Map<string, Check>(
  Object.entries({
    'beam.aim': shape({ target: shape({ x: num, y: num }), 'entity?': int, 'gentle?': bool }),
    'beam.release': none,
    'beam.pull': shape({ gentle: bool }),
    'beam.tug': shape({ entity: int }),
    'build.place': shape({ building: id, ...tile, rotation: oneOf(0, 1, 2, 3) }),
    'build.placeMany': shape({ building: id, tiles: list(pair, 4096) }),
    'build.cancel': shape(tile),
    'build.cancelArea': rect,
    'build.deconstruct': rect,
    'build.undo': shape({
      buildings: list(shape({ eid: int, ...tile }), 4096),
      tiles: list(pair, 4096),
      sites: list(shape({ ...tile, building: id }), 4096),
    }),
    'build.setSitePaused': shape({ site: int, paused: bool }),
    'build.configureSite': shape({ site: int, settings: shape({ 'filter?': nullable(id), 'priority?': num }) }),
    'build.destroyTile': shape(tile),
    'building.setPriority': shape({ entity: int, priority: num }),
    'power.setPriority': shape({ building: int, priority: num }),
    'storage.configure': shape({ entity: int, 'priority?': num, 'filter?': nullable(id) }),
    'inventory.discard': shape({ building: int, box: oneOf('input', 'output', 'storage'), item: id }),
    'smelter.setInput': shape({ building: int, item: nullable(id) }),
    'generator.setFuel': shape({ building: int, item: nullable(id) }),
    'crafter.setRecipe': shape({ building: int, recipe: nullable(id) }),
    'recycler.setItem': shape({ building: int, item: id }),
    'recycler.setPriority': shape({ building: int, priority: num }),
    'core.buildDrone': none,
    'core.cancelDrone': none,
    'drone.destroy': shape({ drone: int }),
    'research.queue': shape({ node: id, 'position?': oneOf('back', 'front') }),
    'research.start': shape({ node: id }),
    'research.dequeue': shape({ node: id }),
    'game.pause': none,
    'game.resume': none,
  }),
);

/** Commands only the host may issue: player bookkeeping and the debug panel's cheats. */
export function isHostOnly(type: string): boolean {
  return type.startsWith('player.') || type.startsWith('debug.');
}

export function hasShape(type: string): boolean {
  return SHAPES.has(type);
}

/** May a client send this? Returns a clean `{ type, data }`, or null. */
export function checkClientCommand(type: unknown, data: unknown): Pick<Command, 'type' | 'data'> | null {
  if (typeof type !== 'string' || isHostOnly(type) || !SHAPES.get(type)?.(data)) return null;
  return { type, data } as Pick<Command, 'type' | 'data'>;
}
