/**
 * Station rendering from the tile grid: floor tiles, hull walls (straight/corner/door picked
 * from neighbours), the Core (the AI's body), and tractor-array buildings. Rebuilt when the
 * structure changes; wall integrity tints walls and hull hits flash them.
 */
import * as THREE from 'three';
import type { Game } from '../../game/game';
import { Building, Position } from '../../sim/ecs/components';
import { queryEntities, store } from '../../sim/ecs/world';
import { MAX_INTEGRITY, TileKind, type TileGrid } from '../../sim/grid/tileGrid';
import { isHullKind } from '../../sim/station/station';
import { loadModel, normalizedClone, placeholderRoot } from '../assets';

const STATION = 'kenney/space-station-kit/models';
const SPACE = 'kenney/space-kit/models';

/** Floor top sits at y = 0 (the play plane). */
const FLOOR_Y = -0.3;

interface WallView {
  obj: THREE.Object3D;
  mats: THREE.MeshStandardMaterial[];
  flash: number;
}

interface ArrayView {
  root: THREE.Group;
  dish: THREE.Object3D;
  spawnT: number;
  yaw: number;
}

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
  private readonly walls = new Map<number, WallView>();
  private readonly arrays = new Map<number, ArrayView>();
  private models: Record<string, THREE.Object3D> = {};
  private builtGrid: TileGrid | null = null;
  private builtVersion = -1;
  private readonly game: Game;
  private time = 0;

  // Core parts.
  private readonly coreBody = new THREE.Group();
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

    this.eyeMat = new THREE.MeshStandardMaterial({
      color: 0x0b1820,
      emissive: new THREE.Color(0.35, 0.95, 1.0),
      emissiveIntensity: 3.2,
      roughness: 0.3,
    });
    this.eye = new THREE.Mesh(new THREE.IcosahedronGeometry(0.38, 2), this.eyeMat);
    this.eye.position.y = 2.05;
    const ringMat = new THREE.MeshStandardMaterial({
      color: 0x0a0f14,
      emissive: new THREE.Color(0.3, 0.85, 1.0),
      emissiveIntensity: 1.8,
    });
    for (let i = 0; i < 2; i++) {
      const r = new THREE.Mesh(new THREE.TorusGeometry(0.62 + i * 0.16, 0.025, 8, 64), ringMat);
      r.position.y = 2.05;
      this.rings.push(r);
    }
    this.coreLight = new THREE.PointLight(0x55d8ff, 6, 9, 1.6);
    this.coreLight.position.y = 2.1;
    this.core.add(this.coreBody, this.eye, ...this.rings, this.coreLight);
  }

  async load(): Promise<void> {
    const paths: Record<string, string> = {
      floor: `${STATION}/floor.glb`,
      wall: `${STATION}/wall.glb`,
      corner: `${STATION}/wall-corner.glb`,
      door: `${STATION}/wall-door.glb`,
      coreBase: `${SPACE}/structure_detailed.glb`,
      coreMachine: `${SPACE}/machine_generatorLarge.glb`,
      dish: `${SPACE}/satelliteDish.glb`,
    };
    const entries = await Promise.all(
      Object.entries(paths).map(async ([k, p]) => [k, (await loadModel(p)) ?? placeholderRoot()] as const),
    );
    this.models = Object.fromEntries(entries);

    // The Core body: a 2x2 frame with the generator inside; the glowing eye floats above.
    const base = normalizedClone(this.models.coreBase, { size: 2, stretch: [1, 0.85, 1] });
    const machine = normalizedClone(this.models.coreMachine, { size: 1.3 });
    machine.position.y = 0.02;
    this.coreBody.add(base, machine);
    this.builtVersion = -1;
  }

  /** Wall integrity flash (hull hit). */
  flashWall(tile: number): void {
    const w = this.walls.get(tile);
    if (w) w.flash = 1;
  }

  /** Squash-and-stretch the Core (capture). */
  squashCore(strength = 1): void {
    this.squashT = Math.min(this.squashT, 1 - Math.min(1, strength));
    this.eyePulse = Math.min(1.5, this.eyePulse + strength);
  }

  setPausedDim(paused: boolean): void {
    this.dim = paused ? 1 : 0;
  }

  /** Current interpolation-free yaw for each array's dish toward its target. */
  update(dt: number, targetOf: (eid: number) => THREE.Vector3 | null): void {
    this.time += dt;
    const grid = this.game.station.grid;
    if (grid !== this.builtGrid || grid.structureVersion !== this.builtVersion) this.rebuild(grid);

    // Wall integrity tint + hit flash.
    for (const [tile, w] of this.walls) {
      const max = MAX_INTEGRITY[grid.kinds[tile] as TileKind] || 1;
      const health = Math.max(0, Math.min(1, grid.integrity[tile] / max));
      w.flash = Math.max(0, w.flash - dt * 3.5);
      for (const m of w.mats) {
        m.color.setRGB(1, 0.55 + 0.45 * health, 0.45 + 0.55 * health);
        m.emissive.setRGB(1.0, 0.35, 0.08);
        m.emissiveIntensity = w.flash * 2.5 + (1 - health) * 0.25 * (0.6 + 0.4 * Math.sin(this.time * 6 + tile));
      }
    }

    // Core: position, idle motion, squash recovery.
    const g = this.game;
    this.core.position.set(g.coreX, FLOOR_Y + 0.3, g.coreZ);
    this.squashT = Math.min(1, this.squashT + dt / 0.35);
    const k = easeOutBack(this.squashT);
    const sq = 1 - k; // 1 -> 0
    this.coreBody.scale.set(1 + 0.14 * sq, 1 - 0.2 * sq, 1 + 0.14 * sq);
    this.eyePulse = Math.max(0, this.eyePulse - dt * 2.2);
    const bob = Math.sin(this.time * 1.6) * 0.06;
    this.eye.position.y = 2.05 + bob - 0.25 * sq;
    const eyeScale = 1 + 0.35 * this.eyePulse;
    this.eye.scale.setScalar(eyeScale);
    const dimK = 1 - 0.6 * this.dim;
    this.eyeMat.emissiveIntensity = (3.0 + 4 * this.eyePulse + 0.4 * Math.sin(this.time * 2.3)) * dimK;
    this.coreLight.intensity = (6 + 10 * this.eyePulse) * dimK;
    this.rings[0].rotation.set(Math.PI / 2 + Math.sin(this.time * 0.7) * 0.35, this.time * 0.9, 0);
    this.rings[1].rotation.set(Math.PI / 2 + Math.cos(this.time * 0.5) * 0.5, -this.time * 0.6, 0.4);
    for (const r of this.rings) r.position.y = this.eye.position.y;
    this.core.updateMatrixWorld();
    this.eye.getWorldPosition(this.coreEye);

    this.updateArrays(dt, targetOf);
  }

  /** Dish tip world position for an array building (beam origin). */
  arrayTip(eid: number, out: THREE.Vector3): boolean {
    const a = this.arrays.get(eid);
    if (!a) return false;
    out.set(0, 0.75, 0);
    a.root.localToWorld(out);
    return true;
  }

  private updateArrays(dt: number, targetOf: (eid: number) => THREE.Vector3 | null): void {
    const w = this.game.sim.world;
    const b = store(w, Building);
    const pos = store(w, Position);
    const seen = new Set<number>();
    for (const eid of queryEntities(w, [Building, Position])) {
      if (eid === this.game.coreEid) continue;
      const def = this.game.sim.registry.buildings.at(b.def[eid]!);
      if (!def.behaviours.includes('tractor_beam')) continue;
      seen.add(eid);
      let a = this.arrays.get(eid);
      if (!a) {
        const root = new THREE.Group();
        const dish = normalizedClone(this.models.dish ?? placeholderRoot(), { size: 0.95 });
        const pad = new THREE.Mesh(
          new THREE.CylinderGeometry(0.42, 0.48, 0.12, 16),
          new THREE.MeshStandardMaterial({ color: 0x30363d, metalness: 0.6, roughness: 0.5 }),
        );
        pad.position.y = -0.06;
        const light = new THREE.Mesh(
          new THREE.SphereGeometry(0.06, 8, 8),
          new THREE.MeshStandardMaterial({ color: 0x000000, emissive: new THREE.Color(0.3, 1, 0.8), emissiveIntensity: 4 }),
        );
        light.position.set(0.32, 0.05, 0.32);
        root.add(pad, dish, light);
        this.group.add(root);
        a = { root, dish, spawnT: 0, yaw: 0 };
        this.arrays.set(eid, a);
      }
      a.spawnT = Math.min(1, a.spawnT + dt / 0.45);
      a.root.scale.setScalar(Math.max(0.001, easeOutBack(a.spawnT)));
      a.root.position.set(pos.x[eid]!, 0, pos.y[eid]!);
      const t = targetOf(eid);
      const idle = this.time * 0.4 + eid;
      const want = t ? Math.atan2(t.x - a.root.position.x, t.z - a.root.position.z) : idle;
      let d = want - a.yaw;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      a.yaw += d * (1 - Math.exp(-(t ? 10 : 1) * dt));
      a.dish.rotation.y = a.yaw;
    }
    for (const [eid, a] of this.arrays) {
      if (seen.has(eid)) continue;
      this.group.remove(a.root);
      this.arrays.delete(eid);
    }
  }

  private rebuild(grid: TileGrid): void {
    this.builtGrid = grid;
    this.builtVersion = grid.structureVersion;
    this.tiles.clear();
    this.walls.clear();
    if (!this.models.floor) return;
    const st = this.game.station;
    const hull = (x: number, y: number) => grid.inBounds(x, y) && isHullKind(grid.kinds[grid.index(x, y)]);
    for (let i = 0; i < grid.size; i++) {
      const k = grid.kinds[i];
      if (k === TileKind.Vacuum) continue;
      const tx = grid.xOf(i);
      const ty = grid.yOf(i);
      const x = st.tileCenterX(tx);
      const z = st.tileCenterZ(ty);
      const floor = normalizedClone(this.models.floor, { size: 1 });
      floor.position.set(x, FLOOR_Y, z);
      this.tiles.add(floor);
      if (!isHullKind(k)) continue;

      const n = hull(tx, ty - 1);
      const s = hull(tx, ty + 1);
      const e = hull(tx + 1, ty);
      const w = hull(tx - 1, ty);
      const horiz = e || w;
      const vert = n || s;
      let obj: THREE.Object3D;
      if (k !== TileKind.Wall) {
        obj = normalizedClone(this.models.door, { size: 1, stretch: [1, 1, 2.6] });
        obj.rotation.y = horiz ? 0 : Math.PI / 2;
      } else if (horiz && vert) {
        obj = normalizedClone(this.models.corner, { size: 1 });
      } else {
        obj = normalizedClone(this.models.wall, { size: 1, stretch: [1, 1, 2.6] });
        obj.rotation.y = horiz || !vert ? 0 : Math.PI / 2;
      }
      obj.position.set(x, FLOOR_Y + 0.3, z);
      // Per-wall materials so integrity tint / hit flash are independent.
      const mats: THREE.MeshStandardMaterial[] = [];
      obj.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        const src = (Array.isArray(m.material) ? m.material[0] : m.material) as THREE.MeshStandardMaterial;
        const mat = src.clone();
        m.material = mat;
        mats.push(mat);
      });
      this.tiles.add(obj);
      this.walls.set(i, { obj, mats, flash: 0 });
    }
  }
}
