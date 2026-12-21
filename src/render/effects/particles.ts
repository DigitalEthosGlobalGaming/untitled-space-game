/**
 * Pooled CPU particles drawn as one additive Points cloud. HDR colours (> 1) bloom.
 */
import * as THREE from 'three';

export interface BurstOptions {
  count: number;
  color: THREE.ColorRepresentation;
  /** HDR multiplier on colour. */
  intensity?: number;
  speed: [number, number];
  life: [number, number];
  size: [number, number];
  /** Vertical speed fraction (0 = flat on the plane). */
  lift?: number;
  /** Fraction of velocity lost per second. */
  drag?: number;
  /** Bias direction (unit XZ) and cone half-angle; omit for radial. */
  dir?: { x: number; z: number; spread: number };
}

export class Particles {
  readonly points: THREE.Points;
  private readonly cap: number;
  private readonly pos: Float32Array;
  private readonly col: Float32Array;
  private readonly size: Float32Array;
  private readonly vel: Float32Array;
  private readonly baseCol: Float32Array;
  private readonly baseSize: Float32Array;
  private readonly life: Float32Array;
  private readonly maxLife: Float32Array;
  private readonly drag: Float32Array;
  private next = 0;
  private readonly c = new THREE.Color();

  constructor(scene: THREE.Scene, cap = 4000) {
    this.cap = cap;
    this.pos = new Float32Array(cap * 3);
    this.col = new Float32Array(cap * 3);
    this.size = new Float32Array(cap);
    this.vel = new Float32Array(cap * 3);
    this.baseCol = new Float32Array(cap * 3);
    this.baseSize = new Float32Array(cap);
    this.life = new Float32Array(cap);
    this.maxLife = new Float32Array(cap);
    this.drag = new Float32Array(cap);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('size', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    const m = new THREE.ShaderMaterial({
      uniforms: { uScale: { value: 400 } },
      vertexShader: /* glsl */ `
        attribute float size; attribute vec3 color; varying vec3 vColor; uniform float uScale;
        void main() {
          vColor = color;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = size * uScale / -mv.z;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        void main() {
          vec2 d = gl_PointCoord - 0.5;
          float a = smoothstep(0.5, 0.0, length(d));
          gl_FragColor = vec4(vColor * a, a);
        }`,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      transparent: true,
    });
    this.points = new THREE.Points(g, m);
    this.points.frustumCulled = false;
    scene.add(this.points);
  }

  setViewportHeight(h: number): void {
    (this.points.material as THREE.ShaderMaterial).uniforms.uScale.value = h * 0.9;
  }

  burst(x: number, y: number, z: number, o: BurstOptions): void {
    this.c.set(o.color).multiplyScalar(o.intensity ?? 1);
    for (let n = 0; n < o.count; n++) {
      const i = this.next;
      this.next = (this.next + 1) % this.cap;
      let a = Math.random() * Math.PI * 2;
      if (o.dir) a = Math.atan2(o.dir.z, o.dir.x) + (Math.random() * 2 - 1) * o.dir.spread;
      const sp = o.speed[0] + Math.random() * (o.speed[1] - o.speed[0]);
      this.pos.set([x, y, z], i * 3);
      this.vel.set([Math.cos(a) * sp, (Math.random() * 2 - 0.6) * sp * (o.lift ?? 0.3), Math.sin(a) * sp], i * 3);
      const k = 0.7 + Math.random() * 0.3;
      this.baseCol.set([this.c.r * k, this.c.g * k, this.c.b * k], i * 3);
      this.baseSize[i] = o.size[0] + Math.random() * (o.size[1] - o.size[0]);
      this.maxLife[i] = this.life[i] = o.life[0] + Math.random() * (o.life[1] - o.life[0]);
      this.drag[i] = o.drag ?? 1.5;
    }
  }

  update(dt: number): void {
    for (let i = 0; i < this.cap; i++) {
      if (this.life[i] <= 0) {
        if (this.size[i] !== 0) this.size[i] = 0;
        continue;
      }
      this.life[i] -= dt;
      const t = Math.max(0, this.life[i] / this.maxLife[i]);
      const d = Math.max(0, 1 - this.drag[i] * dt);
      const o = i * 3;
      this.vel[o] *= d;
      this.vel[o + 1] *= d;
      this.vel[o + 2] *= d;
      this.pos[o] += this.vel[o] * dt;
      this.pos[o + 1] += this.vel[o + 1] * dt;
      this.pos[o + 2] += this.vel[o + 2] * dt;
      this.col[o] = this.baseCol[o] * t;
      this.col[o + 1] = this.baseCol[o + 1] * t;
      this.col[o + 2] = this.baseCol[o + 2] * t;
      this.size[i] = this.baseSize[i] * (0.4 + 0.6 * t);
    }
    const g = this.points.geometry;
    g.attributes.position.needsUpdate = true;
    g.attributes.color.needsUpdate = true;
    g.attributes.size.needsUpdate = true;
  }
}
