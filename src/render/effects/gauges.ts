/**
 * Small holographic gauges floating over damaged buildings: a flame mark while it burns, a bar for
 * the building's condition and, under it, one for the air left in the room. Always on top, always
 * facing the camera. Refilled every frame.
 */
import * as THREE from 'three';

export class Gauges {
  private readonly mesh: THREE.Mesh;
  private readonly geo = new THREE.InstancedBufferGeometry();
  private readonly mat: THREE.ShaderMaterial;
  private readonly at: THREE.InstancedBufferAttribute;
  private readonly vals: THREE.InstancedBufferAttribute;
  private readonly cap: number;
  private n = 0;

  constructor(scene: THREE.Scene, cap = 64) {
    this.cap = cap;
    const quad = new THREE.PlaneGeometry(1, 1);
    this.geo.setAttribute('position', quad.getAttribute('position'));
    this.geo.setAttribute('uv', quad.getAttribute('uv'));
    this.geo.setIndex(quad.getIndex());
    this.at = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.vals = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('at', this.at);
    this.geo.setAttribute('vals', this.vals);
    this.geo.instanceCount = 0;
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 } },
      vertexShader: /* glsl */ `
        attribute vec3 at; attribute vec3 vals; // condition, room O2 (-1: none), burning
        varying vec2 vUv; varying vec3 vVals;
        void main() {
          vUv = uv; vVals = vals;
          vec4 mv = modelViewMatrix * vec4(at, 1.0);
          // Grows a little with distance, so it can be read zoomed out.
          mv.xy += position.xy * vec2(1.5, 0.6) * clamp(-mv.z / 26.0, 0.8, 2.2);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        varying vec2 vUv; varying vec3 vVals;
        float bar(vec2 p, float y, float h) { return step(0.26, p.x) * step(p.x, 0.98) * step(abs(p.y - y), h); }
        void main() {
          vec4 c = vec4(0.0);
          float x = (vUv.x - 0.26) / 0.72;
          float hp = bar(vUv, 0.62, 0.14);
          if (hp > 0.0) {
            vec3 col = mix(vec3(1.7, 0.22, 0.12), vec3(0.45, 1.5, 0.7), smoothstep(0.25, 0.9, vVals.x));
            c = x < vVals.x ? vec4(col, 0.95) : vec4(0.02, 0.05, 0.07, 0.75);
          }
          if (vVals.y >= 0.0 && bar(vUv, 0.3, 0.07) > 0.0) c = x < vVals.y ? vec4(0.35, 1.2, 1.6, 0.9) : vec4(0.02, 0.05, 0.07, 0.75);
          if (vVals.z > 0.5) {
            // A flame: a drop with a bent tip.
            vec2 p = (vUv - vec2(0.12, 0.42)) * vec2(2.5, 1.0) / 0.42;
            float t = clamp((p.y + 0.9) / 2.0, 0.0, 1.0);
            p.x += 0.18 * sin(t * 3.0 + uTime * 6.0) * t;
            float w = 0.62 * sqrt(t) * pow(1.0 - t, 0.75) * 1.9;
            float d = w - abs(p.x);
            if (d > 0.0 && p.y > -0.9 && p.y < 1.1) c = vec4(mix(vec3(2.0, 0.45, 0.08), vec3(2.4, 1.7, 0.5), smoothstep(0.15, 0.4, d) * (1.0 - t)), 1.0);
          }
          if (c.a < 0.01) discard;
          gl_FragColor = c;
        }`,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 31;
    scene.add(this.mesh);
  }

  begin(): void {
    this.n = 0;
  }

  /** `o2`: 0..1 of normal air, or -1 for no air bar. */
  add(x: number, y: number, z: number, condition: number, o2: number, burning: boolean): void {
    if (this.n >= this.cap) return;
    this.at.setXYZ(this.n, x, y, z);
    this.vals.setXYZ(this.n++, condition, o2, burning ? 1 : 0);
  }

  end(dt: number): void {
    this.mat.uniforms.uTime!.value += dt;
    this.geo.instanceCount = this.n;
    this.mesh.visible = this.n > 0;
    if (this.n > 0) this.at.needsUpdate = this.vals.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.geo.dispose();
    this.mat.dispose();
  }
}
