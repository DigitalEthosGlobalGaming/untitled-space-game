/** Smoke, steam and vapour: lumpy puffs that grow and thin out. They darken what is behind them, unlike the glowing particles. */
import * as THREE from 'three';

export interface PuffOptions {
  color: THREE.ColorRepresentation;
  /** Peak opacity. */
  alpha: number;
  /** Diameter at birth and death (world units). */
  size: [number, number];
  life: [number, number];
  vx?: number;
  vy?: number;
  vz?: number;
  /** Random velocity added on each axis. */
  jitter?: number;
}

interface Puff {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  s0: number;
  s1: number;
  alpha: number;
  r: number;
  g: number;
  b: number;
  seed: number;
}

export class Smoke {
  private readonly live: Puff[] = [];
  private readonly points: THREE.Points;
  private readonly geo = new THREE.BufferGeometry();
  private readonly mat: THREE.ShaderMaterial;
  private readonly pos: THREE.BufferAttribute;
  private readonly tint: THREE.BufferAttribute;
  private readonly look: THREE.BufferAttribute;
  private readonly cap: number;
  private readonly c = new THREE.Color();

  constructor(scene: THREE.Scene, cap = 500) {
    this.cap = cap;
    const attr = (name: string, size: number): THREE.BufferAttribute => {
      const a = new THREE.BufferAttribute(new Float32Array(cap * size), size).setUsage(THREE.DynamicDrawUsage);
      this.geo.setAttribute(name, a);
      return a;
    };
    this.pos = attr('position', 3);
    this.tint = attr('tint', 4);
    this.look = attr('look', 2);
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uScale: { value: 400 } },
      vertexShader: /* glsl */ `
        attribute vec4 tint; attribute vec2 look;
        uniform float uScale;
        varying vec4 vTint; varying float vSeed;
        void main() {
          vTint = tint; vSeed = look.y;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = look.x * uScale / -mv.z;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying vec4 vTint; varying float vSeed;
        float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float noise(vec2 p) {
          vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
        }
        void main() {
          vec2 d = gl_PointCoord - 0.5;
          float n = 0.65 * noise(gl_PointCoord * 4.0 + vSeed * 40.0) + 0.35 * noise(gl_PointCoord * 9.0 + vSeed * 90.0);
          float a = (1.0 - smoothstep(0.12, 0.5, length(d) + (n - 0.5) * 0.42)) * vTint.a;
          if (a < 0.01) discard;
          // Lit from above.
          gl_FragColor = vec4(vTint.rgb * (0.75 + 0.5 * (0.5 - gl_PointCoord.y) + 0.35 * (n - 0.5)), a);
        }`,
      transparent: true,
      depthWrite: false,
    });
    this.points = new THREE.Points(this.geo, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
    scene.add(this.points);
  }

  setViewportHeight(h: number): void {
    this.mat.uniforms.uScale!.value = h * 0.9;
  }

  puff(x: number, y: number, z: number, o: PuffOptions): void {
    if (this.live.length >= this.cap) return;
    const j = (): number => (Math.random() * 2 - 1) * (o.jitter ?? 0);
    this.c.set(o.color);
    this.live.push({
      x,
      y,
      z,
      vx: (o.vx ?? 0) + j(),
      vy: (o.vy ?? 0) + j() * 0.5,
      vz: (o.vz ?? 0) + j(),
      age: 0,
      life: o.life[0] + Math.random() * (o.life[1] - o.life[0]),
      s0: o.size[0],
      s1: o.size[1] * (0.8 + Math.random() * 0.4),
      alpha: o.alpha,
      r: this.c.r,
      g: this.c.g,
      b: this.c.b,
      seed: Math.random(),
    });
  }

  update(dt: number): void {
    let n = 0;
    for (let i = this.live.length - 1; i >= 0; i--) {
      const p = this.live[i]!;
      p.age += dt;
      if (p.age >= p.life) {
        this.live[i] = this.live[this.live.length - 1]!;
        this.live.pop();
        continue;
      }
      const slow = Math.exp(-0.7 * dt);
      p.vx *= slow;
      p.vz *= slow;
      p.x += p.vx * dt;
      p.y = Math.max(0.1, p.y + p.vy * dt);
      p.z += p.vz * dt;
      const k = p.age / p.life;
      this.pos.setXYZ(n, p.x, p.y, p.z);
      this.tint.setXYZW(n, p.r, p.g, p.b, p.alpha * Math.min(1, k * 7) * (1 - k) ** 1.3);
      this.look.setXY(n++, p.s0 + (p.s1 - p.s0) * Math.sqrt(k), p.seed);
    }
    this.geo.setDrawRange(0, n);
    this.points.visible = n > 0;
    if (n > 0) this.pos.needsUpdate = this.tint.needsUpdate = this.look.needsUpdate = true;
  }

  dispose(): void {
    this.points.removeFromParent();
    this.geo.dispose();
    this.mat.dispose();
  }
}
