/**
 * Space backdrop: starfield, the shattered planet far below the play plane (procedural shader:
 * dark rock, glowing fracture lines, thin atmosphere rim), a few large floating chunks, and the
 * lighting: a warm shadow-casting sun key (shadow camera fitted to the view each frame), a cool
 * rim, and a hemisphere fill. The key sits high so the station reads at any camera yaw.
 */
import * as THREE from 'three';

const NOISE_GLSL = /* glsl */ `
vec3 hash3(vec3 p) {
  p = vec3(dot(p, vec3(127.1, 311.7, 74.7)), dot(p, vec3(269.5, 183.3, 246.1)), dot(p, vec3(113.5, 271.9, 124.6)));
  return fract(sin(p) * 43758.5453123);
}
float vnoise(vec3 p) {
  vec3 i = floor(p); vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  float n000 = hash3(i).x, n100 = hash3(i + vec3(1,0,0)).x, n010 = hash3(i + vec3(0,1,0)).x, n110 = hash3(i + vec3(1,1,0)).x;
  float n001 = hash3(i + vec3(0,0,1)).x, n101 = hash3(i + vec3(1,0,1)).x, n011 = hash3(i + vec3(0,1,1)).x, n111 = hash3(i + vec3(1,1,1)).x;
  return mix(mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y), mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y), u.z);
}
float fbm(vec3 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 5; i++) { s += a * vnoise(p); p *= 2.03; a *= 0.5; }
  return s;
}
// Distance to the nearest Voronoi cell border (F2 - F1): thin values = crack lines.
float cracks(vec3 p) {
  vec3 i = floor(p); vec3 f = fract(p);
  float f1 = 8.0, f2 = 8.0;
  for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec3 g = vec3(float(x), float(y), float(z));
    vec3 o = hash3(i + g);
    float d = length(g + o - f);
    if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) { f2 = d; }
  }
  return f2 - f1;
}
`;

function planetMaterial(sunDir: THREE.Vector3): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uSun: { value: sunDir.clone().normalize() },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vObj; varying vec3 vNormalW; varying vec3 vViewDir;
      void main() {
        vObj = normalize(position);
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vNormalW = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - wp.xyz);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uSun; uniform float uTime;
      varying vec3 vObj; varying vec3 vNormalW; varying vec3 vViewDir;
      ${NOISE_GLSL}
      void main() {
        vec3 p = vObj * 3.2;
        float h = fbm(p * 1.7);
        vec3 rock = mix(vec3(0.020, 0.018, 0.022), vec3(0.075, 0.058, 0.052), h);
        float lambert = max(dot(vNormalW, uSun), 0.0);
        vec3 col = rock * (0.05 + 1.2 * lambert);
        // Large fractures (wide, hot) + fine fractures (thin, dim).
        float c1 = cracks(p + 0.35 * vec3(fbm(p * 2.0)));
        float c2 = cracks(p * 3.1 + 7.0);
        float glow = smoothstep(0.045, 0.0, c1) * (0.5 + 0.5 * fbm(p * 4.0 + uTime * 0.02));
        glow += 0.35 * smoothstep(0.05, 0.0, c2) * smoothstep(0.35, 0.7, fbm(p * 1.3 + 3.0));
        vec3 magma = vec3(0.75, 0.2, 0.05);
        col += magma * glow * (0.35 + 0.65 * (1.0 - lambert));
        // Thin dusty rim.
        float rim = pow(1.0 - max(dot(vNormalW, vViewDir), 0.0), 4.0);
        col += vec3(0.35, 0.22, 0.16) * rim * (0.2 + lambert);
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
}

function chunkGeometry(seed: number, radius: number): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(radius, 1);
  const pos = g.getAttribute('position') as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  let s = seed;
  const rnd = () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
  // Displace shared vertices consistently (IcosahedronGeometry is non-indexed).
  const offsets = new Map<string, number>();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const key = `${v.x.toFixed(3)},${v.y.toFixed(3)},${v.z.toFixed(3)}`;
    let k = offsets.get(key);
    if (k === undefined) {
      k = 0.7 + rnd() * 0.55;
      offsets.set(key, k);
    }
    v.multiplyScalar(k);
    // Flatten one side: looks broken off.
    if (v.y > radius * 0.35) v.y = radius * 0.35 + (v.y - radius * 0.35) * 0.2;
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

interface Chunk {
  mesh: THREE.Mesh;
  orbitR: number;
  orbitA: number;
  orbitSpeed: number;
  y: number;
  spin: THREE.Vector3;
}

export class Backdrop {
  readonly group = new THREE.Group();
  readonly sunDir = new THREE.Vector3(-0.45, 0.82, -0.35).normalize();
  readonly sun: THREE.DirectionalLight;
  private readonly shadowCenter = new THREE.Vector3();
  private readonly planet: THREE.Mesh;
  private readonly planetMat: THREE.ShaderMaterial;
  private readonly chunks: Chunk[] = [];
  private readonly stars: THREE.Points;
  private time = 0;

  constructor(scene: THREE.Scene) {
    scene.add(this.group);

    // Lights: warm sun key, cool rim from the opposite side, dim hemisphere fill.
    const sun = new THREE.DirectionalLight(0xfff0dc, 2.6);
    sun.position.copy(this.sunDir).multiplyScalar(100);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.03;
    sun.shadow.radius = 3;
    this.sun = sun;
    const rim = new THREE.DirectionalLight(0x7f9cff, 0.4);
    rim.position.set(0.6, 0.35, 0.8).multiplyScalar(100);
    const hemi = new THREE.HemisphereLight(0x5a6a94, 0x1c120c, 0.7);
    this.group.add(sun, sun.target, rim, hemi);

    // Starfield.
    const N = 3500;
    const pos = new Float32Array(N * 3);
    const col = new Float32Array(N * 3);
    const c = new THREE.Color();
    let s = 1234567;
    const rnd = () => {
      s = (s * 16807) % 2147483647;
      return s / 2147483647;
    };
    for (let i = 0; i < N; i++) {
      const u = rnd() * 2 - 1;
      const th = rnd() * Math.PI * 2;
      const r = Math.sqrt(1 - u * u);
      pos.set([r * Math.cos(th) * 1400, u * 1400, r * Math.sin(th) * 1400], i * 3);
      const b = Math.pow(rnd(), 6) * 2.2 + 0.25;
      c.setHSL(0.55 + rnd() * 0.15 - (rnd() < 0.2 ? 0.5 : 0), 0.4, 0.5);
      col.set([c.r * b, c.g * b, c.b * b], i * 3);
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    sg.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.stars = new THREE.Points(
      sg,
      new THREE.PointsMaterial({ size: 1.6, sizeAttenuation: false, vertexColors: true, depthWrite: false }),
    );
    this.stars.frustumCulled = false;
    this.group.add(this.stars);

    // The shattered planet, far below the station.
    this.planetMat = planetMaterial(this.sunDir);
    // Far below and to the side of the view: a big disc whose limb crosses the frame.
    this.planet = new THREE.Mesh(new THREE.SphereGeometry(420, 128, 96), this.planetMat);
    this.planet.position.set(820, -1650, -900);
    this.planet.rotation.set(0.3, 0, 0.2);
    this.group.add(this.planet);

    // Big broken-off chunks drifting between the planet and the station.
    const chunkMat = new THREE.MeshStandardMaterial({
      color: 0x2b2522,
      roughness: 0.95,
      flatShading: true,
      emissive: 0x2a0800,
      emissiveIntensity: 0.6,
    });
    // [orbit radius, depth, size, angular speed]: small, deep, slow; they drift through the frame.
    const specs = [
      [40, -160, 18, 0.02],
      [90, -260, 30, 0.012],
      [140, -210, 14, 0.017],
      [60, -360, 40, 0.008],
      [180, -300, 24, 0.01],
      [120, -130, 10, 0.025],
      [30, -420, 45, 0.006],
      [160, -60, 20, 0.014],
    ];
    specs.forEach(([orbitR, y, size, speed], i) => {
      const mesh = new THREE.Mesh(chunkGeometry(1000 + i * 77, size), chunkMat);
      this.chunks.push({
        mesh,
        orbitR,
        orbitA: 2.2 + i * 0.35,
        orbitSpeed: speed * (i % 2 ? 1 : -1),
        y,
        spin: new THREE.Vector3(0.01 + i * 0.004, 0.02, 0.007 * i),
      });
      this.group.add(mesh);
    });
    this.update(0);
  }

  /** Centre of the planet (world). */
  get planetPosition(): THREE.Vector3 {
    return this.planet.position;
  }

  update(dt: number): void {
    this.time += dt;
    this.planet.rotation.y += dt * 0.004;
    this.planetMat.uniforms.uTime.value = this.time;
    for (const c of this.chunks) {
      c.orbitA += c.orbitSpeed * dt;
      // Broken-off pieces orbiting just above the planet's surface (a loose debris ring).
      const p = this.planet.position;
      const r = 470 + c.orbitR;
      c.mesh.position.set(p.x + Math.cos(c.orbitA) * r, p.y + 260 + c.y * 0.3, p.z + Math.sin(c.orbitA) * r);
      c.mesh.rotation.x += c.spin.x * dt;
      c.mesh.rotation.y += c.spin.y * dt;
      c.mesh.rotation.z += c.spin.z * dt;
    }
  }

  /**
   * Fit the sun's shadow camera to the visible ground: centred on `center` (the view's ground
   * point), covering `radius`. Snapped to shadow texels so panning doesn't shimmer. Returns
   * whether the shadow camera moved (the shadow map must be redrawn).
   */
  fitShadow(center: THREE.Vector3, radius: number): boolean {
    const sun = this.sun;
    if (!sun.castShadow) return false;
    const r = Math.max(8, Math.ceil(radius / 4) * 4); // quantised: fewer projection updates
    const cam = sun.shadow.camera;
    let moved = false;
    if (cam.right !== r) {
      cam.left = -r;
      cam.right = r;
      cam.top = r;
      cam.bottom = -r;
      cam.near = 1;
      cam.far = 200;
      cam.updateProjectionMatrix();
      moved = true;
    }
    const texel = (2 * r) / sun.shadow.mapSize.x;
    const x = Math.round(center.x / texel) * texel;
    const z = Math.round(center.z / texel) * texel;
    if (x === this.shadowCenter.x && z === this.shadowCenter.z && !moved) return false;
    this.shadowCenter.set(x, 0, z);
    sun.target.position.copy(this.shadowCenter);
    sun.position.copy(this.sunDir).multiplyScalar(80).add(this.shadowCenter);
    return true;
  }

  /** Keep the starfield centred on the camera (infinitely far). */
  follow(camera: THREE.Camera): void {
    this.stars.position.copy(camera.position);
  }
}
