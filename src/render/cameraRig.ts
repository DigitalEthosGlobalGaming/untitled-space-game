/**
 * Strategy camera: perspective, low FOV, fixed pitch, orbiting the view centre (yaw). Pans
 * (keys/edge/drag/stick, relative to the view direction), zooms and rotates (90° steps or free
 * drag) with frame-rate independent damping (1 - exp(-rate*dt)); trauma-based shake is an
 * additive offset on top of the follow. Yaw is view state only: the sim never sees it.
 *
 * Public API for other render code: `yaw` (current, radians; 0 = looking towards -z),
 * `yawTarget`, `rotateStep`, `rotateBy`, `snapRotation`, `resetRotation`, `panView`.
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
  rotateRate = 10;

  private readonly shakeBudgets = new Map<string, { left: number; perSecond: number; burst: number }>();
  private readonly focus = new THREE.Vector3();
  private readonly focusTarget = new THREE.Vector3();
  private distance = 36;
  private distanceTarget = 36;
  private yawNow = 0;
  private yawGoal = 0;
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

  /** Current camera yaw (radians, unwrapped). 0 = looking towards -z; positive turns the view left. */
  get yaw(): number {
    return this.yawNow;
  }

  /** Where the yaw is tweening to. */
  get yawTarget(): number {
    return this.yawGoal;
  }

  /** Rotate in 90° steps (dir +1 / -1) from the nearest step, with a smooth tween. */
  rotateStep(dir: number): void {
    const q = Math.PI / 2;
    this.yawGoal = Math.round(this.yawGoal / q) * q + Math.sign(dir) * q;
  }

  /** Free rotation (e.g. mouse drag): applied immediately, no tween. */
  rotateBy(rad: number): void {
    this.yawGoal += rad;
    this.yawNow += rad;
  }

  /** Snap the target yaw to the nearest multiple of `step` radians. */
  snapRotation(step = Math.PI / 4): void {
    this.yawGoal = Math.round(this.yawGoal / step) * step;
  }

  /** Tween back to the default view (the nearest full turn, so it never spins the long way). */
  resetRotation(): void {
    this.yawGoal = Math.round(this.yawGoal / (2 * Math.PI)) * 2 * Math.PI;
  }

  /** Pan relative to the view: `right` along screen-right, `down` along screen-down (world units). */
  panView(right: number, down: number): void {
    const c = Math.cos(this.yawNow);
    const s = Math.sin(this.yawNow);
    this.panBy(right * c + down * s, -right * s + down * c);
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
    if (!(amount > 0)) return;
    this.trauma = Math.min(1, this.trauma + amount);
  }

  /**
   * Trauma from a source that can repeat fast (hull hits, explosions, catches). Each channel has
   * a budget of `burst` that refills at `perSecond`; a hit adds at most what is left, so a steady
   * stream (debris grinding on a wall) settles to a mild rumble instead of maxing the shake.
   */
  addTraumaLimited(channel: string, amount: number, perSecond: number, burst: number): void {
    if (!(amount > 0)) return;
    let b = this.shakeBudgets.get(channel);
    if (!b) this.shakeBudgets.set(channel, (b = { left: burst, perSecond, burst }));
    b.perSecond = perSecond;
    b.burst = burst;
    const take = Math.min(amount, b.left);
    b.left -= take;
    this.addTrauma(take);
  }

  update(dt: number): void {
    const kf = 1 - Math.exp(-this.followRate * dt);
    const kz = 1 - Math.exp(-this.zoomRate * dt);
    this.focus.lerp(this.focusTarget, kf);
    this.distance += (this.distanceTarget - this.distance) * kz;
    this.yawNow += (this.yawGoal - this.yawNow) * (1 - Math.exp(-this.rotateRate * dt));
    if (Math.abs(this.yawGoal - this.yawNow) < 1e-4) this.yawNow = this.yawGoal;

    this.trauma = Math.max(0, this.trauma - this.traumaDecay * dt);
    for (const b of this.shakeBudgets.values()) b.left = Math.min(b.burst, b.left + b.perSecond * dt);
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

  /** World-space ray through a screen point (client px). Shared object: copy it to keep it. */
  screenRay(px: number, py: number, w: number, h: number): THREE.Ray {
    this.ndc.set((px / w) * 2 - 1, -(py / h) * 2 + 1);
    this.ray.setFromCamera(this.ndc, this.camera);
    return this.ray.ray;
  }

  /** Intersect a screen point (client px) with the play plane y = 0. */
  screenToGround(px: number, py: number, w: number, h: number, out: THREE.Vector3): boolean {
    this.ndc.set((px / w) * 2 - 1, -(py / h) * 2 + 1);
    this.ray.setFromCamera(this.ndc, this.camera);
    return this.ray.ray.intersectPlane(this.plane, out) !== null;
  }

  private apply(shake: THREE.Vector3): void {
    const c = this.camera;
    const flat = Math.cos(this.pitch) * this.distance;
    c.position.set(
      this.focus.x + Math.sin(this.yawNow) * flat,
      this.focus.y + Math.sin(this.pitch) * this.distance,
      this.focus.z + Math.cos(this.yawNow) * flat,
    );
    c.rotation.set(-this.pitch, this.yawNow, 0, 'YXZ');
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
