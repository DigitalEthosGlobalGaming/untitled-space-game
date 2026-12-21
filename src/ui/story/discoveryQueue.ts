/** Queue behind the discovery reveals (T126): one item at a time, each once. Pure, no DOM. */

/** Seconds one reveal is up, fades included; shorter while more are waiting. */
const SHOW = 2.8;
const SHOW_BUSY = 2.1;
/** Pause between two reveals. */
const GAP = 0.25;

export class DiscoveryQueue {
  private readonly seen: Set<string>;
  private readonly waiting: string[] = [];
  private item: string | null = null;
  private t = 0;
  private gap = 0;

  /** `known`: items already discovered (a loaded save): never revealed again. */
  constructor(known: Iterable<string> = []) {
    this.seen = new Set(known);
  }

  push(item: string): void {
    if (this.seen.has(item)) return;
    this.seen.add(item);
    this.waiting.push(item);
  }

  get current(): string | null {
    return this.item;
  }

  get pending(): number {
    return this.waiting.length;
  }

  /** Advance; returns the item on show, or null. */
  update(dt: number): string | null {
    if (this.item !== null) {
      this.t += dt;
      if (this.t < (this.waiting.length > 0 ? SHOW_BUSY : SHOW)) return this.item;
      this.item = null;
      this.gap = GAP;
      return null;
    }
    this.gap -= dt;
    if (this.gap > 0 || this.waiting.length === 0) return null;
    this.item = this.waiting.shift()!;
    this.t = 0;
    return this.item;
  }
}
