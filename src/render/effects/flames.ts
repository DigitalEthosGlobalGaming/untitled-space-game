/**
 * Flames: upright cards that face the camera, each a tongue of fire cut out of moving noise.
 * Drawn over what is behind them rather than added to it, so they keep their shape and colour on
 * a bright deck. Refilled every frame (`begin`, `add`…, `end`).
 */
import * as THREE from 'three';

const VERT = /* glsl */ `
  attribute vec3 at;
  attribute vec4 shape; // width, height, seed, heat
  varying vec2 vUv;
  varying float vSeed;
  varying float vHeat;
  void main() {
    vUv = uv;
    vSeed = shape.z;
    vHeat = shape.w;
    vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    // Mostly upright, leaning to the view so it still has height seen from above.
    vec3 up = normalize(mix(vec3(0.0, 1.0, 0.0), camUp, 0.55));
    vec3 p = at + right * (uv.x - 0.5) * shape.x + up * uv.y * shape.y;
    gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
  }`;

const FRAG = /* glsl */ `
  uniform float uTime;
  varying vec2 vUv;
  varying float vSeed;
  varying float vHeat;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
  }
  float fbm(vec2 p) { return 0.6 * noise(p) + 0.28 * noise(p * 2.1 + 3.7) + 0.12 * noise(p * 4.3 + 9.1); }
  void main() {
    float t = uTime * (1.1 + 0.3 * fract(vSeed * 3.3));
    vec2 p = vec2((vUv.x - 0.5) * 2.0, vUv.y);
    float n = fbm(vec2(p.x * 1.7 + vSeed * 13.0, p.y * 2.2 - t * 2.1));
    p.x += (noise(vec2(vSeed * 7.0, p.y * 1.4 - t * 1.3)) - 0.5) * p.y * 0.9;
    // A tongue: wide near the base, drawn to a point, its top torn off by the noise.
    float w = 0.72 * pow(max(0.0, 1.0 - p.y), 0.7) * smoothstep(-0.12, 0.2, p.y);
    float body = w - abs(p.x) + (n - 0.5) * 0.55 * (0.3 + p.y);
    float a = smoothstep(0.0, 0.12, body) * smoothstep(0.0, 0.05, p.y);
    if (a < 0.02) discard;
    float core = clamp(body * 2.4 + (0.35 - p.y) * 0.9 + (n - 0.5) * 0.5, 0.0, 1.0);
    vec3 c = mix(vec3(0.75, 0.07, 0.02), vec3(2.1, 0.55, 0.06), smoothstep(0.0, 0.4, core));
    c = mix(c, vec3(3.0, 1.9, 0.5), smoothstep(0.4, 0.85, core));
    c = mix(c, vec3(3.2, 2.9, 1.9), smoothstep(0.85, 1.0, core));
    gl_FragColor = vec4(c * a * (0.6 + 0.5 * vHeat), a * 0.92);
  }`;

export class Flames {
  private readonly mesh: THREE.Mesh;
  private readonly geo = new THREE.InstancedBufferGeometry();
  private readonly mat: THREE.ShaderMaterial;
  private readonly at: THREE.InstancedBufferAttribute;
  private readonly shape: THREE.InstancedBufferAttribute;
  private readonly cap: number;
  private n = 0;

  constructor(scene: THREE.Scene, cap = 256) {
    this.cap = cap;
    const quad = new THREE.PlaneGeometry(1, 1);
    this.geo.setAttribute('position', quad.getAttribute('position'));
    this.geo.setAttribute('uv', quad.getAttribute('uv'));
    this.geo.setIndex(quad.getIndex());
    this.at = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.shape = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('at', this.at);
    this.geo.setAttribute('shape', this.shape);
    this.geo.instanceCount = 0;
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 } },
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 6;
    scene.add(this.mesh);
  }

  begin(): void {
    this.n = 0;
  }

  /** A flame standing on (x, y, z). `seed` 0..1 keeps it the same flame from frame to frame. */
  add(x: number, y: number, z: number, width: number, height: number, seed: number, heat: number): void {
    if (this.n >= this.cap) return;
    this.at.setXYZ(this.n, x, y, z);
    this.shape.setXYZW(this.n++, width, height, seed, heat);
  }

  end(dt: number): void {
    this.mat.uniforms.uTime!.value += dt;
    this.geo.instanceCount = this.n;
    this.mesh.visible = this.n > 0;
    if (this.n > 0) this.at.needsUpdate = this.shape.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.geo.dispose();
    this.mat.dispose();
  }
}
