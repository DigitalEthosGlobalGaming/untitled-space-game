/**
 * Build menu (C / gamepad Y / the Construct toolbar button): a holo popup just above the Construct
 * button. Level 1 is a row of building groups, left to right (data: `BuildingDef.group`); picking
 * one shows that group's buildings with costs, also in a row (level 2). Number keys pick a group,
 * then an entry (each card shows its key, 1-9); Esc / B steps back a level, then closes; arrow
 * keys move focus (left / right). Beyond the key badges none of that is spelled out on screen.
 * Only researched / unlocked buildings appear, and groups with none are hidden, so the menu starts
 * small. Costs the network can't cover yet are red (blueprints can still be placed and wait for
 * materials). Deconstruct is not in here: it is its own toolbar button (X).
 */
import type { Game } from '../../game/game';
import { buildCatalog, unlockedGroups, type BuildEntry, type BuildGroup } from '../build/catalog';
import { SLOT_ACTIONS } from '../input/actions';
import { keyBadge } from '../input/keyHints';
import { arrowNav, button, costChip, h } from './dom';

/** Key badge for the number key that picks slot i (0-based), or null past the last slot key. */
function slotKey(i: number): HTMLElement | null {
  return SLOT_ACTIONS[i] ? keyBadge(SLOT_ACTIONS[i]) : null;
}

export class BuildPalette {
  readonly root: HTMLElement;
  open = false;
  onPick: ((entry: BuildEntry) => void) | null = null;
  /** Screen rect of the button the popup sits above (set by the app). */
  anchor: (() => DOMRect | null) | null = null;
  private readonly game: Game;
  private groups: BuildGroup[] = [];
  /** Open group name, or null for the group list. */
  private group: string | null = null;
  private buttons: { entry: BuildEntry; el: HTMLButtonElement; chips: HTMLElement[] }[] = [];
  private selectedKey = '';
  private refreshT = 0;
  private unlockKey = '';
  private focusOnBuild = false;

  constructor(parent: HTMLElement, game: Game) {
    this.game = game;
    this.root = h('div', 'holo-panel build-palette');
    this.root.style.display = 'none';
    this.root.addEventListener('pointerdown', (e) => e.stopPropagation());
    arrowNav(this.root);
    parent.append(this.root);
  }

  /** The open group's entries (empty at the group level). */
  get slots(): readonly BuildEntry[] {
    return this.groups.find((g) => g.name === this.group)?.entries ?? [];
  }

  get openGroup(): string | null {
    return this.group;
  }

  toggle(): void {
    this.setOpen(!this.open);
  }

  setOpen(open: boolean, focus = false): void {
    this.open = open;
    this.root.style.display = open ? '' : 'none';
    if (open) {
      this.group = null;
      this.focusOnBuild = focus;
      this.rebuild();
    }
  }

  /** Esc: leave the open group. Returns false when already at the top level. */
  back(): boolean {
    if (this.group === null) return false;
    this.showGroup(null);
    return true;
  }

  /** Highlight the active tool. */
  setSelected(key: string): void {
    this.selectedKey = key;
    for (const b of this.buttons) b.el.classList.toggle('selected', b.entry.key === key);
  }

  /**
   * Number key n (0-based): at the group level, opens group n; inside a group, returns entry n
   * (the caller selects it).
   */
  pressSlot(n: number): BuildEntry | undefined {
    if (this.group === null) {
      const g = this.groups[n];
      if (g) this.showGroup(g.name, true);
      return undefined;
    }
    return this.slots[n];
  }

  private showGroup(name: string | null, focus = false): void {
    this.group = name;
    this.focusOnBuild = focus;
    this.rebuild();
  }

  private rebuild(): void {
    this.groups = unlockedGroups(this.game);
    this.unlockKey = this.unlockSignature();
    this.root.replaceChildren();
    this.buttons = [];
    if (this.group !== null && !this.groups.some((g) => g.name === this.group)) this.group = null;
    if (this.group === null) this.buildGroupLevel();
    else this.buildEntryLevel(this.groups.find((g) => g.name === this.group)!);
    this.setSelected(this.selectedKey);
    this.refreshCosts();
    this.place();
    if (this.focusOnBuild) {
      this.focusOnBuild = false;
      this.root.querySelector<HTMLButtonElement>('.palette-group, .palette-item')?.focus();
    }
  }

  private buildGroupLevel(): void {
    const title = h('div', 'holo-title', 'CONSTRUCT');
    const row = h('div', 'palette-groups');
    this.groups.forEach((g, i) => {
      const el = button('', () => this.showGroup(g.name, true), 'holo-btn palette-group');
      el.title = g.entries.map((e) => e.label).join(', ');
      el.append(h('span', 'palette-name', g.name));
      const key = slotKey(i);
      if (key) el.append(key);
      row.append(el);
    });
    this.root.append(title, row);
  }

  private buildEntryLevel(group: BuildGroup): void {
    const title = h('div', 'holo-title');
    const back = button('‹', () => this.showGroup(null, true), 'holo-btn small palette-back');
    back.title = 'Back';
    title.append(back, h('span', undefined, group.name.toUpperCase()));
    const row = h('div', 'palette-row');
    group.entries.forEach((entry, i) => {
      const el = button('', () => this.onPick?.(entry), 'holo-btn palette-item');
      el.title = entry.def.description ?? entry.def.name;
      const head = h('div', 'palette-head');
      head.append(h('span', 'palette-name', entry.label));
      const key = slotKey(i);
      if (key) head.append(key);
      const costs = h('div', 'palette-costs');
      const chips = entry.def.buildCost.map((c) => costChip(c.item, c.qty));
      costs.append(...chips);
      el.append(head, costs);
      row.append(el);
      this.buttons.push({ entry, el, chips });
    });
    this.root.append(title, row);
  }

  /** Sit just above the anchor button (falls back to bottom-centre via CSS). */
  private place(): void {
    const r = this.anchor?.();
    if (!r) return;
    const w = this.root.offsetWidth;
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left));
    this.root.style.left = `${Math.round(left)}px`;
    this.root.style.bottom = `${Math.round(window.innerHeight - r.top + 8)}px`;
    this.root.style.transform = 'none';
  }

  private unlockSignature(): string {
    return buildCatalog(this.game)
      .map((e) => this.game.sim.isBuildingUnlocked(e.def.id))
      .join();
  }

  private refreshCosts(): void {
    for (const b of this.buttons) {
      b.entry.def.buildCost.forEach((c, i) => {
        const need = c.qty;
        b.chips[i]?.classList.toggle('short', this.game.stockCount(c.item) < need);
      });
    }
  }

  update(dt: number): void {
    if (!this.open) return;
    this.refreshT -= dt;
    if (this.refreshT > 0) return;
    this.refreshT = 0.25;
    if (this.unlockSignature() !== this.unlockKey) this.rebuild();
    else {
      this.refreshCosts();
      this.place();
    }
  }
}
