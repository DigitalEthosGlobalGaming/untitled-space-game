/**
 * The "ears": the camera's view centre on the play plane (y = 0). World sounds are attenuated by
 * their distance from it and panned by their screen x.
 */
import * as THREE from 'three';

export interface ListenerSample {
  /** Distance from the view centre on the play plane, world units. */
  dist: number;
  /** About half the visible ground extent at the current zoom. */
  viewRadius: number;
  /** Screen x in NDC (-1 left .. 1 right). */
  ndcX: number;
}

export class CameraListener {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly centre = new THREE.Vector3();
  private readonly pos = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();
  private readonly tmp = new THREE.Vector3();
  private viewRadius = 20;

  constructor(camera: THREE.PerspectiveCamera) {
    this.camera = camera;
  }

  /** Recompute the view centre (once per frame). */
  update(): void {
    const c = this.camera;
    c.getWorldPosition(this.pos);
    c.getWorldDirection(this.dir);
    const t = this.dir.y < -1e-4 ? -this.pos.y / this.dir.y : 30;
    this.centre.copy(this.pos).addScaledVector(this.dir, t);
    const halfH = t * Math.tan(THREE.MathUtils.degToRad(c.fov / 2));
    this.viewRadius = halfH * (1 + Math.max(1, c.aspect)) * 0.5;
  }

  locate(x: number, z: number): ListenerSample {
    const dist = Math.hypot(x - this.centre.x, z - this.centre.z);
    const p = this.tmp.set(x, 0, z).project(this.camera);
    return { dist, viewRadius: this.viewRadius, ndcX: p.x };
  }
}
