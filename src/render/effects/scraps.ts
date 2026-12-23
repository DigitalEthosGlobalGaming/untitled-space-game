/** Tumbling chips of solid material that fall to the deck, settle and shrink away. */
import * as THREE from 'three';

interface Chip {
  p: THREE.Vector3;
  v: THREE.Vector3;
  r: THREE.Euler;
  spin: THREE.Vector3;
  size: number;
  age: number;
  life: number;
  color: THREE.Color;
}

export class Scraps {
  private readonly mesh: THREE.InstancedMesh;
  private readonly live: Chip[] = [];
  private readonly cap: number;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly s = new THREE.Vector3();

  constructor(scene: THREE.Scene, cap = 160) {
    this.cap = cap;
    this.mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.35, 0.7), new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0.35 }), cap);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.setColorAt(0, new THREE.Color(1, 1, 1));
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
  }

  /** Throw `count` chips out of (x, y, z). */
  toss(x: number, y: number, z: number, count: number, color: THREE.ColorRepresentation, speed = 1.6, size = 0.11): void {
    for (let i = 0; i < count && this.live.length < this.cap; i++) {
      const a = Math.random() * Math.PI * 2;
      const v = speed * (0.5 + Math.random() * 0.7);
      const r = (): number => (Math.random() * 2 - 1) * 9;
      this.live.push({
        p: new THREE.Vector3(x, y, z),
        v: new THREE.Vector3(Math.cos(a) * v, 1.6 + Math.random() * 1.4, Math.sin(a) * v),
        r: new THREE.Euler(r(), r(), r()),
        spin: new THREE.Vector3(r(), r(), r()),
        size: size * (0.6 + Math.random() * 0.8),
        age: 0,
        life: 1.3 + Math.random() * 0.8,
        color: new THREE.Color(color).multiplyScalar(0.75 + Math.random() * 0.5),
      });
    }
  }

  update(dt: number): void {
    let n = 0;
    for (let i = this.live.length - 1; i >= 0; i--) {
      const c = this.live[i]!;
      c.age += dt;
      if (c.age >= c.life) {
        this.live[i] = this.live[this.live.length - 1]!;
        this.live.pop();
        continue;
      }
      c.v.y -= 9 * dt;
      c.p.addScaledVector(c.v, dt);
      c.r.set(c.r.x + c.spin.x * dt, c.r.y + c.spin.y * dt, c.r.z + c.spin.z * dt);
      if (c.p.y < 0.08 && c.v.y < 0) {
        c.p.y = 0.08;
        c.v.set(c.v.x * 0.45, c.v.y * -0.3, c.v.z * 0.45);
        c.spin.multiplyScalar(0.4);
      }
      const left = c.life - c.age;
      this.m.compose(c.p, this.q.setFromEuler(c.r), this.s.setScalar(c.size * Math.min(1, left / 0.35)));
      this.mesh.setMatrixAt(n, this.m);
      this.mesh.setColorAt(n++, c.color);
    }
    this.mesh.count = n;
    if (n > 0) this.mesh.instanceMatrix.needsUpdate = this.mesh.instanceColor!.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.dispose();
  }
}
