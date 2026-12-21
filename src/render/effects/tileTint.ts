/**
 * Per-tile tint over the whole grid in one draw call: a single plane over the station with a
 * width × height float DataTexture (one texel per tile). RGB = linear colour (may exceed 1 for
 * bloom), A = mode: 0 empty, 1 steady, 2 pulsing (breaches, brownouts). The shader draws each
 * tile as an inset square with a soft rim, so tiles read as tiles. Write texels with `set`,
 * then `commit()` once; nothing is rebuilt.
 *
 * Fades and reveals (all uniforms, no rebuilds):
 * - `fade` scales the whole layer (overlay fade in / out);
 * - `saturation` pulls colours toward grey (1 = as written);
 * - ripple reveal: `setDistances` uploads a per-tile distance (tiles) to the nearest source into
 *   a linearly filtered half-float texture, so the distance is smooth across tiles. Tiles show
 *   once `reveal` (the wavefront radius, tiles) passes them, with a soft bright ring at the front
 *   (`ring` = its strength) and an optional faint trailing swell (`swell` option). Tiles past
 *   `setLate`'s distance skip the wave and quietly fade in by its `k` instead (no ring).
 *
 * `depthTest: true` lays the tint on the floor surface: walls and buildings standing on a tile
 * hide it, so it reads as lit floor rather than a wash over the whole station (power, T71).
 */
import * as THREE from 'three';

const VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;

const FRAG = /* glsl */ `
  uniform sampler2D uTiles;
  uniform sampler2D uDist;
  uniform vec2 uSize;
  uniform float uOpacity;
  uniform float uPulse;
  uniform float uFade;
  uniform float uSat;
  uniform float uReveal;
  uniform float uRing;
  uniform float uSwell;
  uniform float uLateAt;
  uniform float uLate;
  varying vec2 vUv;
  void main() {
    vec2 t = vUv * uSize;
    vec4 c = texture2D(uTiles, (floor(t) + 0.5) / uSize);
    if (c.a < 0.5) discard;
    vec2 f = fract(t);
    vec2 e = min(f, 1.0 - f);
    float d = min(e.x, e.y);
    float aa = fwidth(t.x);
    float inside = smoothstep(0.03, 0.03 + aa, d);
    if (inside <= 0.0) discard;
    // Ripple: distance to the nearest source, filtered between tile centres (smooth front).
    float front = uReveal - texture2D(uDist, vUv).r;
    // Late tiles (the wave never reaches them; their own centre distance is past uLateAt) skip
    // the wave: no front ring, they just fade in by uLate once it is done.
    bool late = texture2D(uDist, (floor(t) + 0.5) / uSize).r > uLateAt;
    float shown = late ? uLate : smoothstep(-0.5, 0.5, front);
    if (shown <= 0.0) discard;
    float ring = late ? 0.0 : uRing * exp(-front * front * 0.9);
    float swell = late ? 0.0 : uSwell * uRing * 0.18 * max(0.0, sin(front * 2.2)) * exp(-max(front, 0.0) * 0.45);
    float rim = 1.0 - smoothstep(0.03, 0.12 + aa, d);
    float a = uOpacity * (0.75 + 0.5 * rim);
    if (c.a > 1.5) a *= uPulse;
    vec3 rgb = c.rgb;
    float l = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
    rgb = mix(vec3(l), rgb, uSat);
    rgb *= 1.0 + 0.6 * rim + 1.6 * ring + swell;
    a = min(1.0, a * shown + 0.45 * ring + 0.2 * swell);
    gl_FragColor = vec4(rgb, a * inside * uFade);
  }`;

let zeroDist: THREE.DataTexture | null = null;
/** 1×1 zero distance: every tile at the source (no ripple). */
function noDistances(): THREE.DataTexture {
  if (!zeroDist) {
    zeroDist = new THREE.DataTexture(new Float32Array(1), 1, 1, THREE.RedFormat, THREE.FloatType);
    zeroDist.needsUpdate = true;
  }
  return zeroDist;
}

export class TileTint {
  readonly mesh: THREE.Mesh;
  readonly width: number;
  readonly height: number;
  private readonly data: Float32Array;
  private readonly tex: THREE.DataTexture;
  private distTex: THREE.DataTexture | null = null;
  private readonly mat: THREE.ShaderMaterial;

  /** Grid of `width` × `height` tiles whose (0, 0) corner is at world (originX, originZ). */
  constructor(
    parent: THREE.Object3D,
    width: number,
    height: number,
    originX: number,
    originZ: number,
    opts: { y?: number; opacity?: number; renderOrder?: number; saturation?: number; depthTest?: boolean; swell?: boolean } = {},
  ) {
    this.width = width;
    this.height = height;
    this.data = new Float32Array(width * height * 4);
    this.tex = new THREE.DataTexture(this.data, width, height, THREE.RGBAFormat, THREE.FloatType);
    this.tex.magFilter = THREE.NearestFilter;
    this.tex.minFilter = THREE.NearestFilter;
    this.tex.generateMipmaps = false;
    this.tex.colorSpace = THREE.NoColorSpace;
    this.tex.needsUpdate = true;
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        uTiles: { value: this.tex },
        uDist: { value: noDistances() },
        uSize: { value: new THREE.Vector2(width, height) },
        uOpacity: { value: opts.opacity ?? 0.5 },
        uPulse: { value: 1 },
        uFade: { value: 1 },
        uSat: { value: opts.saturation ?? 1 },
        uReveal: { value: 1e4 },
        uRing: { value: 0 },
        uSwell: { value: opts.swell === false ? 0 : 1 },
        uLateAt: { value: 1e9 },
        uLate: { value: 1 },
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthTest: opts.depthTest ?? false,
      depthWrite: false,
      // On the floor: pull toward the camera a little so it never z-fights the floor top.
      polygonOffset: opts.depthTest ?? false,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    // Plane in XZ: uv (0,0) at the grid's (0, 0) corner (texel row 0 = tile row 0).
    const geo = new THREE.PlaneGeometry(width, height);
    geo.rotateX(Math.PI / 2); // XY -> XZ (+y -> +z); drawn double-sided
    const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) uv.setXY(i, (pos.getX(i) + width / 2) / width, (pos.getZ(i) + height / 2) / height);
    geo.computeBoundingSphere();
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mat.side = THREE.DoubleSide;
    this.mesh.position.set(originX + width / 2, opts.y ?? 0.05, originZ + height / 2);
    this.mesh.renderOrder = opts.renderOrder ?? 21;
    this.mesh.frustumCulled = false;
    parent.add(this.mesh);
  }

  set visible(v: boolean) {
    this.mesh.visible = v;
  }

  set pulse(k: number) {
    this.mat.uniforms.uPulse.value = k;
  }

  /** Whole-layer alpha multiplier (0..1). */
  set fade(k: number) {
    this.mat.uniforms.uFade.value = k;
  }

  /** Ripple wavefront radius in tiles (huge = fully revealed). */
  set reveal(r: number) {
    this.mat.uniforms.uReveal.value = r;
  }

  /**
   * Tiles whose own distance is above `at` are "late" (unreached by the wave): no front ring or
   * swell, shown with alpha `k` (0..1) instead. `at` = Infinity turns this off.
   */
  setLate(at: number, k: number): void {
    this.mat.uniforms.uLateAt.value = Number.isFinite(at) ? at : 1e9;
    this.mat.uniforms.uLate.value = k;
  }

  /** Brightness of the ripple's front ring (0 = none). */
  set ring(k: number) {
    this.mat.uniforms.uRing.value = k;
  }

  /**
   * Per-tile distance (tiles) to the nearest ripple source, `width * height` values, or null to
   * drop the ripple. Stored as half floats with linear filtering, so the front is smooth.
   */
  setDistances(dist: Float32Array | null): void {
    if (!dist) {
      this.mat.uniforms.uDist.value = noDistances();
      return;
    }
    let tex = this.distTex;
    if (!tex) {
      tex = new THREE.DataTexture(new Uint16Array(this.width * this.height), this.width, this.height, THREE.RedFormat, THREE.HalfFloatType);
      tex.magFilter = THREE.LinearFilter;
      tex.minFilter = THREE.LinearFilter;
      tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.generateMipmaps = false;
      tex.colorSpace = THREE.NoColorSpace;
      this.distTex = tex;
    }
    const out = tex.image.data as Uint16Array;
    const n = Math.min(out.length, dist.length);
    for (let i = 0; i < n; i++) out[i] = THREE.DataUtils.toHalfFloat(dist[i]!);
    tex.needsUpdate = true;
    this.mat.uniforms.uDist.value = tex;
  }

  clear(): void {
    this.data.fill(0);
  }

  /** Tint tile `i` (flat index y * width + x). mode 0 = clear, 1 = steady, 2 = pulsing. */
  set(i: number, c: THREE.Color, mode: 0 | 1 | 2 = 1): void {
    const o = i * 4;
    this.data[o] = c.r;
    this.data[o + 1] = c.g;
    this.data[o + 2] = c.b;
    this.data[o + 3] = mode;
  }

  commit(): void {
    this.tex.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.tex.dispose();
    this.distTex?.dispose();
    this.mat.dispose();
    this.mesh.geometry.dispose();
  }
}
