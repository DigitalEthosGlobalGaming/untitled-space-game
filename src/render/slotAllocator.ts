/**
 * Dense instance slots keyed by an owner id (an entity, a chunk key, ...). Slots stay packed in
 * [0, count): removing an owner moves the last slot into the hole, so an InstancedMesh can draw
 * exactly `count` instances. Pure bookkeeping, no three.js.
 */
export interface SlotMove {
  /** The slot that was freed (now holds what was in `from`, unless `from` < 0). */
  slot: number;
  /** The old slot of the owner moved into `slot`, or -1 when the freed slot was the last one. */
  from: number;
}

export class SlotAllocator {
  private readonly slots = new Map<number, number>();
  private readonly owners: number[] = [];

  get count(): number {
    return this.owners.length;
  }

  has(owner: number): boolean {
    return this.slots.has(owner);
  }

  /** Slot of `owner`, or -1. */
  slotOf(owner: number): number {
    return this.slots.get(owner) ?? -1;
  }

  ownerAt(slot: number): number {
    return this.owners[slot] ?? -1;
  }

  /** Slot for `owner` (its existing slot if it already has one). */
  add(owner: number): number {
    const had = this.slots.get(owner);
    if (had !== undefined) return had;
    const slot = this.owners.length;
    this.owners.push(owner);
    this.slots.set(owner, slot);
    return slot;
  }

  /** Free `owner`'s slot; the last slot moves into it. Null if the owner had none. */
  remove(owner: number): SlotMove | null {
    const slot = this.slots.get(owner);
    if (slot === undefined) return null;
    this.slots.delete(owner);
    const last = this.owners.length - 1;
    const moved = this.owners.pop()!;
    if (slot === last) return { slot, from: -1 };
    this.owners[slot] = moved;
    this.slots.set(moved, slot);
    return { slot, from: last };
  }

  clear(): void {
    this.slots.clear();
    this.owners.length = 0;
  }
}
