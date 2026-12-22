/**
 * Test scenes (T133): small ready-built stations, each set up to try one thing, picked from the
 * debug panel's Scenes folder. Built through the normal sim APIs, so they can't go stale the way a
 * saved file does. Nothing random happens in them (no stream, story events or parent) unless a
 * scene asks for it; events can still be triggered from the debug panel. They are never saved.
 */
import { TileKind } from '../sim/grid/tileGrid';
import { bump, getBox, STORAGE_FILTER_NONE } from '../sim/inventory/inventory';
import { Machine } from '../sim/production/production';
import { store } from '../sim/ecs/world';
import type { GameOptions } from './config';
import type { Game } from './game';

export interface SceneDef {
  id: string;
  name: string;
  /** Debris drifts past as in a normal game (default: none). */
  stream?: boolean;
  /** Research left for the player to do; everything else is unlocked. */
  locked?: readonly string[];
  build(s: SceneBuilder): void;
}

/** Tile coordinates are those of the 48×48 grid: the starter room is 21..26, its airlock at (23, 26). */
class SceneBuilder {
  readonly game: Game;

  constructor(game: Game) {
    this.game = game;
  }

  /** Platforms on every empty tile of a rect. */
  deck(x0: number, y0: number, x1: number, y1: number): void {
    const g = this.game.station.grid;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const i = g.index(x, y);
      if (g.kinds[i] === TileKind.Vacuum) g.setKind(i, TileKind.Floor);
    }
  }

  /** A walled room (walls on the rect's edge). */
  room(x0: number, y0: number, x1: number, y1: number): void {
    this.game.station.grid.buildRoom(x0, y0, x1, y1);
  }

  tile(kind: TileKind, x: number, y: number): void {
    const g = this.game.station.grid;
    g.setKind(g.index(x, y), kind);
  }

  /** Fill the room around a tile with air. */
  air(x: number, y: number): void {
    const { grid, rooms, atmosphere } = this.game.station;
    rooms.update();
    const room = rooms.roomId[grid.index(x, y)]!;
    if (room >= 0) atmosphere.fillRoom(room, 1);
  }

  put(def: string, x: number, y: number): number {
    const st = this.game.station;
    const { w, h } = this.game.buildingDef(def).footprint;
    const eid = this.game.sim.spawn('building', def, st.originX + x + w / 2, st.originZ + y + h / 2);
    if (!st.grid.placeBuilding(eid, x, y, w, h, this.game.buildingDef(def).solid ?? true)) throw new Error(`scene: no room for ${def} at ${x},${y}`);
    return eid;
  }

  /** A crate that takes `item` (null: anything), holding `qty` of it (default: full). */
  crate(x: number, y: number, item: string | null, qty = Infinity, def = 'storage_crate'): number {
    const eid = this.put(def, x, y);
    const box = getBox(this.game.sim.world, eid, 'storage')!;
    box.filter = item;
    if (item !== null && qty > 0) {
      bump(box.items, item, Math.min(qty, box.capacity ?? qty));
      this.game.sim.discoverItem(item);
    }
    return eid;
  }

  bigCrate(x: number, y: number, item: string | null, qty = Infinity): number {
    return this.crate(x, y, item, qty, 'storage_crate_large');
  }

  /** Put items in a building's input or output box. */
  load(eid: number, slot: 'input' | 'output', item: string, qty: number): void {
    bump(getBox(this.game.sim.world, eid, slot)!.items, item, qty);
    this.game.sim.discoverItem(item);
  }

  /** What a machine takes (smelter, generator, recycler), or a fabricator's recipe. */
  machine(def: string, x: number, y: number, set: { accept?: string | null; recipe?: string } = {}): number {
    const eid = this.put(def, x, y);
    Object.assign(store(this.game.sim.world, Machine).state[eid]!, set);
    return eid;
  }

  /** A blueprint with all its materials already in it. */
  filledBlueprint(def: string, x: number, y: number): void {
    const { construction, station, sim } = this.game;
    const err = construction.place(def, x, y);
    if (err) throw new Error(`scene: blueprint ${def} at ${x},${y}: ${err}`);
    const input = getBox(sim.world, construction.siteAt(station.grid.index(x, y)), 'input')!;
    for (const [item, qty] of Object.entries(input.caps ?? {})) input.items[item] = qty;
  }

  drones(n: number): void {
    for (let i = this.game.drones.droneCount; i < n; i++) this.game.drones.spawnDrone();
  }
}

export const SCENES: readonly SceneDef[] = [
  {
    id: 'smelting',
    name: 'Smelting chain',
    build(s) {
      s.deck(14, 27, 33, 34);
      s.machine('smelter', 23, 30, { accept: 'scrap_plate' });
      s.bigCrate(17, 29, 'scrap_plate');
      s.bigCrate(20, 29, 'gear');
      s.bigCrate(17, 32, 'wire');
      s.bigCrate(20, 32, 'circuit');
      s.crate(27, 29, 'iron', 0);
      s.crate(27, 31, 'copper', 0);
      s.crate(29, 29, 'silicon', 0);
      s.crate(29, 31, 'gold', 0);
      s.put('power_node', 19, 31);
      s.put('power_node', 25, 32);
      s.put('solar_panel_mk2', 31, 32);
      s.drones(3);
    },
  },
  {
    id: 'fabrication',
    name: 'Fabrication',
    build(s) {
      s.deck(14, 27, 33, 34);
      s.machine('fabricator', 23, 30, { recipe: 'press_gear' });
      s.bigCrate(15, 29, 'scrap_plate');
      s.bigCrate(18, 29, 'iron');
      s.bigCrate(15, 32, 'copper');
      s.bigCrate(18, 32, 'silicon');
      s.crate(20, 29, 'gold');
      s.crate(20, 31, 'wire');
      s.crate(20, 33, 'steel_plate');
      s.crate(22, 33, 'copper_coil');
      // For what it makes: each takes one kind of item, whichever comes first.
      for (const y of [28, 30, 32]) for (const x of [27, 29]) s.crate(x, y, null, 0);
      s.put('power_node', 17, 31);
      s.put('power_node', 25, 32);
      s.put('solar_panel_mk2', 31, 32);
      s.drones(3);
    },
  },
  {
    id: 'combustion',
    name: 'Combustion generator',
    build(s) {
      s.deck(14, 27, 33, 35);
      // West room: air and fuel. East room: fuel, but never any air.
      s.room(16, 28, 21, 33);
      s.tile(TileKind.Airlock, 19, 28);
      s.room(25, 28, 30, 33);
      s.tile(TileKind.Airlock, 27, 28);
      s.air(18, 30);
      for (const [x, fuel] of [
        [18, 19],
        [27, 28],
      ] as const) {
        const gen = s.machine('combustion_generator', x, 30, { accept: 'fuel_cell' });
        s.load(gen, 'input', 'fuel_cell', 4);
        s.crate(fuel, 32, 'fuel_cell');
      }
      s.put('power_node', 23, 30);
      // Something to power: the batteries take all they can get.
      for (const x of [22, 23, 24]) s.put('battery', x, 34);
      s.drones(1);
    },
  },
  {
    id: 'recycler',
    name: 'Recycler',
    build(s) {
      s.deck(16, 27, 32, 32);
      s.bigCrate(18, 29, 'gear');
      // Eight clear tiles from the crate. Its panel says what it takes: nothing yet.
      s.put('recycler', 28, 29);
      s.crate(28, 31, 'scrap_plate', 0);
      s.put('power_node', 25, 31);
      s.drones(1);
    },
  },
  {
    id: 'nearest_source',
    name: 'Nearest source',
    build(s) {
      s.deck(12, 27, 34, 33);
      s.machine('fabricator', 17, 29, { recipe: 'steel_plate' });
      const near = s.bigCrate(14, 29, 'iron');
      // It takes nothing new, so the far iron has no reason to move here.
      getBox(s.game.sim.world, near, 'storage')!.filter = STORAGE_FILTER_NONE;
      s.crate(17, 32, 'steel_plate', 0);
      const far = s.machine('smelter', 32, 29, { accept: STORAGE_FILTER_NONE });
      s.load(far, 'output', 'iron', 12);
      s.put('power_node', 29, 31);
      s.put('power_node', 20, 31);
      s.put('solar_panel_mk2', 23, 31);
      s.drones(1);
    },
  },
  {
    id: 'power_surge',
    name: 'Power surge',
    build(s) {
      s.deck(12, 27, 35, 38);
      s.room(14, 28, 23, 36);
      s.tile(TileKind.Airlock, 19, 28);
      s.room(23, 28, 33, 36);
      s.tile(TileKind.Airlock, 28, 28);
      s.tile(TileKind.Door, 23, 32);
      s.air(16, 30);
      s.air(26, 30);
      s.put('power_node', 19, 31);
      s.put('power_node', 27, 31);
      s.machine('smelter', 15, 30, { accept: 'scrap_plate' });
      s.bigCrate(15, 33, 'scrap_plate');
      s.crate(18, 34, 'iron', 0);
      s.crate(19, 34, 'copper', 0);
      s.put('drone_hub', 20, 33);
      s.machine('fabricator', 29, 30, { recipe: 'press_gear' });
      s.bigCrate(29, 33, 'scrap_plate');
      s.crate(27, 34, 'gear', 0);
      s.put('charger', 25, 30);
      s.put('charger', 25, 34);
      s.put('power_node', 23, 37);
      for (const x of [13, 16, 26, 29]) s.put('solar_panel_mk2', x, 37);
      s.drones(3);
    },
  },
  {
    id: 'doors',
    name: 'Doors',
    build(s) {
      s.deck(12, 27, 34, 27);
      s.room(14, 28, 20, 33);
      s.room(20, 28, 26, 33);
      s.room(26, 28, 32, 33);
      s.room(20, 33, 26, 38);
      // One door to space, one to the next room.
      s.tile(TileKind.Door, 17, 28);
      s.tile(TileKind.Door, 20, 30);
      // A pair in a wall running each way.
      for (const y of [30, 31]) s.tile(TileKind.Door, 26, y);
      for (const x of [22, 23]) s.tile(TileKind.Door, x, 33);
      for (const [x, y] of [
        [16, 30],
        [22, 30],
        [28, 30],
        [22, 36],
      ] as const)
        s.air(x, y);
      // Work that takes the drones through all of them.
      s.machine('fabricator', 15, 30, { recipe: 'press_gear' });
      s.bigCrate(29, 30, 'scrap_plate');
      s.bigCrate(23, 35, 'gear', 0);
      s.put('power_node', 19, 32);
      s.put('power_node', 22, 29);
      s.drones(3);
    },
  },
  {
    id: 'core_reach',
    name: 'Core reach',
    stream: true,
    locked: ['core_reach_1', 'core_reach_2', 'core_reach_3'],
    build(s) {
      s.game.research.free = true;
      s.drones(1);
    },
  },
  {
    id: 'drone_contact',
    name: 'Drone contact',
    build(s) {
      s.deck(14, 27, 33, 34);
      s.machine('fabricator', 28, 29, { recipe: 'press_gear' });
      s.bigCrate(16, 29, 'scrap_plate');
      s.crate(24, 32, 'gear', 0);
      s.put('power_node', 26, 31);
      // Nothing left to carry to these: drones only have to come within reach.
      for (const x of [17, 21]) s.filledBlueprint('drone_hub', x, 33);
      s.drones(2);
    },
  },
  {
    id: 'audio',
    name: 'Audio',
    stream: true,
    build(s) {
      s.deck(14, 27, 33, 34);
      s.machine('smelter', 22, 30, { accept: null });
      s.bigCrate(17, 29, 'scrap_plate');
      s.bigCrate(17, 32, 'wire');
      s.crate(20, 32, 'iron', 0);
      s.crate(20, 33, 'copper', 0);
      s.machine('fabricator', 26, 30, { recipe: 'press_gear' });
      s.crate(29, 32, 'gear', 0);
      s.put('power_node', 17, 31);
      s.put('power_node', 24, 32);
      s.put('solar_panel_mk2', 31, 29);
      s.put('solar_panel_mk2', 31, 32);
      s.put('collector', 14, 28);
      s.drones(3);
    },
  },
];

export function sceneDef(id: string): SceneDef | undefined {
  return SCENES.find((d) => d.id === id);
}

export function sceneGameOptions(def: SceneDef, base: GameOptions): GameOptions {
  const never: [number, number] = [1e9, 1e9];
  return {
    ...base,
    parent: { ...base.parent, enabled: false },
    storyteller: { ...base.storyteller, firstWreck: never, firstEventTick: 1e9 },
    ...(def.stream ? {} : { stream: { ...base.stream, spawnRate: 0 } }),
    drones: { ...base.drones, startingDrones: 0 },
  };
}

/** Build a scene into a fresh game made with `sceneGameOptions` (call after `newGame()`). */
export function buildScene(game: Game, def: SceneDef): void {
  for (const r of game.sim.registry.research.all()) if (!def.locked?.includes(r.id)) game.sim.completeResearch(r.id);
  def.build(new SceneBuilder(game));
  game.station.rooms.update();
  game.power.sync();
}
