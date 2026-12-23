/**
 * Station rendering from the tile grid: floor tiles, hull walls (autotiled from a 4-neighbour
 * mask: runs, corners, tees and crosses share one height and thickness), doors (two low side
 * jambs + a panel that slides open; nothing over the opening, so a door reads as one from above), the Core (the AI's body), and tractor-array buildings.
 *
 * Floors, walls and doors are instanced (one InstancedMesh per model part), rebuilt only when
 * the structure changes. Only damaged or flashing walls and moving doors are touched per frame.
 *
 * Airlocks (T103) look apart from doors: rounded, deeper jambs, two thinner leaves with a porthole (inner and outer)
 * that never open together, and a cycle light over the opening: amber, pulsing, while a drone
 * waits inside (`game.breach.airlockWait`), green when ready. The sim never opens an airlock; the
 * leaf on a passing drone's side slides open for it, and both stay shut while it cycles.
 */
import * as THREE from 'three';
import type { Game } from '../../game/game';
import { Building, Position } from '../../sim/ecs/components';
import { queryEntitiesUnordered, store } from '../../sim/ecs/world';
import { MAX_INTEGRITY, TileKind, type TileGrid } from '../../sim/grid/tileGrid';
import { getBox, total } from '../../sim/inventory/inventory';
import { isHullKind } from '../../sim/station/station';
import { bakeParts, loadModel, normalizedClone, placeholderRoot } from '../assets';
import { EYE_Y } from '../coreLooks';
import { glowTexture } from '../effects/flashes';
import { setDimmed } from '../effects/noPower';
import { InstancedPiece, unitParts } from '../instancedPiece';
import {
  AIRLOCK,
  AIRLOCK_JAMB_MODEL,
  AIRLOCK_LEAF_MODEL,
  COLLECTOR,
  DOOR_JAMB_MODEL,
  DOOR_JAMB_OFFSET,
  DOOR_PANEL_MODEL,
  DOOR_SLIDE,
  DOOR_SPEED,
  FLOOR_MODEL,
  FLOOR_THICKNESS,
  HULL_MODELS,
  TONES,
  WALL_THICKNESS,
  wallSegmentModel,
} from '../stationKit';
import { floorPanelMaterial } from '../surfaceShaders';
import { CoreGrowth } from './coreGrowth';
import { doorAlongZ, E, N, S, W, wallSegments } from '../wallAutotile';

const CORE_MODEL = 'models/buildings/core.glb';
/** Every hull piece is built at its real size. */
const ONE = new THREE.Vector3(1, 1, 1);

/** Floor top sits at y = 0 (the play plane). */
const FLOOR_Y = -0.3;
const UP = new THREE.Vector3(0, 1, 0);

interface WallRef {
  piece: InstancedPiece;
  index: number;
  tone: THREE.Color;
}

interface DoorView {
  tile: number;
  x: number;
  z: number;
  alongZ: boolean;
  panel: number;
  /** 0 closed .. 1 open (animated). */
  open: number;
  shown: number;
  airlock: boolean;
  /** Airlocks: the second (outer) leaf, its open state, and the cycle light (else -1 / null). */
  panel2: number;
  open2: number;
  shown2: number;
  light: THREE.Sprite | null;
  /** Seconds a drone still waits inside (polled). */
  wait: number;
}

interface ArrayView {
  root: THREE.Group;
  /** Base and arm (dimmed together). */
  model: THREE.Group;
  /** The part that turns to the target. */
  arm: THREE.Object3D;
  lightMat: THREE.MeshStandardMaterial;
  spawnT: number;
  yaw: number;
  /** Where the idle sweep is, and its speed factor, eased 0..1 (0 when unpowered or the hold is full). */
  phase: number;
  spin: number;
  /** Update pass that last saw it. */
  seen: number;
}

/** Idle arm sweep (rad/s of its cycle), how fast the arm turns to where it should point, and how fast the sweep eases up / down (1/s). */
const ARRAY_SPIN = 0.7;
const ARRAY_TURN = { target: 10, idle: 2.5 };
const ARRAY_SPIN_EASE = 1.5;

const easeOutBack = (t: number) => {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
};

export class StationView {
  readonly group = new THREE.Group();
  readonly core = new THREE.Group();
  /** Core "eye" world position (beam origin). */
  readonly coreEye = new THREE.Vector3();

  private readonly tiles = new THREE.Group();
  /** Wall tile -> its instances (column + arms, or one run). */
  private readonly walls = new Map<number, WallRef[]>();
  private doors: DoorView[] = [];
  private damaged: number[] = [];
  private readonly flash = new Map<number, number>();
  private seenVersion = -1;
  private floorPiece: InstancedPiece | null = null;
  /** Wall and door pieces by model path (HULL_MODELS); empty until loaded. */
  private readonly hull = new Map<string, InstancedPiece>();
  /** Airlock cycle lights (one sprite each, pooled across rebuilds). */
  private readonly lockLights: THREE.Sprite[] = [];
  private lockLightsUsed = 0;
  private airlockT = 0;
  /** Interpolated drone positions (set by the renderer): doors open for nearby drones. */
  dronePoses: ReadonlyMap<number, { x: number; z: number }> | null = null;
  private readonly droneTiles = new Set<number>();
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly c = new THREE.Color();
  private readonly c2 = new THREE.Color();
  private readonly c3 = new THREE.Color();
  private readonly arrays = new Map<number, ArrayView>();
  private models: Record<string, THREE.Object3D> = {};
  private builtGrid: TileGrid | null = null;
  private builtVersion = -1;
  private readonly game: Game;
  private time = 0;
  private arrayPass = 0;

  // Core parts.
  private readonly coreBody = new THREE.Group();
  /** Parts the station level adds (T125). */
  private readonly growth = new CoreGrowth();
  private readonly eye: THREE.Mesh;
  private readonly eyeMat: THREE.MeshStandardMaterial;
  private readonly rings: THREE.Mesh[] = [];
  private readonly coreLight: THREE.PointLight;
  private squashT = 1;
  private eyePulse = 0;
  private dim = 0;

  constructor(scene: THREE.Scene, game: Game) {
    this.game = game;
    scene.add(this.group);
    this.group.add(this.tiles, this.core);
    // Static roots (children that move update themselves; this keeps the rest from being forced).
    this.group.matrixAutoUpdate = false;
    this.tiles.matrixAutoUpdate = false;

    this.eyeMat = new THREE.MeshStandardMaterial({
      color: 0x0b1820,
      emissive: new THREE.Color(0.35, 0.95, 1.0),
      emissiveIntensity: 3.2,
      roughness: 0.3,
    });
    this.eye = new THREE.Mesh(new THREE.IcosahedronGeometry(0.38, 2), this.eyeMat);
    this.eye.position.y = EYE_Y;
    const ringMat = new THREE.MeshStandardMaterial({
      color: 0x0a0f14,
      emissive: new THREE.Color(0.3, 0.85, 1.0),
      emissiveIntensity: 1.8,
    });
    for (let i = 0; i < 2; i++) {
      const r = new THREE.Mesh(new THREE.TorusGeometry(0.62 + i * 0.16, 0.025, 8, 64), ringMat);
      r.position.y = EYE_Y;
      this.rings.push(r);
    }
    this.coreLight = new THREE.PointLight(0x55d8ff, 6, 9, 1.6);
    this.coreLight.position.y = EYE_Y + 0.05;
    this.coreBody.add(this.growth.group);
    this.core.add(this.growth.halo, this.coreBody, this.eye, ...this.rings, this.coreLight);
  }

  async load(): Promise<void> {
    const paths = [...HULL_MODELS, FLOOR_MODEL, CORE_MODEL, COLLECTOR.base, COLLECTOR.arm];
    const entries = await Promise.all(paths.map(async (p) => [p, (await loadModel(p)) ?? placeholderRoot()] as const));
    this.models = Object.fromEntries(entries);

    // The Core's pedestal; the glowing eye floats above it.
    this.coreBody.add(normalizedClone(this.models[CORE_MODEL]!, { size: 1.96 }));
    this.coreBody.traverse((o) => {
      o.castShadow = true;
      o.receiveShadow = true;
    });
    await this.growth.load();

    this.floorPiece = new InstancedPiece(this.tiles, unitParts(this.models[FLOOR_MODEL]!), { receiveShadow: true, material: floorPanelMaterial });
    for (const p of HULL_MODELS) this.hull.set(p, new InstancedPiece(this.tiles, bakeParts(this.models[p]!), { castShadow: true, receiveShadow: true }));
    this.builtVersion = -1;
  }

  /** Wall integrity flash (hull hit). */
  flashWall(tile: number): void {
    if (this.walls.has(tile)) this.flash.set(tile, 1);
  }

  /** Squash-and-stretch the Core (capture). */
  squashCore(strength = 1): void {
    this.squashT = Math.min(this.squashT, 1 - Math.min(1, strength));
    this.eyePulse = Math.min(1.5, this.eyePulse + strength);
  }

  setPausedDim(paused: boolean): void {
    this.dim = paused ? 1 : 0;
  }

  /** Current interpolation-free yaw for each collector's arm toward its target. */
  update(dt: number, targetOf: (eid: number) => THREE.Vector3 | null): void {
    this.time += dt;
    const grid = this.game.station.grid;
    if (grid !== this.builtGrid || grid.structureVersion !== this.builtVersion) this.rebuild(grid);

    this.updateWalls(dt, grid);
    this.updateDoors(dt, grid);

    // Core: position, idle motion, squash recovery.
    const g = this.game;
    this.core.position.set(g.coreX, FLOOR_Y + 0.3, g.coreZ);
    this.squashT = Math.min(1, this.squashT + dt / 0.35);
    const k = easeOutBack(this.squashT);
    const sq = 1 - k; // 1 -> 0
    this.coreBody.scale.set(1 + 0.14 * sq, 1 - 0.2 * sq, 1 + 0.14 * sq);
    this.eyePulse = Math.max(0, this.eyePulse - dt * 2.2);
    const bob = Math.sin(this.time * 1.6) * 0.06;
    this.eye.position.y = EYE_Y + bob - 0.25 * sq;
    const eyeScale = 1 + 0.35 * this.eyePulse;
    this.eye.scale.setScalar(eyeScale);
    const dimK = 1 - 0.6 * this.dim;
    this.eyeMat.emissiveIntensity = (3.0 + 4 * this.eyePulse + 0.4 * Math.sin(this.time * 2.3)) * dimK;
    this.coreLight.intensity = (6 + 10 * this.eyePulse) * dimK;
    this.rings[0].rotation.set(Math.PI / 2 + Math.sin(this.time * 0.7) * 0.35, this.time * 0.9, 0);
    this.rings[1].rotation.set(Math.PI / 2 + Math.cos(this.time * 0.5) * 0.5, -this.time * 0.6, 0.4);
    for (const r of this.rings) r.position.y = this.eye.position.y;
    if (this.growth.update(dt, g.progress.level, this.eye.position.y, dimK)) this.squashCore(1);
    this.core.updateMatrixWorld();
    this.eye.getWorldPosition(this.coreEye);

    this.updateArrays(dt, targetOf);
  }

  /** The emitter in a collector's claw, in world space (beam origin). */
  arrayTip(eid: number, out: THREE.Vector3): boolean {
    const a = this.arrays.get(eid);
    if (!a) return false;
    a.arm.updateWorldMatrix(true, false);
    a.arm.localToWorld(out.set(...COLLECTOR.tip));
    return true;
  }

  /** The collector's hold is full (read-only: no box yet = empty). */
  private holdFull(eid: number): boolean {
    const box = getBox(this.game.sim.world, eid, 'output');
    if (!box) return false;
    return total(box.items) >= (box.capacity ?? this.game.config.collectorStorage);
  }

  private updateArrays(dt: number, targetOf: (eid: number) => THREE.Vector3 | null): void {
    const w = this.game.sim.world;
    const b = store(w, Building);
    const pos = store(w, Position);
    const pass = ++this.arrayPass;
    for (const eid of queryEntitiesUnordered(w, [Building, Position])) {
      if (eid === this.game.coreEid) continue;
      const def = this.game.sim.registry.buildings.at(b.def[eid]!);
      if (!def.behaviours.includes('tractor_beam')) continue;
      let a = this.arrays.get(eid);
      if (!a) {
        const root = new THREE.Group();
        const model = new THREE.Group();
        const arm = (this.models[COLLECTOR.arm] ?? placeholderRoot()).clone(true);
        arm.position.set(...COLLECTOR.pivot);
        model.add((this.models[COLLECTOR.base] ?? placeholderRoot()).clone(true), arm);
        model.traverse((o) => {
          o.castShadow = true;
          o.receiveShadow = true;
        });
        const lightMat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: new THREE.Color(0.3, 1, 0.8), emissiveIntensity: 4 });
        const light = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 8), lightMat);
        light.position.set(-0.28, 0.08, -0.22);
        root.add(model, light);
        this.group.add(root);
        a = { root, model, arm, lightMat, spawnT: 0, yaw: COLLECTOR.rest, phase: eid, spin: 1, seen: 0 };
        this.arrays.set(eid, a);
        a.root.position.set(pos.x[eid]!, 0, pos.y[eid]!);
      }
      a.seen = pass;
      if (a.spawnT < 1) {
        a.spawnT = Math.min(1, a.spawnT + dt / 0.45);
        a.root.scale.setScalar(Math.max(0.001, easeOutBack(a.spawnT)));
      }
      // Power light: green when powered, steady amber when the hold is full, blinking red when
      // unpowered. The idle arm sweeps over its bin only while it can collect; otherwise it eases to a stop.
      const powered = this.game.collectorPowered(eid);
      const full = this.holdFull(eid);
      setDimmed(a.model, !powered); // badge + outline: BuildingsView (NoPowerMarkers)
      if (!powered) a.lightMat.emissive.setRGB(Math.sin(this.time * 2 * Math.PI) > 0 ? 1.6 : 0.15, 0.08, 0.05);
      else if (full) a.lightMat.emissive.setRGB(1.4, 0.75, 0.1);
      else a.lightMat.emissive.setRGB(0.3, 1, 0.8);
      const active = powered && !full;
      a.spin += ((active ? 1 : 0) - a.spin) * (1 - Math.exp(-ARRAY_SPIN_EASE * dt));
      const t = active ? targetOf(eid) : null;
      a.phase += ARRAY_SPIN * a.spin * dt;
      const want = t
        ? Math.atan2(t.x - a.root.position.x - COLLECTOR.pivot[0], t.z - a.root.position.z - COLLECTOR.pivot[2])
        : COLLECTOR.rest + COLLECTOR.sweep * Math.sin(a.phase);
      let d = want - a.yaw;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      // Unpowered (or full), the arm stops where it is.
      if (t || a.spin > 0.01) a.yaw += d * (1 - Math.exp(-(t ? ARRAY_TURN.target : ARRAY_TURN.idle * a.spin) * dt));
      a.arm.rotation.y = a.yaw;
    }
    for (const [eid, a] of this.arrays) {
      if (a.seen === pass) continue;
      this.group.remove(a.root);
      this.arrays.delete(eid);
    }
  }

  private rebuild(grid: TileGrid): void {
    this.builtGrid = grid;
    this.builtVersion = grid.structureVersion;
    this.seenVersion = -1;
    if (!this.floorPiece) return;
    const st = this.game.station;
    this.floorPiece.reset();
    for (const p of this.hull.values()) p.reset();
    this.walls.clear();
    this.doors = [];
    this.damaged = [];
    this.lockLightsUsed = 0;
    for (const l of this.lockLights) l.visible = false;
    const hull = (x: number, y: number) => grid.inBounds(x, y) && isHullKind(grid.kinds[grid.index(x, y)]);
    const vac = (x: number, y: number) => !grid.inBounds(x, y) || grid.kinds[grid.index(x, y)] === TileKind.Vacuum;
    const m = this.m;
    const floorTone = this.c.setRGB(...TONES.floor).clone();
    const wallTone = new THREE.Color(...TONES.wall);
    // Under walls and doors, floors stop at the wall's outer face on sides facing vacuum. Airlocks are
    // deeper than the wall and keep their whole tile.
    const trim = (1 - WALL_THICKNESS) / 2;
    for (let i = 0; i < grid.size; i++) {
      const k = grid.kinds[i];
      if (k === TileKind.Vacuum) continue;
      const tx = grid.xOf(i);
      const ty = grid.yOf(i);
      const x = st.tileCenterX(tx);
      const z = st.tileCenterZ(ty);
      let x0 = -0.5;
      let x1 = 0.5;
      let z0 = -0.5;
      let z1 = 0.5;
      // A door facing space acts as an airlock (T113) and looks like one.
      const airlock = k === TileKind.Airlock || (k === TileKind.Door && this.game.breach.actsAsAirlock(i));
      if (isHullKind(k) && !airlock) {
        if (vac(tx - 1, ty)) x0 += trim;
        if (vac(tx + 1, ty)) x1 -= trim;
        if (vac(tx, ty - 1)) z0 += trim;
        if (vac(tx, ty + 1)) z1 -= trim;
      }
      this.q.identity();
      m.compose(this.p.set(x + (x0 + x1) / 2, -FLOOR_THICKNESS, z + (z0 + z1) / 2), this.q, this.s.set(x1 - x0, FLOOR_THICKNESS, z1 - z0));
      this.floorPiece.push(m, floorTone);
      if (!isHullKind(k)) continue;

      const mask = (hull(tx, ty - 1) ? N : 0) | (hull(tx + 1, ty) ? E : 0) | (hull(tx, ty + 1) ? S : 0) | (hull(tx - 1, ty) ? W : 0);
      if (k !== TileKind.Wall) {
        const wall = (wx: number, wy: number) => grid.inBounds(wx, wy) && grid.kinds[grid.index(wx, wy)] === TileKind.Wall;
        const walls = (wall(tx, ty - 1) ? N : 0) | (wall(tx + 1, ty) ? E : 0) | (wall(tx, ty + 1) ? S : 0) | (wall(tx - 1, ty) ? W : 0);
        const alongZ = doorAlongZ(mask, walls);
        this.q.setFromAxisAngle(UP, alongZ ? Math.PI / 2 : 0);
        // Two jambs at the ends of the run; the panel (placed by updateDoors) sits between them.
        const jambs = this.hull.get(airlock ? AIRLOCK_JAMB_MODEL : DOOR_JAMB_MODEL)!;
        for (const side of [-DOOR_JAMB_OFFSET, DOOR_JAMB_OFFSET]) jambs.push(m.compose(this.p.set(x + (alongZ ? 0 : side), 0, z + (alongZ ? side : 0)), this.q, ONE));
        const panels = this.hull.get(airlock ? AIRLOCK_LEAF_MODEL : DOOR_PANEL_MODEL)!;
        m.compose(this.p.set(x, 0, z), this.q, ONE);
        const panel = panels.push(m);
        const panel2 = airlock ? panels.push(m) : -1;
        const light = airlock ? this.lockLight(x, z) : null;
        this.doors.push({ tile: i, x, z, alongZ, panel, open: grid.doorOpen[i] ? 1 : 0, airlock, shown: -1, panel2, open2: 0, shown2: -1, light, wait: 0 });
        continue;
      }
      const segs = wallSegments(mask, WALL_THICKNESS);
      const refs: WallRef[] = [];
      for (const seg of segs) {
        const piece = this.hull.get(wallSegmentModel(seg.length, seg.alongZ ? ty : tx))!;
        const tone = wallTone;
        this.q.setFromAxisAngle(UP, seg.alongZ ? Math.PI / 2 : 0);
        m.compose(this.p.set(x + seg.x, 0, z + seg.z), this.q, ONE);
        refs.push({ piece, index: piece.push(m, tone), tone });
      }
      this.walls.set(i, refs);
    }
    this.floorPiece.commit();
    for (const p of this.hull.values()) p.commit();
  }

  /** Integrity tint + hit flash, only for walls that are damaged or flashing. */
  private updateWalls(dt: number, grid: TileGrid): void {
    if (grid.version !== this.seenVersion) {
      this.seenVersion = grid.version;
      const was = new Set(this.damaged);
      this.damaged = [];
      for (const tile of this.walls.keys()) {
        const max = MAX_INTEGRITY[grid.kinds[tile] as TileKind] || 1;
        if (grid.integrity[tile] < max) this.damaged.push(tile);
        else if (was.has(tile)) this.tintWall(tile, 1, 0);
      }
    }
    for (const [tile, f] of this.flash) {
      const nf = Math.max(0, f - dt * 3.5);
      if (nf <= 0) this.flash.delete(tile);
      else this.flash.set(tile, nf);
      if (!this.damaged.includes(tile)) this.tintWall(tile, this.health(grid, tile), nf);
    }
    for (const tile of this.damaged) this.tintWall(tile, this.health(grid, tile), this.flash.get(tile) ?? 0);
  }

  private health(grid: TileGrid, tile: number): number {
    const max = MAX_INTEGRITY[grid.kinds[tile] as TileKind] || 1;
    return Math.max(0, Math.min(1, grid.integrity[tile] / max));
  }

  private tintWall(tile: number, health: number, flash: number): void {
    const refs = this.walls.get(tile);
    if (!refs) return;
    const pulse = (1 - health) * 0.35 * (0.6 + 0.4 * Math.sin(this.time * 6 + tile));
    for (const r of refs) {
      this.c.copy(r.tone).multiply(this.c2.setRGB(1, 0.55 + 0.45 * health, 0.45 + 0.55 * health));
      this.c.r += flash * 2.5 + pulse;
      this.c.g += flash * 0.9 + pulse * 0.3;
      this.c.b += flash * 0.2;
      r.piece.setColor(r.index, this.c);
    }
  }

  /** A cycle light sprite over an airlock (from the pool). */
  private lockLight(x: number, z: number): THREE.Sprite {
    let s = this.lockLights[this.lockLightsUsed];
    if (!s) {
      s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
      s.scale.setScalar(AIRLOCK.lightSize);
      this.lockLights.push(s);
      this.group.add(s);
    }
    this.lockLightsUsed++;
    s.visible = true;
    s.position.set(x, AIRLOCK.lightY, z);
    return s;
  }

  /**
   * Airlock leaves + cycle light. Leaf 1 is on the -perpendicular side, leaf 2 on the +side. A
   * leaf opens for a drone approaching on its side (or leaving that way after the cycle); both
   * stay shut while a drone waits inside.
   */
  private updateAirlock(d: DoorView, dt: number): void {
    const poses = this.dronePoses;
    let want1 = false;
    let want2 = false;
    if (d.wait <= 0 && poses)
      for (const p of poses.values()) {
        const along = d.alongZ ? p.z - d.z : p.x - d.x;
        const perp = d.alongZ ? p.x - d.x : p.z - d.z;
        if (Math.abs(along) > 0.9 || Math.abs(perp) > 1.6 || Math.abs(perp) < 0.08) continue;
        if (perp < 0) want1 = true;
        else want2 = true;
      }
    const step = dt * DOOR_SPEED;
    d.open += Math.sign((want1 ? 1 : 0) - d.open) * Math.min(Math.abs((want1 ? 1 : 0) - d.open), step);
    d.open2 += Math.sign((want2 ? 1 : 0) - d.open2) * Math.min(Math.abs((want2 ? 1 : 0) - d.open2), step);
    if (d.open !== d.shown) {
      d.shown = d.open;
      this.placeLeaf(d, d.panel, d.open, -1);
    }
    if (d.open2 !== d.shown2) {
      d.shown2 = d.open2;
      this.placeLeaf(d, d.panel2, d.open2, 1);
    }
    if (d.light) {
      const mat = d.light.material as THREE.SpriteMaterial;
      if (d.wait > 0) {
        const k = 0.55 + 0.45 * Math.sin(this.time * 9);
        const c = TONES.airlockCycling;
        mat.color.setRGB(c[0] * k, c[1] * k, c[2] * k);
        d.light.scale.setScalar(AIRLOCK.lightSize * (1 + 0.25 * k));
      } else {
        const c = TONES.airlockReady;
        mat.color.setRGB(c[0], c[1], c[2]);
        d.light.scale.setScalar(AIRLOCK.lightSize);
      }
    }
  }

  /** One airlock leaf at its offset from the wall line, slid `open` (0..1) along the run. */
  private placeLeaf(d: DoorView, index: number, open: number, side: number): void {
    const k = open * open * (3 - 2 * open);
    const off = k * DOOR_SLIDE * (side < 0 ? 1 : -1);
    const perp = side * AIRLOCK.offset;
    this.q.setFromAxisAngle(UP, d.alongZ ? Math.PI / 2 : 0);
    this.m.compose(
      this.p.set(d.x + (d.alongZ ? perp : off), 0, d.z + (d.alongZ ? -off : perp)),
      this.q,
      ONE,
    );
    const leaves = this.hull.get(AIRLOCK_LEAF_MODEL)!;
    leaves.setMatrix(index, this.m);
    const tc = TONES.doorClosed;
    const closed = this.c3.setRGB(tc[0], tc[1], tc[2]);
    this.c.setRGB(...TONES.doorOpen);
    leaves.setColor(index, closed.lerp(this.c, k));
  }

  /** Door panels slide open while the door is open or a drone is on / next to it. */
  private updateDoors(dt: number, grid: TileGrid): void {
    if (this.doors.length === 0) return;
    // Airlock cycle state: polled ~10 times a second (it scans the drones).
    this.airlockT -= dt;
    const pollLocks = this.airlockT <= 0;
    if (pollLocks) this.airlockT = 0.1;
    // Doors start / stop acting as airlocks as rooms around them seal or open (T113): redraw.
    if (pollLocks)
      for (const d of this.doors)
        if (grid.kinds[d.tile] === TileKind.Door && this.game.breach.actsAsAirlock(d.tile) !== d.airlock) {
          this.builtVersion = -1;
          break;
        }
    for (const d of this.doors) {
      if (!d.airlock) continue;
      if (pollLocks) d.wait = this.game.breach.airlockWait(d.tile);
      this.updateAirlock(d, dt);
    }
    const near = this.droneTiles;
    near.clear();
    const st = this.game.station;
    for (const p of this.dronePoses?.values() ?? []) {
      const tx = st.worldToTileX(p.x);
      const ty = st.worldToTileY(p.z);
      if (grid.inBounds(tx, ty)) near.add(grid.index(tx, ty));
    }
    const w = grid.width;
    const closed = this.c3;
    for (const d of this.doors) {
      if (d.airlock) continue;
      const t = d.tile;
      const x = t % w;
      let want = grid.doorOpen[t] === 1;
      if (!want && near.size > 0)
        for (let dy = -1; dy <= 1 && !want; dy++)
          for (let dx = -1; dx <= 1 && !want; dx++) {
            if (x + dx < 0 || x + dx >= w) continue;
            if (near.has(t + dy * w + dx)) want = true;
          }
      const target = want ? 1 : 0;
      d.open += Math.sign(target - d.open) * Math.min(Math.abs(target - d.open), dt * DOOR_SPEED);
      if (d.open === d.shown) continue;
      d.shown = d.open;
      const k = d.open * d.open * (3 - 2 * d.open);
      const off = k * DOOR_SLIDE;
      this.q.setFromAxisAngle(UP, d.alongZ ? Math.PI / 2 : 0);
      this.m.compose(
        this.p.set(d.x + (d.alongZ ? 0 : off), 0, d.z - (d.alongZ ? off : 0)),
        this.q,
        ONE,
      );
      const panels = this.hull.get(DOOR_PANEL_MODEL)!;
      panels.setMatrix(d.panel, this.m);
      const tc = TONES.doorClosed;
      closed.setRGB(tc[0], tc[1], tc[2]);
      this.c.setRGB(...TONES.doorOpen);
      panels.setColor(d.panel, closed.lerp(this.c, k));
    }
  }
}
