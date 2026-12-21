/**
 * Flat glowing lines on the play plane (solid or dashed, dashes marching from start to end):
 * power link previews, "out of reach" guides. A pooled set of ribbons redrawn each frame with
 * `begin`, `draw` per line, `end`; each ribbon is a unit quad scaled and turned to its segment.
 */
import * as THREE from 'three';

const VERT = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

const FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uIntensity;
  uniform float uLength;
  uniform float uDash;
  uniform float uTime;
  varying vec2 vUv;
  void main() {
    float across = 1.0 - smoothstep(0.55, 1.0, abs(vUv.y * 2.0 - 1.0));
    float d = vUv.x * uLength;
    float dash = uDash > 0.0 ? smoothstep(0.42, 0.5, fract(d / uDash - uTime)) * (1.0 - smoothstep(0.92, 1.0, fract(d / uDash - uTime))) : 1.0;
    float a = across * dash;
    if (a < 0.01) discard;
    gl_FragColor = vec4(uColor * uIntensity * a, a);
  }`;

export interface LineStyle {
  /** Ribbon width (world units). */
  width?: number;
  /** Dash period (world units); 0 = solid. */
  dash?: number;
  /** Dash phase (periods; advance it over time to march). */
  phase?: number;
  y?: number;
}

const GEO = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2).translate(0.5, 0, 0);
// After rotateX(-PI/2) a plane's uv.y runs along -z; the shader only uses |uv.y - 0.5|.

export class DashLines {
  private readonly parent: THREE.Object3D;
  private readonly renderOrder: number;
  private readonly lines: { mesh: THREE.Mesh; mat: THREE.ShaderMaterial }[] = [];
  private used = 0;

  constructor(parent: THREE.Object3D, renderOrder = 6) {
    this.parent = parent;
    this.renderOrder = renderOrder;
  }

  begin(): void {
    this.used = 0;
  }

  draw(x0: number, z0: number, x1: number, z1: number, color: THREE.ColorRepresentation, intensity: number, style: LineStyle = {}): void {
    let l = this.lines[this.used];
    if (!l) {
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uColor: { value: new THREE.Color() },
          uIntensity: { value: 1 },
          uLength: { value: 1 },
          uDash: { value: 0 },
          uTime: { value: 0 },
        },
        vertexShader: VERT,
        fragmentShader: FRAG,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: false,
      });
      const mesh = new THREE.Mesh(GEO, mat);
      mesh.renderOrder = this.renderOrder;
      mesh.frustumCulled = false;
      this.parent.add(mesh);
      l = { mesh, mat };
      this.lines.push(l);
    }
    this.used++;
    const dx = x1 - x0;
    const dz = z1 - z0;
    const len = Math.max(1e-4, Math.hypot(dx, dz));
    l.mesh.visible = true;
    l.mesh.position.set(x0, style.y ?? 0.08, z0);
    l.mesh.rotation.set(0, -Math.atan2(dz, dx), 0);
    l.mesh.scale.set(len, 1, style.width ?? 0.08);
    const u = l.mat.uniforms;
    (u.uColor.value as THREE.Color).set(color);
    u.uIntensity.value = intensity;
    u.uLength.value = len;
    u.uDash.value = style.dash ?? 0;
    u.uTime.value = style.phase ?? 0;
  }

  end(): void {
    for (let i = this.used; i < this.lines.length; i++) this.lines[i]!.mesh.visible = false;
  }
}
