/**
 * Building inventories as an ECS component (saved with the ECS snapshot). An entity can have up
 * to three boxes:
 *
 * - **output**: items it produced (Core catches, piles). Offered to the logistics network.
 *   Optional per-item caps; whatever does not fit is lost.
 * - **input**: a request. `caps` are the wanted totals (e.g. a construction site's build cost);
 *   logistics delivers until `items + in` reaches them.
 * - **storage**: a crate. One item type at a time (`filter`, or locked by its contents /
 *   incoming deliveries while unfiltered), up to `capacity` units.
 *
 * Reservations keep two drones from chasing the same items or the same space: `out` counts units
 * promised to claimed pickups (a subset of `items`), `in` counts space promised to claimed
 * deliveries.
 */
import { defineComponent, field } from '../ecs/component';
import { addComponent, hasComponent, store, type EcsWorld } from '../ecs/world';

export type ItemCounts = Record<string, number>;

export interface ItemBox {
  items: ItemCounts;
  /** Units reserved for claimed pickups (subset of `items`). */
  out: ItemCounts;
  /** Space reserved for claimed deliveries. */
  in: ItemCounts;
  /** Output: per-item caps. Input: wanted totals. `'*'` applies to unlisted items. */
  caps?: ItemCounts;
  /** Storage: total capacity (single item type). Output: optional total across all items (a collector's hold). */
  capacity?: number;
  /**
   * Storage: player-chosen item type. null/undefined = any (locked by contents);
   * `STORAGE_FILTER_NONE` = accepts nothing (the default for new crates). Items that don't match
   * the filter are hauled out to other storage.
   */
  filter?: string | null;
  /** Logistics priority: 0..10 for storage and requests (higher wins); outputs use -1. */
  priority: number;
}

/** Storage filter value meaning "accept nothing". Not an item id (content validation forbids it). */
export const STORAGE_FILTER_NONE = 'none';

export type BoxKind = 'output' | 'input' | 'storage';
export const BOX_KINDS: readonly BoxKind[] = ['output', 'input', 'storage'];

/** Priority of outputs and piles: below every storage priority, so any crate pulls from them. */
export const OUTPUT_PRIORITY = -1;
export const MIN_STORAGE_PRIORITY = 0;
export const MAX_STORAGE_PRIORITY = 10;

export const Inventory = defineComponent('Inventory', {
  output: field.object<ItemBox>(),
  input: field.object<ItemBox>(),
  storage: field.object<ItemBox>(),
});

export function makeBox(opts: Partial<Omit<ItemBox, 'items' | 'out' | 'in'>> & { items?: ItemCounts } = {}): ItemBox {
  const b: ItemBox = { items: { ...opts.items }, out: {}, in: {}, priority: opts.priority ?? OUTPUT_PRIORITY };
  if (opts.caps) b.caps = { ...opts.caps };
  if (opts.capacity !== undefined) b.capacity = opts.capacity;
  if (opts.filter !== undefined) b.filter = opts.filter;
  return b;
}

/** Attach (or replace) a box on an entity. */
export function setBox(world: EcsWorld, eid: number, kind: BoxKind, box: ItemBox): ItemBox {
  if (!hasComponent(world, eid, Inventory)) addComponent(world, eid, Inventory);
  store(world, Inventory)[kind][eid] = box;
  return box;
}

export function getBox(world: EcsWorld, eid: number, kind: BoxKind): ItemBox | undefined {
  if (!hasComponent(world, eid, Inventory)) return undefined;
  return store(world, Inventory)[kind][eid];
}

// ------------------------------------------------------------------ counting helpers

export function bump(rec: ItemCounts, item: string, delta: number): void {
  const v = (rec[item] ?? 0) + delta;
  if (v > 0) rec[item] = v;
  else delete rec[item];
}

export function count(box: ItemBox | undefined, item: string): number {
  return box?.items[item] ?? 0;
}

export function total(rec: ItemCounts): number {
  let n = 0;
  for (const k in rec) n += rec[k]!;
  return n;
}

/** Sorted item ids present in a record (deterministic iteration). */
export function itemIds(rec: ItemCounts): string[] {
  return Object.keys(rec)
    .filter((k) => rec[k]! > 0)
    .sort();
}

/** Units not promised to a pickup. */
export function available(box: ItemBox, item: string): number {
  return Math.max(0, (box.items[item] ?? 0) - (box.out[item] ?? 0));
}

export function capOf(box: ItemBox, item: string): number {
  return box.caps?.[item] ?? box.caps?.['*'] ?? Infinity;
}

/** Output: space left under the cap, minus promised deliveries. */
export function outputSpace(box: ItemBox, item: string): number {
  const perItem = capOf(box, item) - (box.items[item] ?? 0) - (box.in[item] ?? 0);
  const all = box.capacity === undefined ? Infinity : box.capacity - total(box.items) - total(box.in);
  return Math.max(0, Math.min(perItem, all));
}

/** Input: units still wanted and not yet promised. */
export function inputNeed(box: ItemBox, item: string): number {
  return Math.max(0, (box.caps?.[item] ?? 0) - (box.items[item] ?? 0) - (box.in[item] ?? 0));
}

/** Input: all wanted items delivered. */
export function inputSatisfied(box: ItemBox): boolean {
  for (const k in box.caps ?? {}) if ((box.items[k] ?? 0) < box.caps![k]!) return false;
  return true;
}

/** Storage: whether the filter lets `item` in (any / that item; never with filter none). */
export function storageAccepts(box: ItemBox, item: string): boolean {
  const f = box.filter;
  if (!f) return true;
  return f !== STORAGE_FILTER_NONE && f === item;
}

/** Storage: the item type it currently holds or is reserved for (an item filter wins). */
export function storageType(box: ItemBox): string | null {
  if (box.filter && box.filter !== STORAGE_FILTER_NONE) return box.filter;
  for (const k of itemIds(box.items)) return k;
  for (const k of itemIds(box.in)) return k;
  return null;
}

/** Storage: space for `item` (0 if the crate is locked to another type). */
export function storageSpace(box: ItemBox, item: string): number {
  if (!storageAccepts(box, item)) return 0;
  const t = storageType(box);
  if (t !== null && t !== item) return 0;
  return Math.max(0, (box.capacity ?? 0) - total(box.items) - total(box.in));
}

/** Add up to `qty` respecting output caps; returns how many were accepted. */
export function addCapped(box: ItemBox, item: string, qty: number): number {
  if (qty <= 0 || !item) return 0;
  const all = box.capacity === undefined ? Infinity : box.capacity - total(box.items);
  const room = Math.max(0, Math.min(capOf(box, item) - (box.items[item] ?? 0), all));
  const n = Math.min(qty, room);
  if (n > 0) bump(box.items, item, n);
  return n;
}

/** Remove up to `qty`; returns how many were removed. */
export function take(box: ItemBox, item: string, qty: number): number {
  const n = Math.min(qty, box.items[item] ?? 0);
  if (n > 0) bump(box.items, item, -n);
  return n;
}

export function isEmpty(box: ItemBox): boolean {
  return total(box.items) === 0 && total(box.out) === 0 && total(box.in) === 0;
}
