/**
 * Built buildings other than the Core and collectors (crates, chargers, ...), blueprint ghosts,
 * item piles and deconstruction marks. Models come from each def's `model` render hint.
 *
 * - Buildings pop in and show their stored item (crates: the most-held item, nothing when empty).
 * - Unpowered buildings (collectors too): a floating "no power" badge, a pulsing red/amber
 *   outline and dimmed materials, refreshed a few times a second (NoPowerMarkers, pooled).
 * - Blueprints: translucent cyan ghost of the def, a progress bar, one icon per cost item
 *   (dim until delivered), amber tint while waiting for materials.
 * - Piles: a small heap of the items' own models, sized by quantity.
 * - Deconstruction marks: a pulsing red outline box over the whole target (building footprint or
 *   tile) until a drone removes it or it is unmarked.
 * - Walls, doors and airlocks (blueprints and the placement ghost) use the station's autotiling: a
 *   wall ghost is the same column + arm segments the built wall will be, and a door or airlock
 *   faces along its wall run. Neighbouring hull blueprints count as hull, so a planned run reads
 *   as one. An airlock ghost shows its two leaves and cycle light (StationView draws it built).
 * - Power placement preview (PowerPreview) while placing anything with a power radius.
 * - Surge cascade (T112, visual only): while StoryView says a surge is running (`setCascade`),
 *   buildings whose power state changes don't switch at once: shed buildings stutter and go dark
 *   one by one in shed order (lowest priority first), and on recovery they light back up in a
 *   sweep outward from the generator. The sim state is never touched; only what's shown lags.
 *
 * Perf (T60): built models, blueprint ghosts (except walls / doors), crate and progress bars and
 * pile chunks are instanced: one InstancedMesh per (def, model part), so a station of hundreds of
 * buildings is a few dozen draw calls. Unpowered buildings move to a dimmed copy of their def's
 * set; ghosts tint per instance (additive, so colour x opacity). Instances are written only when
 * something changes (pop-in, contents, progress, power); sim-derived data is re-read once per sim
 * tick (SimGate), not every frame. Icons and glows are static sprites (no per-frame matrices).
 */
import * as THREE from 'three';
import type { BuildingDef, ItemDef } from '../../content/types';
import type { Game } from '../../game/game';
import { Site } from '../../sim/construction/construction';
import type { SiteStatus } from '../../sim/drones/droneSystem';
import { Building, Position } from '../../sim/ecs/components';
import { hasComponent, queryEntitiesUnordered, store } from '../../sim/ecs/world';
import { capOf, count, getBox, total } from '../../sim/inventory/inventory';
import { Pile } from '../../sim/logistics/piles';
import { usesPower } from '../../sim/power/powerGrid';
import { bakeParts, loadModel, normalizedClone, placeholderRoot } from '../assets';
import { glowTexture } from '../effects/flashes';
import { HighlightBoxes, type BoxSpec } from '../effects/highlightBoxes';
import { dimOf, NoPowerMarkers, type NoPowerSpec } from '../effects/noPower';
import { footprintBox, setModelHeight } from '../footprints';
import { ITEM_COLORS, itemIconTexture } from '../itemIcons';
import { InstancedSet } from '../instancedSet';
import { SimGate } from '../simGate';
import type { InstancePart } from '../assets';
import {
  AIRLOCK,
  AIRLOCK_JAMB_MODEL,
  AIRLOCK_LEAF_MODEL,
  DOOR_JAMB_MODEL,
  DOOR_JAMB_OFFSET,
  DOOR_PANEL_MODEL,
  HULL_MODELS,
  WALL_THICKNESS,
  wallSegmentModel,
} from '../stationKit';
import { doorAlongZ, E, N, S, W, wallSegments } from '../wallAutotile';
import { isHullKind } from '../../sim/station/station';
import { TileKind } from '../../sim/grid/tileGrid';
import { hash01 } from './debrisView';
import { PowerPreview } from './powerPreview';

const FLOOR_Y = -0.3;
const CYAN = new THREE.Color(0x5fe3ff);
const AMBER = new THREE.Color(0xffb347);
const MARK_RED = new THREE.Color(1.6, 0.18, 0.12);
/** Blueprint no drone can reach. */
const BLOCKED_RED = new THREE.Color(1.0, 0.16, 0.12);
const STATUS_REFRESH = 0.25;
/** Surge cascade (T112): delay before the first building switches, seconds between each, the
 * stutter before each switch, and the longest a whole cascade may take (steps shrink to fit). */
const CASCADE_LEAD = 0.3;
const CASCADE_STEP = 0.22;
const CASCADE_STUTTER = 0.35;
const CASCADE_MAX_SPAN = 3.5;

/** Hull tiles drawn as their own (non-instanced) model: walls, doors, airlocks. */
const isHullTile = (t: string | undefined): boolean => t === 'wall' || t === 'door' || t === 'airlock';
/** Door-like hull tiles: they face along their wall run. */
const isDoorTile = (t: string | undefined): boolean => t === 'door' || t === 'airlock';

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
  def: BuildingDef;
  sets: DefSets;
  /** Drawn from the dimmed (unpowered) set. */
  dim: boolean;
  x: number;
  z: number;
  spawnT: number;
  /** Crates: stored item icon (static sprite) + fill bar (instanced). */
  icon: THREE.Sprite | null;
  iconItem: string;
  bar: boolean;
  fillFrac: number;
  glow: THREE.Sprite | null;
  /** Membership pass that last saw it. */
  seen: number;
}

/** One def's instanced model: built (normal / dimmed) and blueprint ghost variants. */
interface DefSets {
  parts: InstancePart[];
  normal: InstancedSet;
  dim: InstancedSet | null;
  ghost: InstancedSet | null;
}

interface SiteObj {
  def: BuildingDef;
  /** Static holder for the cost icons (and the wall / door ghost model). */
  root: THREE.Group;
  /** Wall / door ghost: its own model, re-oriented as neighbouring hull changes. Else instanced. */
  model: THREE.Group | null;
  ghostMat: THREE.MeshBasicMaterial | null;
  ghost: InstancedSet | null;
  x: number;
  z: number;
  /** Cached blueprint status (see DroneSystem.siteStatus). */
  status: SiteStatus | null;
  progress: number;
  icons: { item: string; sprite: THREE.Sprite }[];
  seen: number;
}

interface PileObj {
  key: string;
  x: number;
  z: number;
  chunks: number;
  /** What its chunks are drawn with. */
  sets: InstancedSet[];
  seen: number;
}

/** Largest extent of an item lying in a pile. */
const ITEM_SIZE = 0.24;
/** Chunk owner ids: pile eid * MAX_CHUNKS + chunk index. */
const MAX_CHUNKS = 64;

/** Flat bar unit geometry (1 wide, 0.09 deep, lying on the floor). */
function barGeometry(): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(1, 0.09);
  g.rotateX(-Math.PI / 2);
  return g;
}

/** Opaque bar material (fills are offset so they always win over their background). */
function barMaterial(color: number, front: boolean): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({ color, polygonOffset: front, polygonOffsetFactor: front ? -1 : 0, polygonOffsetUnits: front ? -2 : 0 });
}

/** A sprite that never moves on its own: matrices only change via `place`. */
function staticSprite(mat: THREE.SpriteMaterial, scale: number): THREE.Sprite {
  const s = new THREE.Sprite(mat);
  s.scale.setScalar(scale);
  s.matrixAutoUpdate = false;
  return s;
}

function place(o: THREE.Object3D, x: number, y: number, z: number): void {
  o.position.set(x, y, z);
  o.updateMatrix();
}

export class BuildingsView {
  readonly group = new THREE.Group();
  private readonly game: Game;
  private readonly models = new Map<string, THREE.Object3D>();
  private readonly loading = new Set<string>();
  private readonly buildings = new Map<number, BuildingObj>();
  /** Buildings still popping in (their instance matrix animates). */
  private readonly popping = new Set<number>();
  private readonly sites = new Map<number, SiteObj>();
  private readonly piles = new Map<number, PileObj>();
  private readonly defSets = new Map<string, DefSets>();
  /** Instanced model parts, bars and pile chunks (static unless an instance changes). */
  private readonly instances = new THREE.Group();
  private readonly ghostMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  private readonly crateBars: { bg: InstancedSet; fill: InstancedSet };
  private readonly siteBars: { bg: InstancedSet; fill: InstancedSet };
  private readonly chunks: InstancedSet;
  /** Pile items drawn as their own model, by item id. */
  private readonly itemSets = new Map<string, InstancedSet>();
  private readonly marks: HighlightBoxes;
  private readonly noPower: NoPowerMarkers;
  private noPowerKey = '';
  private powerT = 0;
  /** Generators about to surge (T99): their model flickers between lit and dimmed. */
  private flicker: number[] = [];
  /** Last poll's off state per building (from the power poll), restored when a flicker ends. */
  private offState = new Map<number, boolean>();
  /** The poll before that (swapped with offState each poll): spots power changes. */
  private prevOff = new Map<number, boolean>();
  /** Surge cascade (T112): on, the tripped generator (switches at once) and its position. */
  private cascadeOn = false;
  private cascadeGen = -1;
  private cascadeX = 0;
  private cascadeZ = 0;
  /** Buildings whose shown power state lags the sim (cascade): eid -> render time it catches up. */
  private readonly lag = new Map<number, number>();
  /** Latest catch-up time handed out (the next one queues after it). */
  private lagLast = 0;
  private readonly turnOff: number[] = [];
  private readonly turnOn: number[] = [];
  /** A lagging building caught up (StoryView: spark as it dies, pop as it lights). */
  onCascade: ((x: number, z: number, off: boolean) => void) | null = null;
  private marksKey = '';
  private time = 0;
  private statusT = 0;
  /** Membership pass counter (stale objects are the ones not seen this pass). */
  private pass = 0;
  /** Sim-derived data (membership, contents, progress) is re-read once per sim tick. */
  private readonly gate: SimGate;
  /** Chargers with a drone charging (refreshed with the gate). */
  private readonly charging = new Set<number>();
  private readonly power: PowerPreview;
  /** Set by `previewPlacement` this frame; the preview hides when nobody asked for it. */
  private previewAsked = false;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler();
  private readonly p = new THREE.Vector3();
  private readonly sc = new THREE.Vector3();
  private readonly col = new THREE.Color();

  constructor(scene: THREE.Scene, game: Game) {
    this.game = game;
    this.gate = new SimGate(() => game.sim);
    scene.add(this.group);
    // Static roots: their children update their own matrices; nothing forces the whole subtree.
    this.group.matrixAutoUpdate = false;
    this.instances.matrixAutoUpdate = false;
    this.group.add(this.instances);
    this.power = new PowerPreview(this.group, game);
    this.marks = new HighlightBoxes(this.group, 1024, { fill: 0.22, edge: 1, pulseSpeed: 5, pulseDepth: 0.35 });
    this.noPower = new NoPowerMarkers(this.group);
    const geo = barGeometry();
    const bars = (bg: number, fill: number) => ({
      bg: new InstancedSet(this.instances, [{ geometry: geo, material: barMaterial(bg, false) }], {}, 64),
      fill: new InstancedSet(this.instances, [{ geometry: geo, material: barMaterial(fill, true) }], {}, 64),
    });
    this.crateBars = bars(0x0b1a22, 0x5fe3ff);
    this.siteBars = bars(0x0b1a22, 0x6dffd8);
    const chunkMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, metalness: 0.4 });
    this.chunks = new InstancedSet(this.instances, [{ geometry: new THREE.BoxGeometry(0.16, 0.1, 0.12), material: chunkMat }], {}, 64);
  }

  /** Preload every building model so placement ghosts don't pop. */
  async load(): Promise<void> {
    const defs = this.game.sim.registry.buildings.all();
    await Promise.all([...defs.map((d) => this.ensureModel(d)), ...HULL_MODELS.map((p) => this.ensurePath(p)), ...this.game.sim.registry.items.all().map((d) => this.loadItem(d))]);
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

  /** An item's model, small enough to lie in a heap. Items without one stay plain chunks. */
  private async loadItem(def: ItemDef): Promise<void> {
    const src = def.model ? await loadModel(def.model) : null;
    if (!src) return;
    const parts = bakeParts(normalizedClone(src, { size: ITEM_SIZE, axis: 'max' }));
    this.itemSets.set(def.id, new InstancedSet(this.instances, parts, { castShadow: true, receiveShadow: true }));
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
    if (def.tile === 'door') return this.doorModel(false);
    if (def.tile === 'airlock') return this.doorModel(true);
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
    if (!this.hullReady()) return null;
    const out = new THREE.Group();
    this.fillWall(out, mask, material);
    return out;
  }

  /** Are all wall and door pieces loaded? Starts loading them if not. */
  private hullReady(): boolean {
    for (const p of HULL_MODELS) if (!this.models.has(p)) void this.ensurePath(p);
    return HULL_MODELS.every((p) => this.models.has(p));
  }

  /** Replace `out`'s children with the wall segments for `mask` (StationView's layout). */
  private fillWall(out: THREE.Group, mask: number, material?: THREE.Material): void {
    out.clear();
    for (const seg of wallSegments(mask, WALL_THICKNESS)) {
      const g = this.models.get(wallSegmentModel(seg.length))!.clone(true);
      g.position.set(seg.x, 0, seg.z);
      g.rotation.y = seg.alongZ ? Math.PI / 2 : 0;
      g.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        m.receiveShadow = true;
        if (material) m.material = material;
      });
      out.add(g);
    }
    out.userData.wallMask = mask;
  }

  /**
   * Hull neighbour mask of tile (tx, ty) as StationView computes it, also counting hull
   * blueprints (a planned run joins up like the finished one will).
   */
  private hullMask(tx: number, ty: number, wallsOnly = false): number {
    const grid = this.game.station.grid;
    const c = this.game.construction;
    const hull = (x: number, y: number) => {
      if (!grid.inBounds(x, y)) return false;
      const i = grid.index(x, y);
      if (wallsOnly ? grid.kinds[i] === TileKind.Wall : isHullKind(grid.kinds[i])) return true;
      const site = c.siteAt(i);
      if (site < 0) return false;
      const tile = c.siteDef(site).tile;
      return wallsOnly ? tile === 'wall' : isHullTile(tile);
    };
    return (hull(tx, ty - 1) ? N : 0) | (hull(tx + 1, ty) ? E : 0) | (hull(tx, ty + 1) ? S : 0) | (hull(tx - 1, ty) ? W : 0);
  }

  /**
   * Fit a wall / door model (from `modelFor`) to tile (tx, ty): wall segments from the hull
   * mask, a door turned along its run. Other defs are left alone. Keeps the model's material.
   */
  orient(obj: THREE.Object3D, def: BuildingDef, tx: number, ty: number): void {
    if (!isHullTile(def.tile)) return;
    const mask = this.hullMask(tx, ty);
    if (isDoorTile(def.tile)) {
      const alongZ = doorAlongZ(mask, this.hullMask(tx, ty, true));
      obj.rotation.y = alongZ ? Math.PI / 2 : 0;
      return;
    }
    if (obj.userData.wallMask === mask || !this.hullReady() || !(obj instanceof THREE.Group)) return;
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
   * blueprint ghosts and the placement preview; null while loading. An airlock gets two thinner
   * leaves (inner / outer) and its cycle light.
   */
  private doorModel(airlock: boolean): THREE.Group | null {
    if (!this.hullReady()) return null;
    const out = new THREE.Group();
    const put = (path: string, x: number, z = 0) => {
      const o = this.models.get(path)!.clone(true);
      o.position.set(x, 0, z);
      out.add(o);
    };
    for (const side of [-DOOR_JAMB_OFFSET, DOOR_JAMB_OFFSET]) put(airlock ? AIRLOCK_JAMB_MODEL : DOOR_JAMB_MODEL, side);
    if (airlock) {
      for (const side of [-1, 1]) put(AIRLOCK_LEAF_MODEL, 0, side * AIRLOCK.offset);
      const light = new THREE.Mesh(new THREE.SphereGeometry(0.06, 10, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 1.2, 0.2) }));
      light.position.y = AIRLOCK.lightY - (FLOOR_Y + 0.3);
      out.add(light);
    } else put(DOOR_PANEL_MODEL, 0);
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

  /** Built buildings drawn (changes when one is added or removed). */
  get instanceCount(): number {
    return this.buildings.size;
  }

  update(dt: number): void {
    this.time += dt;
    if (!this.previewAsked) this.power.hide();
    this.previewAsked = false;
    this.power.update(dt);
    const refresh = this.gate.poll(dt);
    if (refresh) this.refreshCharging();
    this.updateBuildings(dt, refresh);
    this.updateSites(dt, refresh);
    if (refresh) this.updatePiles();
    this.updateMarks(dt, refresh);
    this.updateNoPower(dt);
    this.updateFlicker();
  }

  /** Generators that should flicker this frame (StoryView: surge warnings). */
  setFlicker(eids: readonly number[]): void {
    if (eids.length === 0 && this.flicker.length === 0) return;
    for (const eid of this.flicker) {
      if (eids.includes(eid)) continue;
      const o = this.buildings.get(eid);
      if (o) this.setDim(eid, o, this.offState.get(eid) ?? false);
    }
    this.flicker.length = 0;
    for (const eid of eids) this.flicker.push(eid);
  }

  /**
   * Surge cascade (T112, StoryView each frame): while on, power changes show staggered (see the
   * header). `gen` (the tripped generator) always switches at once.
   */
  setCascade(on: boolean, gen = -1, x = 0, z = 0): void {
    this.cascadeOn = on;
    this.cascadeGen = gen;
    this.cascadeX = x;
    this.cascadeZ = z;
  }

  private updateFlicker(): void {
    for (const eid of this.flicker) {
      const o = this.buildings.get(eid);
      if (!o) continue;
      // Irregular stutter: mostly lit, dropping out in short bursts.
      const n = Math.sin(this.time * 23 + eid) + Math.sin(this.time * 37.3 + eid * 1.7) * 0.8;
      this.setDim(eid, o, n > 0.9);
    }
    if (this.lag.size > 0) this.lag.forEach(this.stepLag);
  }

  /** One lagging building (Map.forEach callback, bound once: no per-frame closures). */
  private readonly stepLag = (at: number, eid: number): void => {
    const o = this.buildings.get(eid);
    if (!o) {
      this.lag.delete(eid);
      return;
    }
    const off = this.offState.get(eid) ?? false;
    const t = at - this.time;
    if (t <= 0) {
      this.lag.delete(eid);
      if (!this.flicker.includes(eid)) this.setDim(eid, o, off);
      this.powerT = 0; // badges catch up next frame
      this.onCascade?.(o.x, o.z, off);
      return;
    }
    if (this.flicker.includes(eid)) return;
    if (t < CASCADE_STUTTER) {
      // Stutter between the old and new state, landing on the new one.
      const n = Math.sin(this.time * 41 + eid * 2.3) + Math.sin(this.time * 67.7 + eid) * 0.7;
      this.setDim(eid, o, n > 0.2 ? off : !off);
    } else this.setDim(eid, o, !off);
  };

  /** Shed order (first shed first): lowest player priority, then the newest building. */
  private readonly byShed = (a: number, b: number): number => this.game.power.priority(a) - this.game.power.priority(b) || b - a;

  /** Power-up sweep: nearest the tripped generator first. */
  private readonly byDistance = (a: number, b: number): number => this.distTo(a) - this.distTo(b) || a - b;

  private distTo(eid: number): number {
    const o = this.buildings.get(eid);
    return o ? (o.x - this.cascadeX) ** 2 + (o.z - this.cascadeZ) ** 2 : Infinity;
  }

  /** Queue the buildings that just changed state (cascade): each shows its old state a while. */
  private scheduleLag(list: number[]): void {
    if (list.length === 0) return;
    const step = Math.min(CASCADE_STEP, CASCADE_MAX_SPAN / list.length);
    let at = Math.max(this.time + CASCADE_LEAD, this.lagLast + step);
    for (const eid of list) {
      this.lag.set(eid, at);
      this.lagLast = at;
      at += step;
    }
    list.length = 0;
  }

  // ------------------------------------------------------------------ instanced models

  /** The def's instanced model sets, or null while its model loads (walls / doors: never). */
  private setsFor(def: BuildingDef): DefSets | null {
    let s = this.defSets.get(def.id);
    if (s) return s;
    if (isHullTile(def.tile)) return null;
    const model = this.modelFor(def);
    if (!model) return null;
    // Bake with the model's own offset (tiles sit at floor height) into the def's local space.
    const holder = new THREE.Group();
    holder.add(model);
    const parts = bakeParts(holder);
    const cast = !def.tile;
    s = { parts, normal: new InstancedSet(this.instances, parts, { castShadow: cast, receiveShadow: true }), dim: null, ghost: null };
    this.defSets.set(def.id, s);
    return s;
  }

  private dimSet(s: DefSets, def: BuildingDef): InstancedSet {
    s.dim ??= new InstancedSet(this.instances, s.parts, { castShadow: !def.tile, receiveShadow: true, material: dimOf });
    return s.dim;
  }

  private ghostSet(s: DefSets): InstancedSet {
    s.ghost ??= new InstancedSet(this.instances, s.parts, { material: () => this.ghostMat });
    return s.ghost;
  }

  /**
   * Shader warm-up: create every def's instanced variants and keep them in the scene graph while
   * empty, so `renderer.compile` builds their programs up front (on), then hide them again (off).
   */
  setWarm(on: boolean): void {
    for (const def of this.game.sim.registry.buildings.all()) {
      if (def.id === 'core' || def.behaviours.includes('tractor_beam')) continue;
      const s = this.setsFor(def);
      if (!s) continue;
      if (!def.tile) this.dimSet(s, def);
      this.ghostSet(s);
    }
    for (const s of this.defSets.values()) for (const set of [s.normal, s.dim, s.ghost]) if (set) set.warm = on;
    for (const set of [this.crateBars.bg, this.crateBars.fill, this.siteBars.bg, this.siteBars.fill, this.chunks, ...this.itemSets.values()]) set.warm = on;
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
    const prev = this.offState;
    this.offState = this.prevOff;
    this.prevOff = prev;
    this.offState.clear();
    for (const eid of g.power.buildings()) {
      if (eid === g.coreEid || !hasComponent(w, eid, Building)) continue;
      const def = g.sim.registry.buildings.at(b.def[eid]!);
      if (!usesPower(def)) continue;
      // A surge-tripped generator (T99) is dark while out.
      const off = def.behaviours.includes('tractor_beam') ? !g.collectorPowered(eid) : g.power.status(eid) !== 'powered' || g.power.isOutage(eid);
      this.offState.set(eid, off);
      const o = this.buildings.get(eid);
      // Surge cascade (T112): a change shows later (or, flipped back before its turn, not at all).
      const was = prev.get(eid);
      let lagging = this.lag.has(eid);
      if (was !== undefined && was !== off) {
        if (lagging) {
          this.lag.delete(eid);
          lagging = false;
        } else if (this.cascadeOn && o && eid !== this.cascadeGen) {
          (off ? this.turnOff : this.turnOn).push(eid);
          lagging = true;
        }
      }
      if (lagging ? !off : off) bad.push(eid);
      if (o && !lagging && !this.flicker.includes(eid)) this.setDim(eid, o, off);
    }
    if (this.turnOff.length > 0 || this.turnOn.length > 0) {
      this.turnOff.sort(this.byShed);
      this.turnOn.sort(this.byDistance);
      this.scheduleLag(this.turnOff);
      this.scheduleLag(this.turnOn);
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

  /** Move a building between its def's normal and dimmed instance sets. */
  private setDim(eid: number, o: BuildingObj, on: boolean): void {
    if (o.dim === on) return;
    const from = this.modelSet(o);
    o.dim = on;
    const to = this.modelSet(o);
    if (!from.getMatrix(eid, this.m)) this.buildingMatrix(o);
    from.remove(eid);
    to.add(eid, this.m);
  }

  private modelSet(o: BuildingObj): InstancedSet {
    return o.dim ? this.dimSet(o.sets, o.def) : o.sets.normal;
  }

  // ------------------------------------------------------------------ buildings

  /** Chargers with a drone charging on them: one pass over the drones (not one per charger). */
  private refreshCharging(): void {
    const d = this.game.drones;
    this.charging.clear();
    for (const eid of d.drones()) {
      const t = d.mind(eid)?.task;
      if (t?.kind === 'recharge' && t.phase === 'charge') this.charging.add(t.charger);
    }
  }

  /** Into `this.m`: the building's model instance (position + pop-in scale). */
  private buildingMatrix(o: BuildingObj): THREE.Matrix4 {
    const k = Math.max(0.001, easeOutBack(o.spawnT));
    return this.m.compose(this.p.set(o.x, 0, o.z), this.q.identity(), this.sc.set(k, k, k));
  }

  private updateBuildings(dt: number, refresh: boolean): void {
    // Pop-in: only new buildings touch their instance each frame.
    for (const eid of this.popping) {
      const o = this.buildings.get(eid);
      if (!o) {
        this.popping.delete(eid);
        continue;
      }
      o.spawnT = Math.min(1, o.spawnT + dt / 0.4);
      this.modelSet(o).setMatrix(eid, this.buildingMatrix(o));
      if (o.spawnT >= 1) this.popping.delete(eid);
    }
    // Charger glow pulse (one material write per visible glow).
    const pulse = 1.2 + 0.4 * Math.sin(this.time * 5);
    for (const eid of this.charging) {
      const glow = this.buildings.get(eid)?.glow;
      if (glow?.visible) (glow.material as THREE.SpriteMaterial).color.setRGB(0.25, pulse, 0.5);
    }
    if (!refresh) return;

    const g = this.game;
    const w = g.sim.world;
    const b = store(w, Building);
    const pos = store(w, Position);
    const pass = ++this.pass;
    for (const eid of queryEntitiesUnordered(w, [Building, Position])) {
      if (eid === g.coreEid) continue;
      const def = g.sim.registry.buildings.at(b.def[eid]!);
      if (def.behaviours.includes('tractor_beam')) continue; // StationView draws collectors
      let o = this.buildings.get(eid);
      if (o && o.def !== def) {
        this.removeBuilding(eid, o); // entity id reused by another def
        o = undefined;
      }
      if (!o) {
        const sets = this.setsFor(def);
        if (!sets) continue;
        o = this.makeBuilding(eid, def, sets, pos.x[eid]!, pos.y[eid]!);
        this.buildings.set(eid, o);
        this.popping.add(eid);
      }
      o.seen = pass;

      // Crates: stored item icon + fill bar.
      const box = o.icon ? getBox(w, eid, 'storage') : undefined;
      if (box && o.icon) {
        // Show what's inside (the most-held item), not the filter; nothing when empty.
        const item = mostHeld(box.items);
        o.icon.visible = item !== '';
        const mat = o.icon.material as THREE.SpriteMaterial;
        if (item && item !== o.iconItem) {
          mat.map = itemIconTexture(item);
          mat.needsUpdate = true;
          o.iconItem = item;
        }
        const held = total(box.items);
        mat.opacity = held > 0 ? 1 : 0.4;
        const frac = Math.min(1, held / Math.max(1, box.capacity ?? 1));
        if (frac !== o.fillFrac) {
          o.fillFrac = frac;
          this.crateBars.fill.setMatrix(eid, this.crateFillMatrix(o));
        }
      }

      // Green glow on chargers that are charging (unpowered warnings: updateNoPower).
      if (o.glow) o.glow.visible = this.charging.has(eid);
    }
    for (const [eid, o] of this.buildings) if (o.seen !== pass) this.removeBuilding(eid, o);
  }

  private crateFillMatrix(o: BuildingObj): THREE.Matrix4 {
    const { w, h } = o.def.footprint;
    const width = 0.7 * w;
    const frac = Math.max(0.001, o.fillFrac);
    return this.m.compose(this.p.set(o.x - 0.35 * (1 - frac) * w, 0.025, o.z + 0.5 * h + 0.1), this.q.identity(), this.sc.set(width * frac, 1, 1));
  }

  private makeBuilding(eid: number, def: BuildingDef, sets: DefSets, x: number, z: number): BuildingObj {
    const o: BuildingObj = { def, sets, dim: false, x, z, spawnT: 0, icon: null, iconItem: '', bar: false, fillFrac: 0, glow: null, seen: 0 };
    sets.normal.add(eid, this.buildingMatrix(o));
    const top = 0.95 * Math.max(def.footprint.w, def.footprint.h);
    if (def.behaviours.includes('storage')) {
      o.icon = staticSprite(new THREE.SpriteMaterial({ transparent: true, depthWrite: false }), 0.42);
      place(o.icon, x, top + 0.3, z);
      o.icon.visible = false;
      this.group.add(o.icon);
      o.bar = true;
      const { w, h } = def.footprint;
      this.crateBars.bg.add(eid, this.m.compose(this.p.set(x, 0.02, z + 0.5 * h + 0.1), this.q.identity(), this.sc.set(0.7 * w, 1, 1)));
      this.crateBars.fill.add(eid, this.crateFillMatrix(o));
    }
    if (def.tags.includes('charger')) {
      o.glow = staticSprite(
        new THREE.SpriteMaterial({ map: glowTexture(), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }),
        1.6,
      );
      place(o.glow, x, 0.3, z);
      o.glow.visible = false;
      this.group.add(o.glow);
    }
    return o;
  }

  private removeBuilding(eid: number, o: BuildingObj): void {
    o.sets.normal.remove(eid);
    o.sets.dim?.remove(eid);
    if (o.bar) {
      this.crateBars.bg.remove(eid);
      this.crateBars.fill.remove(eid);
    }
    for (const s of [o.icon, o.glow]) {
      if (!s) continue;
      this.group.remove(s);
      s.material.dispose();
    }
    this.buildings.delete(eid);
    this.popping.delete(eid);
  }

  // ------------------------------------------------------------------ blueprints

  private updateSites(dt: number, refresh: boolean): void {
    const g = this.game;
    this.statusT -= dt;
    const refreshStatus = this.statusT <= 0;
    if (refreshStatus) this.statusT = STATUS_REFRESH;
    const c = g.construction;
    const w = g.sim.world;
    if (refresh) {
      const s = store(w, Site);
      const pos = store(w, Position);
      const pass = ++this.pass;
      for (const eid of queryEntitiesUnordered(w, [Site])) {
        const def = c.siteDef(eid);
        let o = this.sites.get(eid);
        if (o && o.def !== def) {
          this.removeSite(eid, o);
          o = undefined;
        }
        if (!o) {
          const made = this.makeSite(eid, def, pos.x[eid]!, pos.y[eid]!);
          if (!made) continue;
          this.sites.set(eid, (o = made));
        }
        o.seen = pass;
        if (o.model) {
          const fp = c.siteFootprint(eid);
          this.orient(o.model, def, fp.x, fp.y);
        }
        const input = getBox(w, eid, 'input');
        const progress = Math.min(1, s.progress[eid]! / c.buildTime(eid));
        if (progress !== o.progress) {
          o.progress = progress;
          this.siteBars.fill.setMatrix(eid, this.siteFillMatrix(o));
        }
        for (const ic of o.icons) {
          const need = input ? capOf(input, ic.item) : 0;
          const got = input ? count(input, ic.item) : 0;
          (ic.sprite.material as THREE.SpriteMaterial).opacity = need > 0 && got >= need ? 1 : 0.25 + (0.5 * got) / Math.max(1, need);
        }
      }
      for (const [eid, o] of this.sites) if (o.seen !== pass) this.removeSite(eid, o);
    }
    // Status (reachability is a flood query): refreshed a few times a second, not per frame.
    // Ghost tint + shimmer every frame (one instance colour each).
    for (const [eid, o] of this.sites) {
      if (refreshStatus || o.status === null) o.status = g.drones.siteStatus(eid);
      const col = this.col.copy(o.status === 'building' ? CYAN : o.status === 'unreachable' ? BLOCKED_RED : AMBER);
      const opacity = 0.22 + 0.25 * o.progress + 0.06 * Math.sin(this.time * 3 + eid);
      if (o.ghostMat) {
        o.ghostMat.color.copy(col);
        o.ghostMat.opacity = opacity;
      } else o.ghost?.setColor(eid, col.multiplyScalar(opacity)); // additive: colour x alpha
    }
  }

  private siteFillMatrix(o: SiteObj): THREE.Matrix4 {
    const { w, h } = o.def.footprint;
    const p = o.progress;
    const k = p > 0 ? p : 0; // zero scale hides an unstarted bar
    return this.m.compose(this.p.set(o.x - 0.4 * (1 - p) * w, 0.035, o.z + 0.5 * h - 0.12), this.q.identity(), this.sc.set(0.8 * w * k, k > 0 ? 1 : 0, 1));
  }

  private makeSite(eid: number, def: BuildingDef, x: number, z: number): SiteObj | null {
    let model: THREE.Group | null = null;
    let ghostMat: THREE.MeshBasicMaterial | null = null;
    let ghost: InstancedSet | null = null;
    if (isHullTile(def.tile)) {
      model = this.modelFor(def);
      if (!model) return null;
      ghostMat = new THREE.MeshBasicMaterial({ color: CYAN, transparent: true, opacity: 0.3, depthWrite: false, blending: THREE.AdditiveBlending });
      BuildingsView.ghostify(model, ghostMat);
    } else {
      const sets = this.setsFor(def);
      if (!sets) return null;
      ghost = this.ghostSet(sets);
      ghost.add(eid, this.m.makeTranslation(x, 0, z), this.col.copy(CYAN).multiplyScalar(0.3));
    }
    const root = new THREE.Group();
    root.matrixAutoUpdate = false;
    place(root, x, 0, z);
    if (model) root.add(model);
    const o: SiteObj = { def, root, model, ghostMat, ghost, x, z, status: null, progress: 0, icons: [], seen: 0 };
    const { w, h } = def.footprint;
    this.siteBars.bg.add(eid, this.m.compose(this.p.set(x, 0.03, z + 0.5 * h - 0.12), this.q.identity(), this.sc.set(0.8 * w, 1, 1)));
    this.siteBars.fill.add(eid, this.siteFillMatrix(o));
    const n = def.buildCost.length;
    def.buildCost.forEach((cost, i) => {
      const sprite = staticSprite(new THREE.SpriteMaterial({ map: itemIconTexture(cost.item), transparent: true, depthWrite: false }), 0.26);
      place(sprite, (i - (n - 1) / 2) * 0.28, 0.9, 0);
      root.add(sprite);
      o.icons.push({ item: cost.item, sprite });
    });
    this.group.add(root);
    return o;
  }

  private removeSite(eid: number, o: SiteObj): void {
    this.group.remove(o.root);
    o.ghostMat?.dispose();
    o.ghost?.remove(eid);
    for (const ic of o.icons) ic.sprite.material.dispose();
    this.siteBars.bg.remove(eid);
    this.siteBars.fill.remove(eid);
    this.sites.delete(eid);
  }

  // ------------------------------------------------------------------ piles

  private updatePiles(): void {
    const w = this.game.sim.world;
    const pos = store(w, Position);
    const pass = ++this.pass;
    for (const eid of queryEntitiesUnordered(w, [Pile, Position])) {
      const box = getBox(w, eid, 'output');
      let key = '';
      if (box) for (const item in box.items) if (box.items[item]! > 0) key += `${item}:${box.items[item]},`;
      const x = pos.x[eid]!;
      const z = pos.y[eid]!;
      let o = this.piles.get(eid);
      if (!o || o.key !== key || o.x !== x || o.z !== z) {
        if (o) this.removeChunks(eid, o);
        o = { key, x, z, chunks: 0, sets: [], seen: 0 };
        this.piles.set(eid, o);
        if (box) this.makeHeap(eid, o, box.items);
      }
      o.seen = pass;
    }
    for (const [eid, o] of this.piles) {
      if (o.seen === pass) continue;
      this.removeChunks(eid, o);
      this.piles.delete(eid);
    }
  }

  private removeChunks(eid: number, o: PileObj): void {
    for (let n = 0; n < o.chunks; n++) for (const set of o.sets) set.remove(eid * MAX_CHUNKS + n);
    o.sets.length = 0;
    o.chunks = 0;
  }

  /** A small heap of items (one instance each; plain coloured chunks for those without a model), sized by quantity. */
  private makeHeap(eid: number, o: PileObj, items: Readonly<Record<string, number>>): void {
    let n = 0;
    for (const item in items) {
      const qty = items[item]!;
      if (qty <= 0) continue;
      const set = this.itemSets.get(item) ?? this.chunks;
      const color = this.col.set(set === this.chunks ? (ITEM_COLORS[item] ?? '#9aa3ad') : '#ffffff');
      if (!o.sets.includes(set)) o.sets.push(set);
      const chunks = Math.min(6, qty);
      for (let k = 0; k < chunks && n < MAX_CHUNKS; k++, n++) {
        // One in the middle, five round it, then the next layer on top, turned a little.
        const layer = Math.floor(n / 6);
        const a = ((n % 6) / 5) * Math.PI * 2 + layer * 0.6 + hash01(eid * 17 + n) * 0.7;
        const r = n % 6 === 0 ? 0 : 0.2 + 0.05 * hash01(eid * 5 + n) - layer * 0.03;
        this.p.set(o.x + Math.cos(a) * r, layer * 0.1 + (set === this.chunks ? 0.05 : 0), o.z + Math.sin(a) * r);
        this.q.setFromEuler(this.e.set((hash01(n + 3) - 0.5) * 0.25, a * 2, (hash01(n + 9) - 0.5) * 0.25));
        set.add(eid * MAX_CHUNKS + n, this.m.compose(this.p, this.q, this.sc.set(1, 1, 1)), color);
      }
    }
    o.chunks = n;
  }

  // ------------------------------------------------------------------ deconstruction marks

  private updateMarks(dt: number, refresh: boolean): void {
    const g = this.game;
    if (refresh) {
      const c = g.construction;
      const targets = c.deconTargets();
      let key = `${g.station.grid.version}|`;
      for (const t of targets) key += t.kind === 'tile' ? `t${t.tile},` : `b${t.eid},`;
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
    }
    this.marks.update(dt);
  }
}
