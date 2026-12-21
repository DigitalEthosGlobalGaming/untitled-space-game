/**
 * Fixed-angle strategy camera: perspective, low FOV, pitched down, never rotates.
 * Pans (keys/edge/drag/stick) and zooms with frame-rate independent damping
 * (1 - exp(-rate*dt)); trauma-based shake is an additive offset on top of the follow.
 */
import * as THREE from 'three';

export interface CameraBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  readonly pitch = THREE.MathUtils.degToRad(55);
  minDistance = 16;
  maxDistance = 90;
  /** Damping rates (1/s). */
  followRate = 10;
  zoomRate = 9;
  /** Shake: trauma decays per second; offset ~ trauma^2. */
  trauma = 0;
  traumaDecay = 1.4;
  shakeStrength = 1;
  bounds: CameraBounds = { minX: -40, maxX: 40, minZ: -32, maxZ: 32 };

  private readonly focus = new THREE.Vector3();
  private readonly focusTarget = new THREE.Vector3();
  private distance = 36;
  private distanceTarget = 36;
  private shakeTime = 0;
  private readonly ray = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private readonly plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly tmp = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly up = new THREE.Vector3();

  constructor() {
    this.camera = new THREE.PerspectiveCamera(30, 1, 0.5, 3000);
    this.apply(new THREE.Vector3());
  }

  get zoomDistance(): number {
    return this.distance;
  }

  /** World units per screen pixel at the focus (approx.). */
  worldPerPixel(viewportHeight: number): number {
    return (2 * this.distance * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))) / viewportHeight;
  }

  /** Pan the target by a world-space delta on the play plane. */
  panBy(dx: number, dz: number): void {
    this.focusTarget.x += dx;
    this.focusTarget.z += dz;
    this.clamp();
  }

  /** Zoom by wheel steps (positive = out). */
  zoomBy(steps: number): void {
    this.distanceTarget = THREE.MathUtils.clamp(this.distanceTarget * Math.pow(1.12, steps), this.minDistance, this.maxDistance);
  }

  addTrauma(amount: number): void {
    this.trauma = Math.min(1, this.trauma + Math.max(0, amount));
  }

  update(dt: number): void {
    const kf = 1 - Math.exp(-this.followRate * dt);
    const kz = 1 - Math.exp(-this.zoomRate * dt);
    this.focus.lerp(this.focusTarget, kf);
    this.distance += (this.distanceTarget - this.distance) * kz;

    this.trauma = Math.max(0, this.trauma - this.traumaDecay * dt);
    this.shakeTime += dt;
    const shake = this.trauma * this.trauma * this.shakeStrength;
    const t = this.shakeTime * 30;
    const amp = 0.022 * this.distance * shake;
    this.tmp.set(
      amp * (0.6 * Math.sin(t * 1.7) + 0.4 * Math.sin(t * 3.1 + 1.3)),
      amp * (0.6 * Math.sin(t * 2.3 + 0.7) + 0.4 * Math.sin(t * 2.9 + 2.1)),
      0,
    );
    this.apply(this.tmp);
  }

  /** Intersect a screen point (client px) with the play plane y = 0. */
  screenToGround(px: number, py: number, w: number, h: number, out: THREE.Vector3): boolean {
    this.ndc.set((px / w) * 2 - 1, -(py / h) * 2 + 1);
    this.ray.setFromCamera(this.ndc, this.camera);
    return this.ray.ray.intersectPlane(this.plane, out) !== null;
  }

  private apply(shake: THREE.Vector3): void {
    const c = this.camera;
    c.position.set(
      this.focus.x,
      this.focus.y + Math.sin(this.pitch) * this.distance,
      this.focus.z + Math.cos(this.pitch) * this.distance,
    );
    c.rotation.set(-this.pitch, 0, 0, 'YXZ');
    c.updateMatrixWorld();
    if (shake.x !== 0 || shake.y !== 0) {
      this.right.setFromMatrixColumn(c.matrixWorld, 0);
      this.up.setFromMatrixColumn(c.matrixWorld, 1);
      c.position.addScaledVector(this.right, shake.x).addScaledVector(this.up, shake.y);
      c.updateMatrixWorld();
    }
  }

  private clamp(): void {
    const b = this.bounds;
    this.focusTarget.x = THREE.MathUtils.clamp(this.focusTarget.x, b.minX, b.maxX);
    this.focusTarget.z = THREE.MathUtils.clamp(this.focusTarget.z, b.minZ, b.maxZ);
  }
}
