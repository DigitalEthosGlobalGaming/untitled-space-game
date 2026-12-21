/**
 * Build and deconstruct tools (local UI state only; actions go out as commands).
 *
 * - Place: a ghost follows the cursor snapped to the grid. Press and drag to paint: platforms
 *   paint a rectangle, walls a straight line, 2×2 platforms an even-sized rectangle. Each tile
 *   is tinted green (valid) or red (invalid), with the total cost (red numbers = not enough in
 *   stock yet: blueprints still go down and wait for materials) and the reason when invalid.
 * - Deconstruct: hovering outlines in red exactly what would be marked under the cursor (whole
 *   building footprint or the tile); dragging outlines everything in the rectangle. Shift = unmark
 *   / cancel instead, previewed in a neutral colour.
 *
 * Right-click / Esc cancels a drag, then the tool.
 */
import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import type { Game } from '../../game/game';
import type { HighlightBoxes } from '../../render/effects/highlightBoxes';
import type { Ring } from '../../render/effects/rings';
import { footprintBox } from '../../render/footprints';
import { itemIconUrl } from '../../render/itemIcons';
import { BuildingsView } from '../../render/views/buildingsView';
import type { BuildEntry } from './catalog';

export type Tool = { kind: 'place'; entry: BuildEntry } | { kind: 'deconstruct' };

/** Most tiles one drag may cover. */
const MAX_DRAG_TILES = 400;

const GREEN = 0x55ff99;
const RED = 0xff4d4d;
const AMBER = 0xffc14d;
const DECON = 0xff6a3a;
/** Deconstruct preview outlines: mark (red) / unmark (neutral). */
const PREVIEW_MARK = new THREE.Color(1.7, 0.16, 0.1);
const PREVIEW_UNMARK = new THREE.Color(0.75, 0.9, 1.1);

export interface PlaceResult {
  cmd: 'build.place' | 'build.placeMany' | 'build.deconstruct' | 'build.cancelArea';
  defId?: string;
  tiles?: [number, number][];
  rect?: { x0: number; y0: number; x1: number; y1: number };
}

export class PlacementMode {
  tool: Tool | null = null;
  get active(): boolean {
    return this.tool !== null;
  }

  private tx = 0;
  private ty = 0;
  private anchor: [number, number] | null = null;
  private onGround = false;

  private readonly group = new THREE.Group();
  private readonly quads: THREE.Mesh[] = [];
  private readonly quadGeo = new THREE.PlaneGeometry(0.94, 0.94).rotateX(-Math.PI / 2);
  private ghost: THREE.Object3D | null = null;
  private ghostKey = '';
  private readonly ghostMat = new THREE.MeshBasicMaterial({
    color: GREEN,
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
  });
  private readonly label: CSS2DObject;
  private readonly labelEl: HTMLElement;
  private readonly game: Game;
  private readonly buildings: BuildingsView;
  private readonly range: Ring;
  private readonly preview: HighlightBoxes;
  private previewKey = '';
  /** Time of the last preview refresh. */
  private previewT = 0;
  private time = 0;
  private tiles: { x: number; y: number; ok: boolean }[] = [];
  private reason = '';
  private labelKey = '';

  /** `labels`: where the cost label goes (the renderer's CSS2D label scene). */
  constructor(scene: THREE.Scene, game: Game, buildings: BuildingsView, range: Ring, preview: HighlightBoxes, labels: THREE.Object3D) {
    this.game = game;
    this.buildings = buildings;
    this.range = range;
    this.preview = preview;
    this.group.visible = false;
    scene.add(this.group);
    this.labelEl = document.createElement('div');
    this.labelEl.className = 'ghost-cost';
    this.label = new CSS2DObject(this.labelEl);
    this.label.center.set(0, 1);
    this.label.visible = false;
    labels.add(this.label);
  }

  setTool(tool: Tool | null): void {
    this.tool = tool;
    this.anchor = null;
    this.labelKey = '';
    this.group.visible = tool !== null;
    this.label.visible = tool !== null;
    this.labelEl.style.display = tool ? '' : 'none';
    if (this.ghost) {
      this.group.remove(this.ghost);
      this.ghost = null;
      this.ghostKey = '';
    }
    if (!tool) this.range.hide();
    this.preview.clear();
    this.previewKey = '';
  }

  get dragging(): boolean {
    return this.anchor !== null;
  }

  /** Right-click/Esc: drop the drag if any, else leave the tool. Returns true if the tool closed. */
  cancel(): boolean {
    if (this.anchor) {
      this.anchor = null;
      return false;
    }
    this.setTool(null);
    return true;
  }

  /** Mouse/A down: start a drag (single-brush tools commit on release too). */
  press(): void {
    if (!this.tool || !this.onGround) return;
    this.anchor = [this.tx, this.ty];
  }

  /** Mouse/A up: commit. Returns the command to send, or null. */
  release(cancelMode: boolean): PlaceResult | null {
    if (!this.tool || !this.anchor) return null;
    this.recompute(cancelMode);
    const [ax, ay] = this.anchor;
    this.anchor = null;
    const rect = { x0: Math.min(ax, this.tx), y0: Math.min(ay, this.ty), x1: Math.max(ax, this.tx), y1: Math.max(ay, this.ty) };
    if (this.tool.kind === 'deconstruct') return { cmd: cancelMode ? 'build.cancelArea' : 'build.deconstruct', rect };
    const def = this.tool.entry.def;
    const ok = this.tiles.filter((t) => t.ok);
    if (ok.length === 0) return null;
    if (this.tool.entry.brush === 'single' && !def.tile) return { cmd: 'build.place', defId: def.id, tiles: [[ok[0]!.x, ok[0]!.y]] };
    return { cmd: 'build.placeMany', defId: def.id, tiles: ok.map((t) => [t.x, t.y] as [number, number]) };
  }

  /**
   * Update from the ground point under the cursor (null = off the plane). `at` overrides the
   * hovered tile (the deconstruct tool passes the tile of the object the cursor ray hits).
   */
  update(ground: THREE.Vector3 | null, dt: number, cancelMode: boolean, at: [number, number] | null = null): void {
    if (!this.tool) return;
    this.time += dt;
    this.onGround = !!ground;
    if (!ground) {
      this.group.visible = false;
      this.label.visible = false;
      this.preview.clear();
      this.previewKey = '';
      return;
    }
    this.group.visible = true;
    this.label.visible = true;
    const st = this.game.station;
    const fp = this.tool.kind === 'place' ? this.tool.entry.def.footprint : { w: 1, h: 1 };
    // Centre multi-tile footprints on the cursor.
    if (at && this.tool.kind === 'deconstruct') [this.tx, this.ty] = at;
    else {
      this.tx = st.worldToTileX(ground.x - (fp.w - 1) / 2);
      this.ty = st.worldToTileY(ground.z - (fp.h - 1) / 2);
    }
    this.recompute(cancelMode);
    this.draw(cancelMode);
  }

  /** Tiles the current brush covers and whether each would be accepted. */
  private recompute(cancelMode: boolean): void {
    const tool = this.tool!;
    const a = this.anchor ?? [this.tx, this.ty];
    const b: [number, number] = [this.tx, this.ty];
    const cells: [number, number][] = [];
    const brush = tool.kind === 'deconstruct' ? 'rect' : tool.entry.brush;
    const rect = (x0: number, y0: number, x1: number, y1: number) => {
      for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++)
        for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) if (cells.length < MAX_DRAG_TILES) cells.push([x, y]);
    };
    if (brush === 'single') cells.push(b);
    else if (brush === 'rect') rect(a[0], a[1], b[0], b[1]);
    else if (brush === 'line') {
      // Straight line along the dominant axis.
      if (Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1])) rect(a[0], a[1], b[0], a[1]);
      else rect(a[0], a[1], a[0], b[1]);
    }

    this.reason = '';
    if (tool.kind === 'deconstruct') {
      this.tiles = cells.map(([x, y]) => ({ x, y, ok: true }));
      this.reason = cancelMode ? 'unmark' : '';
      return;
    }
    // Same order-independent acceptance as the sim's placeMany (chained platforms resolve).
    const c = this.game.construction;
    const grid = this.game.station.grid;
    const def = tool.entry.def;
    const accepted = new Set<number>();
    const okAt = new Map<number, boolean>();
    let left = cells.filter(([x, y]) => grid.inBounds(x, y));
    let firstReason = '';
    for (;;) {
      const next: [number, number][] = [];
      for (const [x, y] of left) {
        const r = c.canPlace(def.id, x, y, accepted);
        if (r.ok) {
          for (let yy = y; yy < y + def.footprint.h; yy++) for (let xx = x; xx < x + def.footprint.w; xx++) accepted.add(grid.index(xx, yy));
          okAt.set(grid.index(x, y), true);
        } else {
          next.push([x, y]);
          firstReason ||= r.reason ?? 'invalid';
        }
      }
      if (next.length === left.length || next.length === 0) {
        if (next.length > 0) firstReason = c.canPlace(def.id, next[0]![0], next[0]![1], accepted).reason ?? firstReason;
        break;
      }
      left = next;
      firstReason = '';
    }
    this.tiles = cells.map(([x, y]) => ({ x, y, ok: grid.inBounds(x, y) && okAt.get(grid.index(x, y)) === true }));
    if (this.tiles.some((t) => !t.ok)) this.reason = firstReason || 'out of bounds';
  }

  private draw(cancelMode: boolean): void {
    const tool = this.tool!;
    const st = this.game.station;
    const decon = tool.kind === 'deconstruct';
    const fp = tool.kind === 'place' ? tool.entry.def.footprint : { w: 1, h: 1 };
    const single = tool.kind === 'place' && tool.entry.brush === 'single';
    let used = 0;
    const pulse = 0.22 + 0.08 * Math.sin(this.time * 6);
    for (const t of this.tiles) {
      for (let dy = 0; dy < (single ? fp.h : 1); dy++)
        for (let dx = 0; dx < (single ? fp.w : 1); dx++) {
          let q = this.quads[used];
          if (!q) {
            q = new THREE.Mesh(this.quadGeo, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false }));
            q.position.y = 0.03;
            this.quads.push(q);
            this.group.add(q);
          }
          used++;
          q.visible = true;
          q.position.x = st.tileCenterX(t.x + dx);
          q.position.z = st.tileCenterZ(t.y + dy);
          const m = q.material as THREE.MeshBasicMaterial;
          m.color.set(decon ? (cancelMode ? AMBER : DECON) : t.ok ? GREEN : RED);
          // Deconstruct: the area is only a faint guide; the outlines show what is hit.
          m.opacity = decon ? pulse * 0.35 : pulse;
        }
    }
    for (let i = used; i < this.quads.length; i++) this.quads[i]!.visible = false;
    if (decon) this.drawDeconPreview(cancelMode);

    // Model ghost under the cursor (single-stamp buildings / doors).
    const cx = st.originX + this.tx + fp.w / 2;
    const cz = st.originZ + this.ty + fp.h / 2;
    if (tool.kind === 'place' && (single || tool.entry.def.tile === 'wall')) {
      const def = tool.entry.def;
      if (this.ghostKey !== tool.entry.key) {
        const model = this.buildings.modelFor(def);
        if (model) {
          if (this.ghost) this.group.remove(this.ghost);
          BuildingsView.ghostify(model, this.ghostMat);
          this.ghost = model;
          this.ghostKey = tool.entry.key;
          this.group.add(model);
        }
      }
      if (this.ghost) {
        this.ghost.visible = !this.anchor || single;
        this.ghost.position.x = cx;
        this.ghost.position.z = cz;
        const ok = this.tiles[0]?.ok ?? false;
        this.ghostMat.color.set(ok ? GREEN : RED);
        this.ghostMat.opacity = 0.4 + 0.15 * Math.sin(this.time * 6);
      }
      this.buildings.previewPlacement(def, this.tx, this.ty, this.ghost); // ghost orientation + power reach preview
      const range = def.stats?.beamRange ? this.game.sim.modifiers.getStat(def.id, 'beamRange') : 0;
      if (range > 0) this.range.set(cx, cz, range, (this.tiles[0]?.ok ?? false) ? GREEN : RED, 0.5, this.time, 0.03);
      else this.range.hide();
    } else this.range.hide();

    // Label: cost × count, stock, reason.
    this.label.position.set(cx + fp.w / 2 + 0.2, 1.2, cz);
    this.renderLabel(cancelMode);
  }

  /** Outline exactly what the deconstruct drag (or hover) would mark / unmark. */
  private drawDeconPreview(cancelMode: boolean): void {
    const [ax, ay] = this.anchor ?? [this.tx, this.ty];
    const key = `${ax},${ay},${this.tx},${this.ty},${cancelMode}`;
    // Also refresh a few times a second: marks and the hull change under a still cursor.
    if (key === this.previewKey && this.time - this.previewT < 0.2) return;
    this.previewKey = key;
    this.previewT = this.time;
    const color = cancelMode ? PREVIEW_UNMARK : PREVIEW_MARK;
    const hits = this.game.construction.previewArea(ax, ay, this.tx, this.ty, cancelMode);
    const c = this.game.construction;
    this.preview.set(
      hits.map((t) => footprintBox(this.game, t, color, t.kind === 'building' ? t.eid : t.kind === 'site' ? c.siteDef(t.eid) : -1, 0.12)),
    );
  }

  private renderLabel(cancelMode: boolean): void {
    const tool = this.tool!;
    const el = this.labelEl;
    const n0 = this.tiles.filter((t) => t.ok).length;
    const key =
      tool.kind === 'deconstruct'
        ? `d${cancelMode}`
        : `${tool.entry.key}|${n0}|${this.reason}|${tool.entry.def.buildCost.map((c) => this.game.stockCount(c.item) >= c.qty * Math.max(1, n0)).join()}`;
    if (key === this.labelKey) return;
    this.labelKey = key;
    el.replaceChildren();
    if (tool.kind === 'deconstruct') {
      el.className = 'ghost-cost decon';
      const b = document.createElement('b');
      b.textContent = cancelMode ? 'UNMARK' : 'DECONSTRUCT';
      el.append(b);
      return;
    }
    const n = this.tiles.filter((t) => t.ok).length;
    el.className = `ghost-cost${n === 0 ? ' unaffordable' : ''}`;
    const name = document.createElement('span');
    name.className = 'ghost-name';
    name.textContent = n > 1 ? `${tool.entry.label} ×${n}` : tool.entry.label;
    el.append(name);
    for (const c of tool.entry.def.buildCost) {
      const need = c.qty * Math.max(1, n);
      const span = document.createElement('span');
      span.className = 'cost-item';
      if (this.game.stockCount(c.item) < need) span.classList.add('short');
      const img = document.createElement('img');
      img.src = itemIconUrl(c.item);
      img.alt = '';
      const b = document.createElement('b');
      b.textContent = String(need);
      span.append(img, b);
      el.append(span);
    }
    if (this.reason) {
      const r = document.createElement('span');
      r.className = 'ghost-reason';
      r.textContent = this.reason;
      el.append(r);
    }
  }
}
