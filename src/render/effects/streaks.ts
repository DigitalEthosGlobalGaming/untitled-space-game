/**
 * Thin glowing line segments that keep their thickness at any angle: the raw material of sparks
 * and electric arcs. Refilled every frame (`begin`, `add`…, `end`); one draw call.
 */
import * as THREE from 'three';

const VERT = /* glsl */ `
  attribute vec3 a;
  attribute vec3 b;
  attribute vec4 tint;
  varying vec3 vColor;
  varying vec2 vP;
  void main() {
    vColor = tint.rgb;
    vP = position.xy;
    vec4 va = modelViewMatrix * vec4(a, 1.0);
    vec4 vb = modelViewMatrix * vec4(b, 1.0);
    vec2 d = vb.xy - va.xy;
    float len = length(d);
    d = len > 1e-5 ? d / len : vec2(1.0, 0.0);
    vec4 p = mix(va, vb, position.x);
    p.xy += vec2(-d.y, d.x) * position.y * tint.w;
    gl_Position = projectionMatrix * p;
  }`;

const FRAG = /* glsl */ `
  varying vec3 vColor;
  varying vec2 vP;
  void main() {
    float edge = 1.0 - abs(vP.y);
    float a = smoothstep(0.0, 0.7, edge);
    gl_FragColor = vec4(vColor * a * (0.6 + 0.4 * a), a);
  }`;

export class StreakMesh {
  private readonly mesh: THREE.Mesh;
  private readonly geo = new THREE.InstancedBufferGeometry();
  private readonly a: THREE.InstancedBufferAttribute;
  private readonly b: THREE.InstancedBufferAttribute;
  private readonly tint: THREE.InstancedBufferAttribute;
  private readonly cap: number;
  private n = 0;

  constructor(scene: THREE.Scene, cap: number) {
    this.cap = cap;
    // x: along the segment, y: across it.
    this.geo.setAttribute('position', new THREE.Float32BufferAttribute([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0], 3));
    this.geo.setIndex([0, 1, 2, 0, 2, 3]);
    const attr = (name: string, size: number): THREE.InstancedBufferAttribute => {
      const at = new THREE.InstancedBufferAttribute(new Float32Array(cap * size), size).setUsage(THREE.DynamicDrawUsage);
      this.geo.setAttribute(name, at);
      return at;
    };
    this.a = attr('a', 3);
    this.b = attr('b', 3);
    this.tint = attr('tint', 4);
    this.geo.instanceCount = 0;
    this.mesh = new THREE.Mesh(
      this.geo,
      new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, side: THREE.DoubleSide }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 7;
    scene.add(this.mesh);
  }

  begin(): void {
    this.n = 0;
  }

  /** `width`: half thickness (world units). `k` scales the colour. */
  add(ax: number, ay: number, az: number, bx: number, by: number, bz: number, c: THREE.Color, k: number, width: number): void {
    if (this.n >= this.cap) return;
    const i = this.n++;
    this.a.setXYZ(i, ax, ay, az);
    this.b.setXYZ(i, bx, by, bz);
    this.tint.setXYZW(i, c.r * k, c.g * k, c.b * k, width);
  }

  end(): void {
    this.geo.instanceCount = this.n;
    this.mesh.visible = this.n > 0;
    if (this.n > 0) this.a.needsUpdate = this.b.needsUpdate = this.tint.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.geo.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
