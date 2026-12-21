/**
 * Placement preview for a building with a power radius (power nodes, the Core-style suppliers):
 * - its reach: every tile power would reach tinted (built tiles brighter than open space), with
 *   a dashed ring at the radius. Reach is the PowerSystem's flood (T72): within the radius,
 *   stopped by walls, carried through doors and over open space (`PowerGrid.previewReach`);
 * - the networks it would join or extend: a marching dashed link to every existing node in link
 *   range whose reach meets its own, in that network's colour;
 * - the power buildings it would reach: outlined (cyan already powered, green would become
 *   powered, amber connected but still without supply) with a thin line to each;
 * - buildings that would become powered get a green "+" badge.
 *
 * Read-only: computed from `PowerGrid` nodes / statuses with the same reach rules as
 * PowerSystem (flood from the footprint, a building is reached when the flood covers one of its
 * tiles, link range = 2 × radius on both ends and the floods share a tile). Recomputed only
 * when the cursor tile, def or layout changes.
 */
import * as THREE from 'three';
import type { BuildingDef } from '../../content/types';
import type { Game } from '../../game/game';
import { Building } from '../../sim/ecs/components';
import { exists, hasComponent, store } from '../../sim/ecs/world';
import { TileKind } from '../../sim/grid/tileGrid';
import { DashLines } from '../effects/dashLines';
import { HighlightBoxes, type BoxSpec } from '../effects/highlightBoxes';
import { Ring } from '../effects/rings';
import { TileTint } from '../effects/tileTint';
import { footprintBox } from '../footprints';

const ORDER = 26;
/** Same palette as the power overlay (by network order). */
const NET_COLORS = [0x5fe3ff, 0xffd66b, 0xc38bff, 0x6dffa8, 0xff9d5c, 0xff6fb5];
const REACH_BUILT = new THREE.Color(0.25, 0.75, 1.0);
const REACH_OPEN = new THREE.Color(0.08, 0.22, 0.3);
const LINKED = new THREE.Color(0.35, 0.95, 1.2);
const GAINS = new THREE.Color(0.35, 1.5, 0.55);
const NO_SUPPLY = new THREE.Color(1.3, 0.75, 0.2);

let plusTex: THREE.Texture | null = null;
function plusTexture(): THREE.Texture {
  if (plusTex) return plusTex;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  g.beginPath();
  g.arc(32, 32, 28, 0, Math.PI * 2);
  g.fillStyle = 'rgba(4, 22, 10, 0.85)';
  g.fill();
  g.lineWidth = 4;
  g.strokeStyle = '#4dff8a';
  g.stroke();
  g.fillStyle = '#6dffa0';
  g.fillRect(28, 14, 8, 36);
  g.fillRect(14, 28, 36, 8);
  plusTex = new THREE.CanvasTexture(c);
  plusTex.colorSpace = THREE.SRGBColorSpace;
  return plusTex;
}

export class PowerPreview {
  private readonly root = new THREE.Group();
  private readonly game: Game;
  private tint: TileTint | null = null;
  private tintGrid: unknown = null;
  private readonly ring: Ring;
  private readonly lines: DashLines;
  private readonly boxes: HighlightBoxes;
  private readonly badgeMat: THREE.SpriteMaterial;
  private readonly badges: THREE.Sprite[] = [];
  private key = '';
  private time = 0;
  /** World centre and radius of the candidate; node links and building lines (world coords). */
  private cx = 0;
  private cz = 0;
  private radius = 0;
  private links: { x: number; z: number; color: THREE.Color }[] = [];
  private reached: { x: number; z: number; color: THREE.Color }[] = [];

  constructor(parent: THREE.Object3D, game: Game) {
    this.game = game;
    parent.add(this.root);
    this.root.visible = false;
    this.ring = new Ring(this.root, 48, 0.02, { fill: 0.03, renderOrder: ORDER + 1 });
    this.lines = new DashLines(this.root, ORDER + 2);
    this.boxes = new HighlightBoxes(this.root, 128, { fill: 0.1, edge: 0.9, pulseSpeed: 5, pulseDepth: 0.3, renderOrder: ORDER + 3 });
    this.badgeMat = new THREE.SpriteMaterial({ map: plusTexture(), transparent: true, depthWrite: false, depthTest: false });
  }

  hide(): void {
    this.root.visible = false;
    this.key = '';
  }

  /** Preview `def` with its top-left tile at (tx, ty). */
  show(def: BuildingDef, tx: number, ty: number): void {
    const g = this.game;
    const r = def.powerRadius ?? 0;
    if (r <= 0) return this.hide();
    this.root.visible = true;
    const key = `${def.id}|${tx},${ty}|${g.power.layoutVersion}|${g.station.grid.version}`;
    if (key === this.key) return;
    this.key = key;
    this.rebuild(def, tx, ty, r);
  }

  update(dt: number): void {
    if (!this.root.visible) return;
    this.time += dt;
    this.boxes.update(dt);
    this.ring.set(this.cx, this.cz, this.radius, REACH_BUILT, 0.9, this.time, 0.07);
    this.lines.begin();
    for (const l of this.links) this.lines.draw(this.cx, this.cz, l.x, l.z, l.color, 1.4, { width: 0.12, dash: 0.6, phase: this.time * 1.5 });
    for (const b of this.reached) this.lines.draw(this.cx, this.cz, b.x, b.z, b.color, 0.5, { width: 0.05 });
    this.lines.end();
    const k = 0.75 + 0.25 * Math.sin(this.time * 5);
    this.badgeMat.opacity = k;
  }

  private ensureTint(): TileTint {
    const st = this.game.station;
    if (this.tint && this.tintGrid === st.grid) return this.tint;
    this.tint?.dispose();
    this.tintGrid = st.grid;
    this.tint = new TileTint(this.root, st.grid.width, st.grid.height, st.originX, st.originZ, { y: 0.06, opacity: 0.3, renderOrder: ORDER });
    return this.tint;
  }

  private rebuild(def: BuildingDef, tx: number, ty: number, r: number): void {
    const g = this.game;
    const st = g.station;
    const grid = st.grid;
    const w = g.sim.world;
    const { w: fw, h: fh } = def.footprint;
    // Node position as PowerGrid registers it: tile coords of the footprint centre.
    const ncx = tx + fw / 2;
    const ncy = ty + fh / 2;
    this.cx = st.originX + ncx;
    this.cz = st.originZ + ncy;
    this.radius = r;

    // Reach tiles: the same flood the PowerSystem runs (walls stop it).
    const reach = g.power.previewReach(tx, ty, fw, fh, r);
    const inReach = new Set<number>(reach);
    const tint = this.ensureTint();
    tint.clear();
    for (const i of reach) tint.set(i, grid.kinds[i] === TileKind.Vacuum ? REACH_OPEN : REACH_BUILT, 1);
    tint.commit();

    // Network colours in the overlay's order.
    const nets = [...g.power.system.getNetworks()].sort((a, b) => a.id - b.id);
    const netColor = (id: number) => new THREE.Color(NET_COLORS[Math.max(0, nets.findIndex((n) => n.id === id)) % NET_COLORS.length]!);
    const supplied = new Set(nets.filter((n) => n.generation > 0 || n.batteryCharge > 0).map((n) => n.id));

    // Nodes it would link to (both ends in range: link range defaults to 2 × radius).
    this.links = [];
    const joined = new Set<number>();
    for (const n of g.power.nodes()) {
      const range = Math.min(2 * r, 2 * n.radius);
      if ((n.cx - ncx) ** 2 + (n.cy - ncy) ** 2 > range * range) continue;
      const nr = g.power.nodeReach(n.id);
      if (nr && !nr.some((i) => inReach.has(i))) continue;
      if (n.network >= 0) joined.add(n.network);
      this.links.push({ x: st.originX + n.cx, z: st.originZ + n.cy, color: netColor(n.network) });
    }

    // Power buildings in reach (the candidate's own supply counts, so do generators it reaches).
    const reachedBlds: { eid: number; fp: { x: number; y: number; w: number; h: number }; def: BuildingDef }[] = [];
    let supply = (def.powerSupply ?? 0) > 0 || (def.powerStorage ?? 0) > 0 || [...joined].some((id) => supplied.has(id));
    for (const eid of g.power.buildings()) {
      const fp = grid.getBuilding(eid);
      if (!fp || !exists(w, eid) || !hasComponent(w, eid, Building)) continue;
      let hit = false;
      for (let y = fp.y; y < fp.y + fp.h && !hit; y++) for (let x = fp.x; x < fp.x + fp.w; x++) if (inReach.has(grid.index(x, y))) hit = true;
      if (!hit) continue;
      const bdef = g.sim.registry.buildings.at(store(w, Building).def[eid]!);
      reachedBlds.push({ eid, fp: { x: fp.x, y: fp.y, w: fp.w, h: fp.h }, def: bdef });
      if ((bdef.powerSupply ?? 0) > 0 || (bdef.powerStorage ?? 0) > 0) supply = true;
      const net = g.power.system.getBuildingNetwork(eid);
      if (net >= 0 && supplied.has(net)) supply = true;
    }

    this.reached = [];
    const boxes: BoxSpec[] = [];
    let used = 0;
    for (const b of reachedBlds) {
      const status = g.power.status(b.eid);
      const net = g.power.system.getBuildingNetwork(b.eid);
      const gains = status !== 'powered' && supply && (net < 0 || !supplied.has(net));
      const color = status === 'powered' ? LINKED : gains ? GAINS : NO_SUPPLY;
      const box = footprintBox(g, b.fp, color, b.eid, 0.1);
      boxes.push(box);
      this.reached.push({ x: box.x, z: box.z, color: color.clone().multiplyScalar(0.6) });
      if (!gains) continue;
      let sp = this.badges[used];
      if (!sp) {
        sp = new THREE.Sprite(this.badgeMat);
        sp.scale.setScalar(0.55);
        sp.renderOrder = ORDER + 5;
        this.badges.push(sp);
        this.root.add(sp);
      }
      used++;
      sp.visible = true;
      sp.position.set(box.x, box.height + 0.45, box.z);
    }
    for (let i = used; i < this.badges.length; i++) this.badges[i]!.visible = false;
    this.boxes.set(boxes);
  }
}
