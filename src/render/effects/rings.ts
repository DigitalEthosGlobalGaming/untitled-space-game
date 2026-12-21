/**
 * Flat glowing rings on the play plane: hover highlight, lock marker, first-grab hint pulse,
 * the Core's catch halo, placement range preview, collector range / catch zones. An optional
 * faint fill shades the disc inside the ring.
 */
import * as THREE from 'three';

const ringMaterial = (dashes: number) =>
  new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(0.3, 0.9, 1.0) },
      uIntensity: { value: 1.5 },
      uTime: { value: 0 },
      uDashes: { value: dashes },
      uWidth: { value: 0.08 },
      uFill: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uIntensity; uniform float uTime; uniform float uDashes; uniform float uWidth; uniform float uFill;
      varying vec2 vUv;
      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        float r = length(p);
        float band = smoothstep(uWidth, 0.0, abs(r - (1.0 - uWidth)));
        float a = atan(p.y, p.x) / 6.2831853 + 0.5;
        float dash = uDashes > 0.0 ? step(0.45, fract(a * uDashes + uTime * 0.15)) : 1.0;
        float alpha = max(band * dash, uFill * step(r, 1.0 - uWidth));
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(uColor * uIntensity * alpha, alpha);
      }`,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

export class Ring {
  readonly mesh: THREE.Mesh;
  private readonly mat: THREE.ShaderMaterial;

  constructor(scene: THREE.Object3D, dashes = 0, width = 0.08, opts: { fill?: number; renderOrder?: number } = {}) {
    this.mat = ringMaterial(dashes);
    this.mat.uniforms.uWidth.value = width;
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat);
    this.mesh.rotation.x = -Math.PI / 2;
    this.mat.uniforms.uFill.value = opts.fill ?? 0;
    this.mesh.renderOrder = opts.renderOrder ?? 2;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  set(x: number, z: number, radius: number, color: THREE.ColorRepresentation, intensity: number, time: number, y = 0.04): void {
    this.mesh.visible = true;
    this.mesh.position.set(x, y, z);
    this.mesh.scale.set(radius, radius, 1);
    this.mat.uniforms.uColor.value.set(color);
    this.mat.uniforms.uIntensity.value = intensity;
    this.mat.uniforms.uTime.value = time;
  }

  hide(): void {
    this.mesh.visible = false;
  }
}

/** A growable pool of rings with one look, redrawn each frame: `begin`, `draw` per ring, `end`. */
export class RingPool {
  private readonly rings: Ring[] = [];
  private used = 0;
  private readonly parent: THREE.Object3D;
  private readonly dashes: number;
  private readonly width: number;
  private readonly opts: { fill?: number; renderOrder?: number };

  constructor(parent: THREE.Object3D, dashes = 0, width = 0.08, opts: { fill?: number; renderOrder?: number } = {}) {
    this.parent = parent;
    this.dashes = dashes;
    this.width = width;
    this.opts = opts;
  }

  begin(): void {
    this.used = 0;
  }

  draw(x: number, z: number, radius: number, color: THREE.ColorRepresentation, intensity: number, time: number, y?: number): void {
    let r = this.rings[this.used];
    if (!r) {
      r = new Ring(this.parent, this.dashes, this.width, this.opts);
      this.rings.push(r);
    }
    this.used++;
    r.set(x, z, radius, color, intensity, time, y);
  }

  end(): void {
    for (let i = this.used; i < this.rings.length; i++) this.rings[i]!.hide();
  }
}
