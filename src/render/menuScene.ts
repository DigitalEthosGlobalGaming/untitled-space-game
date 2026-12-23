/**
 * The main menu's live view (T127): the planet to the right of the menu, broken-off pieces and
 * salvage drifting slowly past in front of it. Render only, no sim. Stops drawing while the tab is
 * hidden (requestAnimationFrame) and frees its GL context on dispose.
 */
import * as THREE from 'three';
import { loadBaseContent } from '../content';
import { bakeParts, loadModel, normalizedClone } from './assets';
import { Backdrop } from './backdrop';
import { RenderContext } from './renderContext';

const FOV = 38;
/** Debris field in view space: half width and height at depth 1, and the depth range. */
const FIELD = { x: 1.0, y: 0.5, near: 14, far: 110 };
/** Pieces in total, shared out over the debris models. */
const PIECES = 56;
/** Drift speed (world units / s) and the camera's slow sway (radians). */
const DRIFT = [0.25, 0.9] as const;
const SWAY = 0.018;

interface Piece {
  meshes: THREE.InstancedMesh[];
  index: number;
  x: number;
  y: number;
  depth: number;
  speed: number;
  spin: THREE.Vector3;
  rot: THREE.Euler;
}

export class MenuScene {
  readonly ctx: RenderContext;
  private readonly backdrop: Backdrop;
  private readonly camera = new THREE.PerspectiveCamera(FOV, 1, 0.5, 4000);
  /** Everything that drifts, in view space (x right, y up, -z ahead). */
  private readonly field = new THREE.Group();
  private readonly pieces: Piece[] = [];
  private readonly look = new THREE.Vector3();
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly one = new THREE.Vector3(1, 1, 1);
  private raf = 0;
  private last = 0;
  private t = 0;
  private disposed = false;

  constructor(container: HTMLElement) {
    this.ctx = new RenderContext(container, this.camera);
    this.backdrop = new Backdrop(this.ctx.scene);
    this.backdrop.sun.castShadow = false;
    this.ctx.scene.add(this.field);
    // Aim beside the planet, so it fills the right of the frame and the menu has dark sky.
    this.camera.position.set(0, 40, 0);
    this.look.copy(this.backdrop.planetPosition).sub(this.camera.position).normalize();
    const right = new THREE.Vector3().crossVectors(this.look, THREE.Object3D.DEFAULT_UP).normalize();
    this.look.addScaledVector(right, -0.24).normalize();
    this.aim();
    void this.loadDebris().catch((e: unknown) => console.warn('menu debris failed to load', e));
  }

  start(): void {
    const frame = (now: number): void => {
      this.raf = requestAnimationFrame(frame);
      const dt = this.last ? Math.min(0.1, (now - this.last) / 1000) : 0;
      this.last = now;
      this.update(dt);
      this.ctx.render(dt);
    };
    this.raf = requestAnimationFrame(frame);
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    for (const m of new Set(this.pieces.flatMap((p) => p.meshes))) {
      m.geometry.dispose();
      m.dispose();
    }
    this.ctx.dispose();
  }

  private async loadDebris(): Promise<void> {
    const defs = loadBaseContent().registry.debris.all().flatMap((d) => (d.models ?? []).map((path) => ({ path, size: d.radius * 2 })));
    // The same models the game needs, so this also warms its cache.
    const loaded = await Promise.all(defs.map(async (d) => ({ ...d, src: await loadModel(d.path) })));
    if (this.disposed) return;
    const kinds = loaded.filter((d) => d.src !== null);
    if (kinds.length === 0) return;
    const rand = (lo: number, hi: number): number => lo + Math.random() * (hi - lo);
    // Random start, so which models get the leftover pieces (or none, if there are more models than pieces) varies.
    const first = Math.floor(Math.random() * kinds.length);
    for (let k = 0; k < kinds.length; k++) {
      const per = Math.floor((PIECES + k) / kinds.length);
      if (per === 0) continue;
      const { src, size } = kinds[(first + k) % kinds.length];
      const parts = bakeParts(normalizedClone(src!, { size, anchor: 'middle' }));
      const meshes = parts.map(({ geometry, material }) => {
        const im = new THREE.InstancedMesh(geometry, material, per);
        im.frustumCulled = false;
        this.field.add(im);
        return im;
      });
      for (let index = 0; index < per; index++) {
        const depth = rand(FIELD.near, FIELD.far);
        this.pieces.push({
          meshes,
          index,
          depth,
          x: rand(-1, 1) * FIELD.x * depth,
          y: rand(-1, 1) * FIELD.y * depth,
          speed: rand(...DRIFT),
          spin: new THREE.Vector3(rand(-0.15, 0.15), rand(-0.15, 0.15), rand(-0.1, 0.1)),
          rot: new THREE.Euler(rand(0, 6), rand(0, 6), rand(0, 6)),
        });
      }
    }
  }

  private aim(): void {
    this.camera.lookAt(this.p.copy(this.camera.position).add(this.look));
    this.camera.rotateY(Math.sin(this.t * 0.05) * SWAY);
    this.camera.rotateX(Math.sin(this.t * 0.037) * SWAY * 0.6);
    this.camera.updateMatrixWorld();
  }

  private update(dt: number): void {
    this.t += dt;
    this.field.position.copy(this.camera.position);
    this.field.quaternion.copy(this.camera.quaternion);
    this.aim();
    this.backdrop.update(dt);
    this.backdrop.follow(this.camera);
    for (const p of this.pieces) {
      p.x += p.speed * dt;
      const edge = FIELD.x * Math.max(1, this.camera.aspect * 0.5) * p.depth;
      if (p.x > edge) p.x = -edge;
      p.rot.x += p.spin.x * dt;
      p.rot.y += p.spin.y * dt;
      p.rot.z += p.spin.z * dt;
      this.m.compose(this.p.set(p.x, p.y, -p.depth), this.q.setFromEuler(p.rot), this.one);
      for (const im of p.meshes) {
        im.setMatrixAt(p.index, this.m);
        im.instanceMatrix.needsUpdate = true;
      }
    }
  }
}
