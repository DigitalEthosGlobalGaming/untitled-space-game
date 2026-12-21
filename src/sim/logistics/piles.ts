/**
 * Piles: loose items lying on a floor tile (deconstruction refunds, cancelled blueprints,
 * cargo of a lost drone). A pile is an entity with Position + Pile + an output box at the
 * minimum priority, so logistics hauls it away like any other output. Non-blocking: it is not
 * on the tile grid. Dropping items on a tile that already has a pile merges into it.
 */
import type { ItemQty } from '../../content/types';
import { defineComponent } from '../ecs/component';
import { Position } from '../ecs/components';
import { addComponent, exists, hasComponent, queryEntities, spawn, store } from '../ecs/world';
import { bump, getBox, isEmpty, makeBox, OUTPUT_PRIORITY, setBox } from '../inventory/inventory';
import type { Sim } from '../world';

export const Pile = defineComponent('Pile', { tile: 'i32' });

declare module '../../core/events' {
  interface SimEventMap {
    'pile.dropped': { eid: number; tile: number; x: number; z: number; items: ItemQty[] };
  }
}

/** Pile entity on a tile, or -1. */
export function pileAt(sim: Sim, tile: number): number {
  const w = sim.world;
  const p = store(w, Pile);
  for (const eid of queryEntities(w, [Pile])) if (p.tile[eid] === tile) return eid;
  return -1;
}

/**
 * Drop items as a pile on `tile` (world centre `x`, `z`), merging into an existing pile there.
 * Returns the pile entity, or -1 if there was nothing to drop.
 */
export function dropPile(sim: Sim, tile: number, x: number, z: number, items: readonly ItemQty[]): number {
  const drop = items.filter((i) => i.item && i.qty > 0);
  if (drop.length === 0) return -1;
  const w = sim.world;
  let eid = pileAt(sim, tile);
  if (eid < 0) {
    eid = spawn(w);
    addComponent(w, eid, Position, { x, y: z });
    addComponent(w, eid, Pile, { tile });
    setBox(w, eid, 'output', makeBox({ priority: OUTPUT_PRIORITY }));
  }
  const box = getBox(w, eid, 'output')!;
  for (const i of drop) bump(box.items, i.item, i.qty);
  sim.events.emit('pile.dropped', { eid, tile, x, z, items: drop.map((i) => ({ ...i })) });
  return eid;
}

/** Despawn a pile once nothing is left in it or promised from it. */
export function cleanupPile(sim: Sim, eid: number): void {
  const w = sim.world;
  if (!exists(w, eid) || !hasComponent(w, eid, Pile)) return;
  const box = getBox(w, eid, 'output');
  if (!box || isEmpty(box)) sim.despawn(eid);
}

export function isPile(sim: Sim, eid: number): boolean {
  return hasComponent(sim.world, eid, Pile);
}
