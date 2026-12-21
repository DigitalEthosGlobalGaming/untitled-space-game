/**
 * Built buildings other than the Core and collectors (crates, chargers, ...), blueprint ghosts,
 * item piles and deconstruction marks. Models come from each def's `model` render hint.
 *
 * - Buildings pop in and show their stored item (crates: the most-held item, nothing when empty).
 * - Unpowered buildings (collectors too): a floating "no power" badge, a pulsing red/amber
 *   outline and dimmed materials, refreshed a few times a second (NoPowerMarkers, pooled).
 * - Blueprints: translucent cyan ghost of the def, a progress bar, one icon per cost item
 *   (dim until delivered), amber tint while waiting for materials.
 * - Piles: a small heap of item-coloured chunks, sized by quantity.
 * - Deconstruction marks: a pulsing red outline box over the whole target (building footprint or
 *   tile) until a drone removes it or it is unmarked.
 * - Walls and doors (blueprints and the placement ghost) use the station's autotiling: a wall
 *   ghost is the same column + arm segments the built wall will be, and a door faces along its
 *   wall run. Neighbouring hull blueprints count as hull, so a planned run reads as one.
 * - Power placement preview (PowerPreview) while placing anything with a power radius.
 */
import * as THREE from 'three';
import type { BuildingDef } from '../../content/types';
import type { Game } from '../../game/game';
import { Site } from '../../sim/construction/construction';
import type { SiteStatus } from '../../sim/drones/droneSystem';
import { Building, Position } from '../../sim/ecs/components';
import { hasComponent, queryEntities, store } from '../../sim/ecs/world';
import { capOf, count, getBox, total } from '../../sim/inventory/inventory';
import { Pile } from '../../sim/logistics/piles';
import { usesPower } from '../../sim/power/powerGrid';
import { loadModel, normalizedClone, placeholderRoot } from '../assets';
import { glowTexture } from '../effects/flashes';
import { HighlightBoxes, type BoxSpec } from '../effects/highlightBoxes';
import { NoPowerMarkers, setDimmed, type NoPowerSpec } from '../effects/noPower';
import { footprintBox, setModelHeight } from '../footprints';
import { ITEM_COLORS, itemIconTexture } from '../itemIcons';
import { unitParts } from '../instancedPiece';
import type { InstancePart } from '../assets';
import { DOOR_JAMB, DOOR_PANEL, DOOR_PANEL_MODEL, WALL_HEIGHT, WALL_MODEL, WALL_THICKNESS } from '../stationKit';
import { E, N, S, W, wallSegments } from '../wallAutotile';
import { isHullKind } from '../../sim/station/station';
import { hash01 } from './debrisView';
import { PowerPreview } from './powerPreview';

const FLOOR_Y = -0.3;
const CYAN = new THREE.Color(0x5fe3ff);
const AMBER = new THREE.Color(0xffb347);
const MARK_RED = new THREE.Color(1.6, 0.18, 0.12);
/** Blueprint no drone can reach. */
const BLOCKED_RED = new THREE.Color(1.0, 0.16, 0.12);
const STATUS_REFRESH = 0.25;

/** Item with the most units in `items` ('' if empty; ties go to the first id). */
function mostHeld(items: Readonly<Record<string, number>>): string {
  let best = '';
  let n = 0;
  for (const k in items) {
    const q = items[k]!;
    if (q > n) {
      n = q;
      best = k;
    }
  }
  return best;
}

const easeOutBack = (t: number) => 1 + 2.70158 * Math.pow(t - 1, 3) + 1.70158 * Math.pow(t - 1, 2);

interface BuildingObj {
  root: THREE.Group;
  spawnT: number;
  icon: THREE.Sprite | null;
  iconItem: string;
  fill: THREE.Mesh | null;
  /** The def's model (dimmed while unpowered). */
  model: THREE.Object3D;
  glow: THREE.Sprite | null;
}

interface SiteObj {
  root: THREE.Group;
  /** The ghost model (re-oriented as neighbouring hull changes). */
  model: THREE.Group;
  /** Cached blueprint status (see DroneSystem.siteStatus). */
  status: SiteStatus | null;
  ghostMat: THREE.MeshBasicMaterial;
  bar: THREE.Mesh;
  icons: { item: string; sprite: THREE.Sprite }[];
}

interface PileObj {
  root: THREE.Group;
  key: string;
}

function flatBar(w: number, color: number, opacity = 1): THREE.Mesh {
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(w, 0.09),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false }),
  );
  m.rotation.x = -Math.PI / 2;
  return m;
}

export class BuildingsView {
  readonly group = new THREE.Group();
  private readonly game: Game;
  private readonly models = new Map<string, THREE.Object3D>();
  private readonly loading = new Set<string>();
  private readonly buildings = new Map<number, BuildingObj>();
  private readonly sites = new Map<number, SiteObj>();
  private readonly piles = new Map<number, PileObj>();
  private readonly marks: HighlightBoxes;
  private readonly noPower: NoPowerMarkers;
  private noPowerKey = '';
  private powerT = 0;
  private marksKey = '';
  private readonly chunkGeo = new THREE.BoxGeometry(0.16, 0.1, 0.12);
  private readonly chunkMats = new Map<string, THREE.MeshStandardMaterial>();
  private time = 0;
  private statusT = 0;
  /** Wall model fitted to the unit box (as the station's instanced walls), for wall ghosts. */
  private wallUnit: InstancePart[] | null = null;
  private readonly power: PowerPreview;
  /** Set by `previewPlacement` this frame; the preview hides when nobody asked for it. */
  private previewAsked = false;

  constructor(scene: THREE.Scene, game: Game) {
    this.game = game;
    scene.add(this.group);
    this.power = new PowerPreview(this.group, game);
    this.marks = new HighlightBoxes(this.group, 1024, { fill: 0.22, edge: 1, pulseSpeed: 5, pulseDepth: 0.35 });
    this.noPower = new NoPowerMarkers(this.group);
  }

  /** Preload every building model so placement ghosts don't pop. */
  async load(): Promise<void> {
    const defs = this.game.sim.registry.buildings.all();
    await Promise.all([...defs.map((d) => this.ensureModel(d)), this.ensurePath(WALL_MODEL), this.ensurePath(DOOR_PANEL_MODEL)]);
    // Measure each building model once, so hover outlines and pick boxes fit its real height.
    // (Tiles keep fixed heights; the Core and collectors are drawn by the station view.)
    const box = new THREE.Box3();
    for (const d of defs) {
      if (d.tile || d.id === 'core' || d.behaviours.includes('tractor_beam')) continue;
      const m = this.modelFor(d);
      if (!m) continue;
      m.updateMatrixWorld(true);
      box.setFromObject(m);
      if (!box.isEmpty()) setModelHeight(d.id, Math.max(0.2, box.max.y + 0.05));
    }
  }

  private ensureModel(def: BuildingDef): Promise<void> {
    return this.ensurePath(def.model ?? '');
  }

  private async ensurePath(path: string): Promise<void> {
    if (this.models.has(path) || this.loading.has(path)) return;
    this.loading.add(path);
    const m = (path ? await loadModel(path) : null) ?? placeholderRoot(0x5d6b78);
    this.models.set(path, m);
    this.loading.delete(path);
  }

  /**
   * A fresh clone of a def's model sized to its footprint, or null while loading. Walls and
   * doors come out as a straight E-W run; `orient` fits them to a tile's neighbours.
   */
  modelFor(def: BuildingDef): THREE.Group | null {
    if (def.tile === 'door') return this.doorModel();
    if (def.tile === 'wall') return this.wallModel(E | W);
    const src = this.models.get(def.model ?? '');
    if (!src) {
      void this.ensureModel(def);
      return null;
    }
    const { w, h } = def.footprint;
    const size = Math.max(w, h) * (def.tile ? 1 : 0.86);
    const obj = normalizedClone(src, { size });
    if (def.tile === 'floor') obj.position.y = FLOOR_Y;
    else if (def.tile) obj.position.y = FLOOR_Y + 0.3;
    obj.traverse((o) => {
      o.castShadow = !def.tile;
      o.receiveShadow = true;
    });
    return obj;
  }

  /** A wall as the station draws it for a neighbour mask (null while loading). */
  private wallModel(mask: number, material?: THREE.Material): THREE.Group | null {
    if (!this.wallUnit) {
      const src = this.models.get(WALL_MODEL);
      if (!src) {
        void this.ensurePath(WALL_MODEL);
        return null;
      }
      this.wallUnit = unitParts(src);
    }
    const out = new THREE.Group();
    this.fillWall(out, mask, material);
    return out;
  }

  /** Replace `out`'s children with the wall segments for `mask` (StationView's layout). */
  private fillWall(out: THREE.Group, mask: number, material?: THREE.Material): void {
    out.clear();
    for (const seg of wallSegments(mask, WALL_THICKNESS)) {
      const g = new THREE.Group();
      g.position.set(seg.x, 0, seg.z);
      g.rotation.y = seg.alongZ ? Math.PI / 2 : 0;
      g.scale.set(seg.length, WALL_HEIGHT, WALL_THICKNESS);
      for (const p of this.wallUnit!) {
        const m = new THREE.Mesh(p.geometry, material ?? p.material);
        m.receiveShadow = true;
        g.add(m);
      }
      out.add(g);
    }
    out.userData.wallMask = mask;
  }

  /**
   * Hull neighbour mask of tile (tx, ty) as StationView computes it, also counting hull
   * blueprints (a planned run joins up like the finished one will).
   */
  private hullMask(tx: number, ty: number): number {
    const grid = this.game.station.grid;
    const c = this.game.construction;
    const hull = (x: number, y: number) => {
      if (!grid.inBounds(x, y)) return false;
      const i = grid.index(x, y);
      if (isHullKind(grid.kinds[i])) return true;
      const site = c.siteAt(i);
      if (site < 0) return false;
      const t = c.siteDef(site).tile;
      return t === 'wall' || t === 'door';
    };
    return (hull(tx, ty - 1) ? N : 0) | (hull(tx + 1, ty) ? E : 0) | (hull(tx, ty + 1) ? S : 0) | (hull(tx - 1, ty) ? W : 0);
  }

  /**
   * Fit a wall / door model (from `modelFor`) to tile (tx, ty): wall segments from the hull
   * mask, a door turned along its run. Other defs are left alone. Keeps the model's material.
   */
  orient(obj: THREE.Object3D, def: BuildingDef, tx: number, ty: number): void {
    if (def.tile !== 'wall' && def.tile !== 'door') return;
    const mask = this.hullMask(tx, ty);
    if (def.tile === 'door') {
      const alongZ = !(mask & (E | W)) && !!(mask & (N | S));
      obj.rotation.y = alongZ ? Math.PI / 2 : 0;
      return;
    }
    if (obj.userData.wallMask === mask || !this.wallUnit || !(obj instanceof THREE.Group)) return;
    let mat: THREE.Material | undefined;
    obj.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!mat && m.isMesh && !Array.isArray(m.material)) mat = m.material;
    });
    this.fillWall(obj, mask, mat);
  }

  /**
   * Placement tool hook, called every frame while a single-stamp building (or wall) is under the
   * cursor: orients the ghost like the finished building and shows the power reach preview.
   */
  previewPlacement(def: BuildingDef, tx: number, ty: number, ghost: THREE.Object3D | null): void {
    this.previewAsked = true;
    if (ghost) this.orient(ghost, def, tx, ty);
    this.power.show(def, tx, ty);
  }

  /**
   * A door as the station draws it (two low jambs + the panel, no lintel over the opening), for
   * blueprint ghosts and the placement preview; null while loading.
   */
  private doorModel(): THREE.Group | null {
    const wall = this.models.get(WALL_MODEL);
    const panel = this.models.get(DOOR_PANEL_MODEL);
    if (!wall || !panel) {
      void this.ensurePath(WALL_MODEL);
      void this.ensurePath(DOOR_PANEL_MODEL);
      return null;
    }
    const out = new THREE.Group();
    const fit = (src: THREE.Object3D, w: number, h: number, d: number, x: number) => {
      const o = normalizedClone(src, { size: 1 });
      const ext = new THREE.Box3().setFromObject(o).getSize(new THREE.Vector3());
      o.scale.set(w / Math.max(1e-6, ext.x), h / Math.max(1e-6, ext.y), d / Math.max(1e-6, ext.z));
      o.position.x = x;
      out.add(o);
    };
    const jo = 0.5 - DOOR_JAMB.width / 2;
    fit(wall, DOOR_JAMB.width, DOOR_JAMB.height, DOOR_JAMB.thickness, -jo);
    fit(wall, DOOR_JAMB.width, DOOR_JAMB.height, DOOR_JAMB.thickness, jo);
    fit(panel, DOOR_PANEL.width, DOOR_PANEL.height, DOOR_PANEL.thickness, 0);
    out.position.y = FLOOR_Y + 0.3;
    out.traverse((o) => {
      o.castShadow = false;
      o.receiveShadow = true;
    });
    return out;
  }

  /** Replace all materials with one ghost material. */
  static ghostify(obj: THREE.Object3D, mat: THREE.Material): void {
    obj.traverse((o) => {
      const m = o as THREE.Mesh;
      o.castShadow = false;
      o.receiveShadow = false;
      if (m.isMesh) m.material = mat;
    });
  }

  update(dt: number): void {
    this.time += dt;
    if (!this.previewAsked) this.power.hide();
    this.previewAsked = false;
    this.power.update(dt);
    this.updateBuildings(dt);
    this.updateSites(dt);
    this.updatePiles();
    this.updateMarks(dt);
    this.updateNoPower(dt);
  }

  // ------------------------------------------------------------------ unpowered warnings

  /**
   * Every power building that is unpowered or disconnected (collectors: not powered this tick)
   * gets the badge + outline, and its model dimmed. Status is polled a few times a second; the
   * marker list is only rebuilt when the set changes.
   */
  private updateNoPower(dt: number): void {
    this.noPower.update(dt);
    this.powerT -= dt;
    if (this.powerT > 0) return;
    this.powerT = STATUS_REFRESH;
    const g = this.game;
    const w = g.sim.world;
    const b = store(w, Building);
    const bad: number[] = [];
    for (const eid of g.power.buildings()) {
      if (eid === g.coreEid || !hasComponent(w, eid, Building)) continue;
      const def = g.sim.registry.buildings.at(b.def[eid]!);
      if (!usesPower(def)) continue;
      const off = def.behaviours.includes('tractor_beam') ? !g.collectorPowered(eid) : g.power.status(eid) !== 'powered';
      if (off) bad.push(eid);
      const o = this.buildings.get(eid);
      if (o) setDimmed(o.model, off);
    }
    const key = `${g.station.grid.version}|${bad.join(',')}`;
    if (key === this.noPowerKey) return;
    this.noPowerKey = key;
    const list: NoPowerSpec[] = [];
    for (const eid of bad) {
      const fp = g.station.grid.getBuilding(eid);
      if (!fp) continue;
      const box = footprintBox(g, fp, MARK_RED, eid, 0.12);
      list.push({ box, iconY: box.height + 0.45 });
    }
    this.noPower.set(list);
  }

  // ------------------------------------------------------------------ buildings

  private updateBuildings(dt: number): void {
    const g = this.game;
    const w = g.sim.world;
    const b = store(w, Building);
    const pos = store(w, Position);
    const seen = new Set<number>();
    for (const eid of queryEntities(w, [Building, Position])) {
      if (eid === g.coreEid) continue;
      const def = g.sim.registry.buildings.at(b.def[eid]!);
      if (def.behaviours.includes('tractor_beam')) continue; // StationView draws collectors
      let o = this.buildings.get(eid);
      if (!o) {
        const model = this.modelFor(def);
        if (!model) continue;
        o = this.makeBuilding(def, model);
        this.buildings.set(eid, o);
      }
      seen.add(eid);
      o.spawnT = Math.min(1, o.spawnT + dt / 0.4);
      o.root.scale.setScalar(Math.max(0.001, easeOutBack(o.spawnT)));
      o.root.position.set(pos.x[eid]!, 0, pos.y[eid]!);

      // Crates: stored item icon + fill bar.
      const box = getBox(w, eid, 'storage');
      if (box && o.icon && o.fill) {
        // Show what's inside (the most-held item), not the filter; nothing when empty.
        const item = mostHeld(box.items);
        o.icon.visible = item !== '';
        if (item && item !== o.iconItem) {
          const mat = o.icon.material as THREE.SpriteMaterial;
          mat.map = itemIconTexture(item);
          mat.needsUpdate = true;
          o.iconItem = item;
        }
        (o.icon.material as THREE.SpriteMaterial).opacity = total(box.items) > 0 ? 1 : 0.4;
        const cap = box.capacity ?? 1;
        const frac = Math.min(1, total(box.items) / Math.max(1, cap));
        o.fill.scale.x = Math.max(0.001, frac);
        o.fill.position.x = -0.35 * (1 - frac) * def.footprint.w;
      }

      // Green glow on chargers that are charging (unpowered warnings: updateNoPower).
      if (o.glow) {
        const use = g.drones.chargerUse(eid);
        o.glow.visible = use.charging > 0;
        (o.glow.material as THREE.SpriteMaterial).color.setRGB(0.25, 1.2 + 0.4 * Math.sin(this.time * 5), 0.5);
      }
    }
    for (const [eid, o] of this.buildings) {
      if (seen.has(eid)) continue;
      this.group.remove(o.root);
      this.buildings.delete(eid);
    }
  }

  private makeBuilding(def: BuildingDef, model: THREE.Group): BuildingObj {
    const root = new THREE.Group();
    root.add(model);
    this.group.add(root);
    const o: BuildingObj = { root, spawnT: 0, icon: null, iconItem: '', fill: null, model, glow: null };
    const top = 0.95 * Math.max(def.footprint.w, def.footprint.h);
    if (def.behaviours.includes('storage')) {
      o.icon = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthWrite: false }));
      o.icon.scale.setScalar(0.42);
      o.icon.position.y = top + 0.3;
      o.icon.visible = false;
      const bg = flatBar(0.7 * def.footprint.w, 0x0b1a22, 0.8);
      bg.position.set(0, 0.02, 0.5 * def.footprint.h + 0.1);
      o.fill = flatBar(0.7 * def.footprint.w, 0x5fe3ff, 0.9);
      o.fill.position.set(0, 0.025, 0.5 * def.footprint.h + 0.1);
      root.add(o.icon, bg, o.fill);
    }
    if (def.tags.includes('charger')) {
      o.glow = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: glowTexture(), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }),
      );
      o.glow.scale.setScalar(1.6);
      o.glow.position.y = 0.3;
      o.glow.visible = false;
      root.add(o.glow);
    }
    return o;
  }

  // ------------------------------------------------------------------ blueprints

  private updateSites(dt: number): void {
    const g = this.game;
    this.statusT -= dt;
    const refreshStatus = this.statusT <= 0;
    if (refreshStatus) this.statusT = STATUS_REFRESH;
    const c = g.construction;
    const w = g.sim.world;
    const s = store(w, Site);
    const pos = store(w, Position);
    const seen = new Set<number>();
    for (const eid of c.sites()) {
      const def = c.siteDef(eid);
      let o = this.sites.get(eid);
      if (!o) {
        const model = this.modelFor(def);
        if (!model) continue;
        o = this.makeSite(def, model);
        this.sites.set(eid, o);
      }
      seen.add(eid);
      o.root.position.set(pos.x[eid]!, 0, pos.y[eid]!);
      if (def.tile === 'wall' || def.tile === 'door') {
        const fp = c.siteFootprint(eid);
        this.orient(o.model, def, fp.x, fp.y);
      }
      const input = getBox(w, eid, 'input');
      // Status (reachability is a flood query): refreshed a few times a second, not per frame.
      if (refreshStatus || o.status === null) o.status = g.drones.siteStatus(eid);
      const progress = Math.min(1, s.progress[eid]! / c.buildTime(eid));
      o.ghostMat.color.copy(o.status === 'building' ? CYAN : o.status === 'unreachable' ? BLOCKED_RED : AMBER);
      o.ghostMat.opacity = 0.22 + 0.25 * progress + 0.06 * Math.sin(this.time * 3 + eid);
      o.bar.scale.x = Math.max(0.001, progress);
      o.bar.position.x = -0.4 * (1 - progress) * def.footprint.w;
      o.bar.visible = progress > 0;
      for (const ic of o.icons) {
        const need = input ? capOf(input, ic.item) : 0;
        const got = input ? count(input, ic.item) : 0;
        (ic.sprite.material as THREE.SpriteMaterial).opacity = need > 0 && got >= need ? 1 : 0.25 + (0.5 * got) / Math.max(1, need);
      }
    }
    for (const [eid, o] of this.sites) {
      if (seen.has(eid)) continue;
      this.group.remove(o.root);
      o.ghostMat.dispose();
      this.sites.delete(eid);
    }
  }

  private makeSite(def: BuildingDef, model: THREE.Group): SiteObj {
    const root = new THREE.Group();
    const ghostMat = new THREE.MeshBasicMaterial({
      color: CYAN,
      transparent: true,
      opacity: 0.3,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    BuildingsView.ghostify(model, ghostMat);
    root.add(model);
    const barW = 0.8 * def.footprint.w;
    const z = 0.5 * def.footprint.h - 0.12;
    const bg = flatBar(barW, 0x0b1a22, 0.7);
    bg.position.set(0, 0.03, z);
    const bar = flatBar(barW, 0x6dffd8, 1);
    bar.position.set(0, 0.035, z);
    root.add(bg, bar);
    const icons: SiteObj['icons'] = [];
    const n = def.buildCost.length;
    def.buildCost.forEach((cost, i) => {
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: itemIconTexture(cost.item), transparent: true, depthWrite: false }));
      sprite.scale.setScalar(0.26);
      sprite.position.set((i - (n - 1) / 2) * 0.28, 0.9, 0);
      root.add(sprite);
      icons.push({ item: cost.item, sprite });
    });
    this.group.add(root);
    return { root, model, ghostMat, bar, icons, status: null };
  }

  // ------------------------------------------------------------------ piles

  private chunkMat(item: string): THREE.MeshStandardMaterial {
    let m = this.chunkMats.get(item);
    if (!m) {
      m = new THREE.MeshStandardMaterial({ color: ITEM_COLORS[item] ?? '#9aa3ad', roughness: 0.6, metalness: 0.4 });
      this.chunkMats.set(item, m);
    }
    return m;
  }

  private updatePiles(): void {
    const w = this.game.sim.world;
    const pos = store(w, Position);
    const seen = new Set<number>();
    for (const eid of queryEntities(w, [Pile, Position])) {
      seen.add(eid);
      const box = getBox(w, eid, 'output');
      const items = box ? Object.entries(box.items).filter(([, q]) => q > 0) : [];
      const key = items.map(([i, q]) => `${i}:${q}`).join(',');
      let o = this.piles.get(eid);
      if (!o || o.key !== key) {
        if (o) this.group.remove(o.root);
        o = { root: this.makeHeap(eid, items), key };
        this.piles.set(eid, o);
        this.group.add(o.root);
      }
      o.root.position.set(pos.x[eid]!, 0, pos.y[eid]!);
    }
    for (const [eid, o] of this.piles) {
      if (seen.has(eid)) continue;
      this.group.remove(o.root);
      this.piles.delete(eid);
    }
  }

  private makeHeap(eid: number, items: [string, number][]): THREE.Group {
    const root = new THREE.Group();
    let n = 0;
    for (const [item, qty] of items) {
      const chunks = Math.min(6, qty);
      for (let k = 0; k < chunks; k++, n++) {
        const m = new THREE.Mesh(this.chunkGeo, this.chunkMat(item));
        const a = hash01(eid * 17 + n) * Math.PI * 2;
        const r = n === 0 ? 0 : 0.08 + 0.12 * hash01(eid * 5 + n);
        const layer = Math.floor(n / 6);
        m.position.set(Math.cos(a) * r, 0.05 + layer * 0.08, Math.sin(a) * r);
        m.rotation.set((hash01(n + 3) - 0.5) * 0.6, a, (hash01(n + 9) - 0.5) * 0.6);
        root.add(m);
      }
    }
    return root;
  }

  // ------------------------------------------------------------------ deconstruction marks

  private updateMarks(dt: number): void {
    const g = this.game;
    const c = g.construction;
    const targets = c.deconTargets();
    const key = `${g.station.grid.version}|${targets.map((t) => (t.kind === 'tile' ? `t${t.tile}` : `b${t.eid}`)).join(',')}`;
    if (key !== this.marksKey) {
      this.marksKey = key;
      const boxes: BoxSpec[] = [];
      for (const t of targets) {
        if (t.kind === 'building' && !hasComponent(g.sim.world, t.eid, Building)) continue;
        const fp = c.targetFootprint(t);
        if (fp) boxes.push(footprintBox(g, fp, MARK_RED, t.kind === 'building' ? t.eid : -1));
      }
      this.marks.set(boxes);
    }
    this.marks.update(dt);
  }
}
