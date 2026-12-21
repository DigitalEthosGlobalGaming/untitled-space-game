/**
 * Tile footprints -> world-space highlight boxes sized to what stands there (flat for
 * platforms, tall for walls, model-sized for buildings). Read-only over sim state.
 */
import type * as THREE from 'three';
import type { BuildingDef } from '../content/types';
import type { Game } from '../game/game';
import { Building } from '../sim/ecs/components';
import { exists, hasComponent, store } from '../sim/ecs/world';
import { NO_BUILDING, TileKind } from '../sim/grid/tileGrid';
import type { BoxSpec } from './effects/highlightBoxes';

export interface TileRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const WALL_H = 1.45;
const FLOOR_H = 0.12;

/** Measured model heights per building def (set by the buildings view once models load). */
const modelHeights = new Map<string, number>();

/** Record a def's rendered model height so outlines and pick boxes fit the model. */
export function setModelHeight(defId: string, height: number): void {
  modelHeights.set(defId, height);
}

function defHeight(def: BuildingDef, fp: TileRect): number {
  if (def.tile === 'wall' || def.tile === 'door' || def.tile === 'airlock') return WALL_H;
  if (def.tile) return FLOOR_H;
  return modelHeights.get(def.id) ?? 0.9 * Math.max(fp.w, fp.h) + 0.15;
}

/**
 * Box over a footprint, sized by the building there: pass its entity (or its def, e.g. for a
 * blueprint); otherwise the tile kind decides.
 */
export function footprintBox(game: Game, fp: TileRect, color: THREE.ColorRepresentation, eid: number | BuildingDef = -1, pad = 0.06): BoxSpec {
  const st = game.station;
  const grid = st.grid;
  let height = FLOOR_H;
  if (typeof eid !== 'number') height = defHeight(eid, fp);
  else if (eid >= 0 && exists(game.sim.world, eid) && hasComponent(game.sim.world, eid, Building)) {
    height = defHeight(game.sim.registry.buildings.at(store(game.sim.world, Building).def[eid]!), fp);
  } else if (grid.inBounds(fp.x, fp.y)) {
    const i = grid.index(fp.x, fp.y);
    const k = grid.kinds[i];
    if (grid.buildingAt[i] !== NO_BUILDING) height = 0.9 * Math.max(fp.w, fp.h) + 0.15;
    else if (k === TileKind.Wall || k === TileKind.Door || k === TileKind.Airlock) height = WALL_H;
  }
  return {
    x: st.originX + fp.x + fp.w / 2,
    z: st.originZ + fp.y + fp.h / 2,
    w: fp.w + pad,
    d: fp.h + pad,
    height,
    color,
  };
}
