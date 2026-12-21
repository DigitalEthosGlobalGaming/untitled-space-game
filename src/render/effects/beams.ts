/**
 * Tractor beam ribbons: camera-facing tapered strips with scrolling energy pulses flowing
 * toward the emitter. Colour/brightness/wobble follow beam strain: calm cyan -> straining
 * orange -> flicker near the break point.
 */
import * as THREE from 'three';

const vert = /* glsl */ `
  uniform float uTime; uniform float uStrain; uniform float uLength;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    vec3 p = position;
    // Taper: wide at the emitter, narrower at the target.
    float w = mix(1.0, 0.55, uv.x);
    p.y *= w;
    // Wobble grows with strain; pinned at both ends.
    float pin = sin(uv.x * 3.14159);
    float wob = sin(uv.x * uLength * 1.3 - uTime * 9.0) * 0.06 + sin(uv.x * uLength * 0.5 + uTime * 5.0) * 0.04;
    p.y += pin * wob * (0.4 + uStrain * 3.0);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }`;

const frag = /* glsl */ `
  uniform vec3 uColor; uniform float uIntensity; uniform float uTime; uniform float uLength;
  varying vec2 vUv;
  float hash(float n) { return fract(sin(n) * 43758.5453); }
  float noise(float x) { float i = floor(x); float f = fract(x); return mix(hash(i), hash(i + 1.0), f * f * (3.0 - 2.0 * f)); }
  void main() {
    float v = abs(vUv.y - 0.5) * 2.0;
    float core = exp(-v * v * 30.0);
    float glow = exp(-v * v * 4.0) * 0.45;
    // Pulses travel from target (x=1) toward emitter (x=0).
    float s = vUv.x * uLength * 1.6 + uTime * 6.0;
    float pulse = 0.55 + 0.45 * noise(s) + 0.35 * smoothstep(0.7, 1.0, sin(s * 0.9));
    float ends = smoothstep(0.0, 0.04, vUv.x) * smoothstep(1.0, 0.94, vUv.x);
    float a = (core * 1.4 + glow * pulse) * ends;
    gl_FragColor = vec4(uColor * uIntensity * a, a);
  }`;

export interface BeamDraw {
  from: THREE.Vector3;
  to: THREE.Vector3;
  /** Force ratio: < 0.7 calm, ~1 straining. */
  strain: number;
  /** 0..1 progress toward snapping. */
  overload: number;
  /** Gentle pull: calmer, thinner. */
  gentle: boolean;
  width?: number;
  /** Brightness multiplier (default 1). */
  level?: number;
}

const CALM = new THREE.Color(0.25, 0.85, 1.0);
const GENTLE = new THREE.Color(0.35, 1.0, 0.85);
const STRAIN = new THREE.Color(1.0, 0.45, 0.08);

export class Beams {
  private readonly pool: THREE.Mesh[] = [];
  private readonly group = new THREE.Group();
  private used = 0;
  private readonly geo = new THREE.PlaneGeometry(1, 1, 32, 1).translate(0.5, 0, 0);
  private readonly axis = new THREE.Vector3();
  private readonly side = new THREE.Vector3();
  private readonly normal = new THREE.Vector3();
  private readonly toCam = new THREE.Vector3();
  private readonly mid = new THREE.Vector3();
  private readonly color = new THREE.Color();

  constructor(scene: THREE.Scene) {
    scene.add(this.group);
  }

  begin(): void {
    this.used = 0;
  }

  draw(b: BeamDraw, camera: THREE.Camera, time: number): void {
    const mesh = this.acquire();
    const mat = mesh.material as THREE.ShaderMaterial;
    this.axis.subVectors(b.to, b.from);
    const len = this.axis.length();
    if (len < 1e-3) {
      mesh.visible = false;
      return;
    }
    this.axis.divideScalar(len);
    this.mid.addVectors(b.from, b.to).multiplyScalar(0.5);
    this.toCam.subVectors(camera.position, this.mid).normalize();
    this.side.crossVectors(this.axis, this.toCam).normalize();
    this.normal.crossVectors(this.axis, this.side);
    const width = (b.width ?? 0.55) * (b.gentle ? 0.75 : 1);
    mesh.matrix.makeBasis(
      this.axis.clone().multiplyScalar(len),
      this.side.clone().multiplyScalar(width),
      this.normal,
    );
    mesh.matrix.setPosition(b.from);
    mesh.matrixWorldNeedsUpdate = true;

    const strainK = THREE.MathUtils.smoothstep(b.strain, 0.65, 1.05);
    this.color.copy(b.gentle ? GENTLE : CALM).lerp(STRAIN, strainK);
    let intensity = (b.gentle ? 2.4 : 3.2) + strainK * 1.5;
    if (b.overload > 0.15) intensity *= 0.45 + 0.55 * (Math.random() < 0.5 + 0.4 * (1 - b.overload) ? 1 : 0.15);
    mat.uniforms.uColor.value.copy(this.color);
    mat.uniforms.uIntensity.value = intensity * (b.level ?? 1);
    mat.uniforms.uTime.value = time;
    mat.uniforms.uStrain.value = strainK + b.overload;
    mat.uniforms.uLength.value = len;
    mesh.visible = true;
  }

  end(): void {
    for (let i = this.used; i < this.pool.length; i++) this.pool[i].visible = false;
  }

  private acquire(): THREE.Mesh {
    let m = this.pool[this.used];
    if (!m) {
      m = new THREE.Mesh(
        this.geo,
        new THREE.ShaderMaterial({
          uniforms: {
            uColor: { value: new THREE.Color() },
            uIntensity: { value: 3 },
            uTime: { value: 0 },
            uStrain: { value: 0 },
            uLength: { value: 1 },
          },
          vertexShader: vert,
          fragmentShader: frag,
          transparent: true,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
      );
      m.matrixAutoUpdate = false;
      m.frustumCulled = false;
      m.renderOrder = 5;
      this.pool.push(m);
      this.group.add(m);
    }
    this.used++;
    return m;
  }
}
