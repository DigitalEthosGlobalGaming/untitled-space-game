/**
 * Item inventory as an ECS component (saved with the ECS snapshot). The Core holds
 * the station's shared stock; any entity can be given one.
 */
import type { ItemQty } from '../../content/types';
import { defineComponent, field } from '../ecs/component';
import { addComponent, hasComponent, store, type EcsWorld } from '../ecs/world';

export type ItemCounts = Record<string, number>;

export const Inventory = defineComponent('Inventory', { items: field.object<ItemCounts>() });

export function giveInventory(world: EcsWorld, eid: number, items: ItemCounts = {}): void {
  if (!hasComponent(world, eid, Inventory)) addComponent(world, eid, Inventory, { items: { ...items } });
}

function itemsOf(world: EcsWorld, eid: number): ItemCounts {
  const s = store(world, Inventory);
  let items = s.items[eid];
  if (!items) {
    items = {};
    s.items[eid] = items;
  }
  return items;
}

export function inventoryCount(world: EcsWorld, eid: number, item: string): number {
  if (!hasComponent(world, eid, Inventory)) return 0;
  return itemsOf(world, eid)[item] ?? 0;
}

/** Read-only view of an entity's items (empty if it has no inventory). */
export function inventoryItems(world: EcsWorld, eid: number): Readonly<ItemCounts> {
  if (!hasComponent(world, eid, Inventory)) return {};
  return itemsOf(world, eid);
}

export function inventoryAdd(world: EcsWorld, eid: number, item: string, qty: number): void {
  if (qty <= 0 || !item) return;
  const items = itemsOf(world, eid);
  items[item] = (items[item] ?? 0) + qty;
}

export function canAfford(world: EcsWorld, eid: number, cost: readonly ItemQty[]): boolean {
  return cost.every((c) => inventoryCount(world, eid, c.item) >= c.qty);
}

/** Remove a cost if affordable; returns false (and changes nothing) otherwise. */
export function inventorySpend(world: EcsWorld, eid: number, cost: readonly ItemQty[]): boolean {
  if (!canAfford(world, eid, cost)) return false;
  const items = itemsOf(world, eid);
  for (const c of cost) {
    const left = (items[c.item] ?? 0) - c.qty;
    if (left > 0) items[c.item] = left;
    else delete items[c.item];
  }
  return true;
}
