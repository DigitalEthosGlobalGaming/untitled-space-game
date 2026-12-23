/** Light a machine or a fire throws on the deck around it: follows the footprint's outline, not a round blob. */
import * as THREE from 'three';

const SPILL = 1.1;

export class FloorLight {
  private readonly mesh: THREE.Mesh;
  private readonly geo = new THREE.InstancedBufferGeometry();
  private readonly box: THREE.InstancedBufferAttribute;
  private readonly tint: THREE.InstancedBufferAttribute;
  private readonly cap: number;
  private n = 0;

  constructor(scene: THREE.Scene, cap = 96) {
    this.cap = cap;
    const quad = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
    this.geo.setAttribute('position', quad.getAttribute('position'));
    this.geo.setIndex(quad.getIndex());
    this.box = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.tint = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('box', this.box);
    this.geo.setAttribute('tint', this.tint);
    this.geo.instanceCount = 0;
    this.mesh = new THREE.Mesh(
      this.geo,
      new THREE.ShaderMaterial({
        vertexShader: /* glsl */ `
          attribute vec4 box; attribute vec3 tint; // centre x, z, half width, half depth
          varying vec2 vP; varying vec2 vHalf; varying vec3 vTint;
          void main() {
            vHalf = box.zw; vTint = tint;
            vP = position.xz * (box.zw + ${SPILL.toFixed(2)});
            gl_Position = projectionMatrix * modelViewMatrix * vec4(box.x + vP.x, 0.075, box.y + vP.y, 1.0);
          }`,
        fragmentShader: /* glsl */ `
          varying vec2 vP; varying vec2 vHalf; varying vec3 vTint;
          void main() {
            float d = length(max(abs(vP) - vHalf * 0.8, 0.0)) / ${SPILL.toFixed(2)};
            float a = pow(max(0.0, 1.0 - d), 2.2);
            gl_FragColor = vec4(vTint * a, a);
          }`,
        blending: THREE.AdditiveBlending,
        transparent: true,
        depthWrite: false,
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    scene.add(this.mesh);
  }

  begin(): void {
    this.n = 0;
  }

  add(x: number, z: number, w: number, d: number, c: THREE.Color, k: number): void {
    if (this.n >= this.cap || k <= 0.01) return;
    this.box.setXYZW(this.n, x, z, w / 2, d / 2);
    this.tint.setXYZ(this.n++, c.r * k, c.g * k, c.b * k);
  }

  end(): void {
    this.geo.instanceCount = this.n;
    this.mesh.visible = this.n > 0;
    if (this.n > 0) this.box.needsUpdate = this.tint.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.geo.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
