/**
 * Instanced glowing boxes over tile footprints: a faint fill with bright screen-space edges, so
 * the object underneath reads as outlined. Used for hover/selection highlight, deconstruction
 * marks and the deconstruct tool preview. Set the list only when it changes; `update` just
 * advances the pulse.
 */
import * as THREE from 'three';

export interface BoxSpec {
  /** World-space centre on the ground plane. */
  x: number;
  z: number;
  /** World-space size. */
  w: number;
  d: number;
  height: number;
  color: THREE.ColorRepresentation;
}

const VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vColor;
  void main() {
    vUv = uv;
    vec4 p = vec4(position, 1.0);
  #ifdef USE_INSTANCING
    p = instanceMatrix * p;
  #endif
  #ifdef USE_INSTANCING_COLOR
    vColor = instanceColor;
  #else
    vColor = vec3(1.0);
  #endif
    gl_Position = projectionMatrix * modelViewMatrix * p;
  }`;

const FRAG = /* glsl */ `
  uniform float uFill;
  uniform float uEdge;
  uniform float uPulse;
  varying vec2 vUv;
  varying vec3 vColor;
  void main() {
    vec2 e = min(vUv, 1.0 - vUv);
    vec2 fw = fwidth(vUv) * 2.0;
    float edge = 1.0 - min(smoothstep(0.0, fw.x, e.x), smoothstep(0.0, fw.y, e.y));
    float a = clamp((uFill + edge * uEdge) * uPulse, 0.0, 1.0);
    if (a < 0.01) discard;
    gl_FragColor = vec4(vColor * (1.0 + edge * 1.6) * a, a);
  }`;

export class HighlightBoxes {
  readonly mesh: THREE.InstancedMesh;
  private readonly mat: THREE.ShaderMaterial;
  private readonly m = new THREE.Matrix4();
  private readonly c = new THREE.Color();
  private readonly capacity: number;
  private time = 0;
  /** Pulse speed (rad/s) and depth (0 = steady). */
  pulseSpeed: number;
  pulseDepth: number;
  /** Overall strength multiplier (fades). */
  opacity = 1;

  constructor(scene: THREE.Object3D, capacity: number, opts: { fill?: number; edge?: number; pulseSpeed?: number; pulseDepth?: number; renderOrder?: number } = {}) {
    this.capacity = capacity;
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uFill: { value: opts.fill ?? 0.18 }, uEdge: { value: opts.edge ?? 0.9 }, uPulse: { value: 1 } },
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    // Unit box sitting on y = 0.
    const geo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    this.mesh = new THREE.InstancedMesh(geo, this.mat, capacity);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = opts.renderOrder ?? 3;
    this.pulseSpeed = opts.pulseSpeed ?? 0;
    this.pulseDepth = opts.pulseDepth ?? 0;
    scene.add(this.mesh);
  }

  set(list: readonly BoxSpec[]): void {
    const n = Math.min(this.capacity, list.length);
    for (let i = 0; i < n; i++) {
      const b = list[i]!;
      this.m.makeScale(b.w, b.height, b.d).setPosition(b.x, 0.01, b.z);
      this.mesh.setMatrixAt(i, this.m);
      this.mesh.setColorAt(i, this.c.set(b.color));
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  clear(): void {
    this.mesh.count = 0;
  }

  update(dt: number): void {
    this.time += dt;
    this.mat.uniforms.uPulse.value = this.opacity * (1 - this.pulseDepth * (0.5 + 0.5 * Math.sin(this.time * this.pulseSpeed)));
  }
}
