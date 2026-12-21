/**
 * Stress station: a large, busy station generated deterministically through the normal sim
 * APIs and commands (no binary save to go stale). Used to profile rendering and the sim:
 * `?stress=1` (or `?stress=<size>`) in the URL, or the debug panel's "Load stress station".
 *
 * Layout (size × size tiles, centred on the Core): a grid of ~10×10 rooms with doors (some
 * open), a few rooms breached to vacuum, crates (mixed fill), chargers, power nodes, solar
 * panels and batteries in every room, collectors along the north hull facing the debris
 * stream, lots of drones, pending blueprints, deconstruction marks and loose piles to haul.
 */
import { Rng } from '../core/rng';
import { makeCommand, type Command, type CommandPayloads, type CommandType } from '../net/commands';
import { NO_BUILDING, TileKind } from '../sim/grid/tileGrid';
import { bump, getBox } from '../sim/inventory/inventory';
import type { GameOptions } from './config';
import type { Game } from './game';

export const STRESS_DEFAULT_SIZE = 64;
export const STRESS_MIN_SIZE = 24;
export const STRESS_MAX_SIZE = 160;
/** Vacuum margin around the station (room for blueprints and collectors). */
const MARGIN = 12;
const ROOM = 10;

export interface StressOptions {
  /** Station edge in tiles (clamped to STRESS_MIN_SIZE..STRESS_MAX_SIZE). */
  size?: number;
  seed?: string;
}

export interface StressReport {
  size: number;
  rooms: number;
  buildings: number;
  drones: number;
  blueprints: number;
  marks: number;
  piles: number;
}

export function clampStressSize(size: number): number {
  if (!Number.isFinite(size)) return STRESS_DEFAULT_SIZE;
  return Math.max(STRESS_MIN_SIZE, Math.min(STRESS_MAX_SIZE, Math.round(size / 2) * 2));
}

/** Game options for a stress station of `size` (grid size, drone cap, a full debris stream to the north). */
export function stressGameOptions(size: number, base: GameOptions): GameOptions {
  size = clampStressSize(size);
  const grid = size + 2 * MARGIN;
  const half = grid / 2;
  return {
    ...base,
    config: { ...base.config, gridSize: grid },
    drones: { ...base.drones, maxDrones: Math.max(64, size) },
    stream: {
      ...base.stream,
      spawnRate: 1.2,
      maxDebris: 120,
      driftX: 2,
      bounds: { minX: -half - 6, maxX: half + 6, minZ: -half - 4, maxZ: half + 4 },
      // A band north of the hull, within collector range.
      spawnLine: { ax: -half - 8, az: -half + 1, bx: -half - 8, bz: -size / 2 - 2 },
    },
  };
}

function send<K extends CommandType>(g: Game, type: K, data: CommandPayloads[K]): void {
  g.sim.enqueue(makeCommand(type, data, 'stress', g.sim.tick) as Command);
}

/**
 * Build the stress layout into a fresh game created with `stressGameOptions` (call after
 * `newGame()`). Enqueues blueprint / deconstruct commands and steps once so they apply.
 */
export function buildStressStation(game: Game, opts: StressOptions = {}): StressReport {
  const size = clampStressSize(opts.size ?? STRESS_DEFAULT_SIZE);
  const rng = new Rng(opts.seed ?? `stress-${size}`);
  const sim = game.sim;
  const st = game.station;
  const grid = st.grid;
  if (grid.width < size + 2) throw new Error(`stress: grid ${grid.width} too small for size ${size}; use stressGameOptions`);
  const s0 = Math.floor((grid.width - size) / 2);
  const s1 = s0 + size - 1;
  const core = grid.getBuilding(game.coreEid)!;
  const nearCore = (x: number, y: number) => x >= core.x - 2 && x <= core.x + core.w + 1 && y >= core.y - 2 && y <= core.y + core.h + 1;

  // Everything is placeable.
  for (const r of sim.registry.research.all()) sim.completeResearch(r.id);

  // ---- structure: floor, outer hull, room walls with doors.
  for (let y = s0; y <= s1; y++)
    for (let x = s0; x <= s1; x++) {
      const i = grid.index(x, y);
      if (grid.buildingAt[i] !== NO_BUILDING) continue;
      const edge = x === s0 || x === s1 || y === s0 || y === s1;
      const line = (x - s0) % ROOM === 0 || (y - s0) % ROOM === 0;
      grid.setKind(i, (edge || line) && !nearCore(x, y) ? TileKind.Wall : TileKind.Floor);
    }
  // Doors: one in the middle of every wall segment between two rooms (and a few airlocks out).
  const doors: number[] = [];
  for (let ly = s0; ly <= s1; ly += ROOM)
    for (let x = s0 + ROOM / 2; x < s1; x += ROOM) if (ly !== s0 && ly !== s1) doors.push(grid.index(x, ly));
  for (let lx = s0; lx <= s1; lx += ROOM)
    for (let y = s0 + ROOM / 2; y < s1; y += ROOM) if (lx !== s0 && lx !== s1) doors.push(grid.index(lx, y));
  for (const i of doors) {
    if (grid.kinds[i] !== TileKind.Wall) continue;
    grid.setKind(i, TileKind.Door);
    if (rng.chance(0.4)) grid.setDoorOpen(i, true);
  }
  for (const x of [s0 + ROOM / 2, s1 - ROOM / 2]) grid.setKind(grid.index(x, s1), TileKind.Airlock);

  // Room cells (interiors).
  const cells: { x0: number; y0: number; x1: number; y1: number }[] = [];
  for (let cy = s0; cy < s1; cy += ROOM)
    for (let cx = s0; cx < s1; cx += ROOM) cells.push({ x0: cx + 1, y0: cy + 1, x1: Math.min(s1 - 1, cx + ROOM - 1), y1: Math.min(s1 - 1, cy + ROOM - 1) });

  // ---- buildings.
  let buildings = 0;
  const spawnAt = (defId: string, tx: number, ty: number): number => {
    const def = game.buildingDef(defId);
    const { w, h } = def.footprint;
    if (!grid.canPlaceBuilding(tx, ty, w, h)) return -1;
    const eid = sim.spawn('building', defId, st.originX + tx + w / 2, st.originZ + ty + h / 2);
    grid.placeBuilding(eid, tx, ty, w, h, def.solid ?? true);
    buildings++;
    return eid;
  };
  const tryPlace = (defId: string, c: (typeof cells)[number], tries = 12): number => {
    const { w, h } = game.buildingDef(defId).footprint;
    for (let k = 0; k < tries; k++) {
      const x = rng.int(c.x0, c.x1 - w + 1);
      const y = rng.int(c.y0, c.y1 - h + 1);
      if (nearCore(x, y)) continue;
      const eid = spawnAt(defId, x, y);
      if (eid >= 0) return eid;
    }
    return -1;
  };
  const items = ['scrap_plate', 'gear', 'wire', 'circuit', 'data_core'];
  const fillCrate = (eid: number) => {
    const box = getBox(sim.world, eid, 'storage');
    if (!box) return;
    box.filter = null; // new crates accept nothing; a played station has its crates configured
    if (rng.chance(0.25)) return; // some stay empty
    const item = rng.pick(items);
    box.filter = item;
    bump(box.items, item, rng.int(1, box.capacity ?? 10));
    sim.discoverItem(item);
  };
  for (const c of cells) {
    // Node at the centre (rooms 10 apart, radius 6: one connected network).
    spawnAt('power_node', Math.floor((c.x0 + c.x1) / 2), Math.floor((c.y0 + c.y1) / 2));
    const crates = rng.int(2, 5);
    for (let k = 0; k < crates; k++) {
      const eid = tryPlace(rng.chance(0.3) ? 'storage_crate_large' : 'storage_crate', c);
      if (eid >= 0) fillCrate(eid);
    }
    if (rng.chance(0.6)) tryPlace('charger', c);
    if (rng.chance(0.4)) tryPlace('solar_panel', c);
    if (rng.chance(0.4)) tryPlace('battery', c);
  }
  // Collectors along the inside of the north hull (the stream passes north).
  for (let x = s0 + 3; x < s1 - 2; x += 6) spawnAt('collector', x, s0 + 1);

  // ---- breaches: a few rooms get a hole in the floor (exposed -> vacuum).
  const rooms = st.rooms;
  rooms.update();
  for (const c of cells) {
    if (!rng.chance(0.15)) continue;
    const x = rng.int(c.x0, c.x1);
    const y = rng.int(c.y0, c.y1);
    const i = grid.index(x, y);
    if (grid.buildingAt[i] === NO_BUILDING && !nearCore(x, y)) grid.setKind(i, TileKind.Vacuum);
  }
  rooms.update();
  for (const r of rooms.allRooms()) st.atmosphere.fillRoom(r.id, rng.range(0.6, 1.1));

  // ---- drones and stock.
  const nDrones = Math.max(30, Math.round(size * 0.6));
  let drones = 0;
  for (let k = 0; k < nDrones; k++) if (game.drones.spawnDrone() >= 0) drones++;
  const out = getBox(sim.world, game.coreEid, 'output')!;
  for (const item of items) {
    bump(out.items, item, item === 'scrap_plate' ? 6 * size : 2 * size);
    sim.discoverItem(item);
  }

  // ---- work: blueprints (platform apron south, walls, crates), deconstruct marks, piles.
  const apron: [number, number][] = [];
  for (let y = s1 + 1; y <= s1 + 3; y++) for (let x = s0; x <= s1; x++) apron.push([x, y]);
  send(game, 'build.placeMany', { building: 'platform', tiles: apron });
  const wallRow: [number, number][] = [];
  for (let x = s0; x <= s1; x++) wallRow.push([x, s1 + 4]);
  send(game, 'build.placeMany', { building: 'platform', tiles: wallRow });
  const crateTiles: [number, number][] = [];
  for (const c of cells) if (rng.chance(0.5)) crateTiles.push([rng.int(c.x0, c.x1), rng.int(c.y0, c.y1)]);
  send(game, 'build.placeMany', { building: 'storage_crate', tiles: crateTiles });
  let marks = 0;
  for (const c of cells) {
    if (!rng.chance(0.2)) continue;
    const x = rng.int(c.x0, c.x1 - 2);
    const y = rng.int(c.y0, c.y1 - 2);
    send(game, 'build.deconstruct', { x0: x, y0: y, x1: x + 2, y1: y + 2 });
    marks++;
  }
  let piles = 0;
  for (let k = 0; k < Math.round(size / 2); k++) {
    const c = rng.pick(cells);
    const i = grid.index(rng.int(c.x0, c.x1), rng.int(c.y0, c.y1));
    if (grid.kinds[i] !== TileKind.Floor || grid.buildingAt[i] !== NO_BUILDING) continue;
    game.construction.dropNear(i, [{ item: rng.pick(items), qty: rng.int(1, 6) }]);
    piles++;
  }

  game.power.sync();
  sim.step(); // apply the queued commands
  return { size, rooms: rooms.roomCount, buildings, drones, blueprints: game.construction.sites().length, marks, piles };
}
