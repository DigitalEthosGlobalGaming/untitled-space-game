/**
 * Room air you can see (T101) and breaches / ejection (T102), always on (the Atmosphere overlay
 * is the detailed read-out; this is the subtle version). Read-only over sim state.
 *
 * - Floor air layer: one plane over the grid with a per-tile texture (no per-tile meshes). As a
 *   room's air thins its floor dims under a dark wash and the faint drifting haze over it fades;
 *   a breached room also pulses red, slowly, until it is sealed ('atmo.sealed' just stops it: the
 *   texture is rebuilt from `game.breach.breaches()` a few times a second). Rooms open to space
 *   that were never sealed (outdoor platforms) are left as they are.
 * - Venting: pale streaks of air run across the room toward the hole along the atmosphere's vent
 *   vectors, a jet blows out of the hole, and a red dashed arrow points at it.
 * - Skid: drones in a venting room lean into the push and scrape sparks (DroneView reads
 *   `skid`); piles sliding toward the hole throw dust.
 * - Ejected drones / cargo: a burst at the hole; out in space each piece carries a beacon ring
 *   and blinking light so it reads as something to beam back. A recovered drone flourishes at the
 *   Core; a lost piece fizzles out.
 */
import * as THREE from 'three';
import type { Game } from '../../game/game';
import { Position } from '../../sim/ecs/components';
import { queryEntitiesUnordered, store } from '../../sim/ecs/world';
import { NO_ROOM } from '../../sim/grid/rooms';
import { Pile } from '../../sim/logistics/piles';
import type { VentVector } from '../../sim/atmosphere/atmosphere';
import { airLevel, airLook, type AirLook } from '../airLook';
import type { CameraRig } from '../cameraRig';
import { DashLines } from '../effects/dashLines';
import { glowTexture, type Flashes } from '../effects/flashes';
import type { Particles } from '../effects/particles';
import { RingPool } from '../effects/rings';
import { ITEM_COLORS } from '../itemIcons';
import type { DebrisView } from './debrisView';
import type { DroneView } from './droneView';
import type { StationView } from './stationView';

const BREACH_RED = 0xff3b30;
const AIR = 0xd8f4ff;
const CYAN = 0x5fe3ff;
const DRONE_BEACON = 0x6dffd8;
const CARGO_BEACON = 0xffc95a;
/** Seconds between texture / breach refreshes. */
const REFRESH = 0.1;
/** Breach pulse angular speed (rad/s): a slow ~0.4 Hz throb. */
const PULSE_SPEED = 2.4;

const VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec2 vWorld;
  void main() {
    vUv = uv;
    vec4 w = modelMatrix * vec4(position, 1.0);
    vWorld = w.xz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }`;

/**
 * Premultiplied output (blend ONE, ONE_MINUS_SRC_ALPHA): alpha darkens the floor beneath, rgb
 * adds the haze and the breach glow. Texel: r = dark wash, g = haze, b = breach (0/1), a = room.
 */
const FRAG = /* glsl */ `
  uniform sampler2D uTiles;
  uniform vec2 uSize;
  uniform float uTime;
  uniform float uPulse;
  varying vec2 vUv;
  varying vec2 vWorld;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  void main() {
    vec2 t = vUv * uSize;
    vec4 c = texture2D(uTiles, (floor(t) + 0.5) / uSize);
    if (c.a < 0.5) discard;
    // Soft tile edge so rooms don't end in a hard line at the walls.
    vec2 f = fract(t);
    vec2 e = min(f, 1.0 - f);
    float edge = smoothstep(0.0, 0.08, min(e.x, e.y));
    // Haze: two layers of slow drifting noise.
    float n = noise(vWorld * 0.55 + vec2(uTime * 0.07, uTime * 0.04)) * 0.6 + noise(vWorld * 1.3 - vec2(uTime * 0.05, -uTime * 0.09)) * 0.4;
    vec3 haze = vec3(0.55, 0.8, 1.0) * c.g * (0.012 + 0.05 * n * n);
    vec3 red = vec3(1.0, 0.12, 0.08) * c.b * uPulse * 0.32;
    float a = c.r * (0.85 + 0.15 * edge) + c.b * uPulse * 0.08;
    gl_FragColor = vec4((haze + red) * edge, a);
  }`;

/** The floor air layer: one plane, one RGBA texel per tile. */
class AirFloor {
  readonly mesh: THREE.Mesh;
  readonly width: number;
  readonly height: number;
  private readonly data: Float32Array;
  private readonly tex: THREE.DataTexture;
  private readonly mat: THREE.ShaderMaterial;

  constructor(parent: THREE.Object3D, width: number, height: number, originX: number, originZ: number) {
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
        uSize: { value: new THREE.Vector2(width, height) },
        uTime: { value: 0 },
        uPulse: { value: 0 },
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const geo = new THREE.PlaneGeometry(width, height);
    geo.rotateX(Math.PI / 2);
    const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) uv.setXY(i, (pos.getX(i) + width / 2) / width, (pos.getZ(i) + height / 2) / height);
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mat.side = THREE.DoubleSide;
    this.mesh.position.set(originX + width / 2, 0.012, originZ + height / 2);
    // Under the overlays (renderOrder 20+), over the floor.
    this.mesh.renderOrder = 1;
    this.mesh.frustumCulled = false;
    parent.add(this.mesh);
  }

  clear(): void {
    this.data.fill(0);
  }

  set(i: number, look: AirLook, breach: boolean): void {
    const o = i * 4;
    this.data[o] = look.dark;
    this.data[o + 1] = look.haze;
    this.data[o + 2] = breach ? 1 : 0;
    this.data[o + 3] = 1;
  }

  commit(): void {
    this.tex.needsUpdate = true;
  }

  frame(time: number, pulse: number): void {
    this.mat.uniforms.uTime.value = time;
    this.mat.uniforms.uPulse.value = pulse;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.tex.dispose();
    this.mat.dispose();
    this.mesh.geometry.dispose();
  }
}

interface BreachView {
  room: number;
  hole: number;
  /** Hole centre (world). */
  x: number;
  z: number;
  pressure: number;
  /** Unit direction from the room out through the hole (world x / z). */
  dx: number;
  dz: number;
  /** Room tiles (for the air streaks). */
  tiles: Int32Array | null;
  /** Particle spawn accumulator. */
  acc: number;
}

/** Small blinking glow sprites (ejecta beacons), redrawn each frame. */
class Beacons {
  private readonly pool: THREE.Sprite[] = [];
  private used = 0;
  private readonly parent: THREE.Object3D;
  constructor(parent: THREE.Object3D) {
    this.parent = parent;
  }
  begin(): void {
    this.used = 0;
  }
  draw(x: number, y: number, z: number, color: THREE.Color, size: number): void {
    let s = this.pool[this.used];
    if (!s) {
      s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
      this.pool.push(s);
      this.parent.add(s);
    }
    this.used++;
    s.visible = true;
    s.position.set(x, y, z);
    s.scale.set(size, size, 1);
    (s.material as THREE.SpriteMaterial).color.copy(color);
  }
  end(): void {
    for (let i = this.used; i < this.pool.length; i++) this.pool[i]!.visible = false;
  }
}

export class AirView {
  private readonly game: Game;
  private readonly root = new THREE.Group();
  private floor: AirFloor | null = null;
  private floorGrid: unknown = null;
  /** Rooms + rounded air levels the floor texture was last written for. */
  private floorKey = '';
  private readonly particles: Particles;
  private readonly flashes: Flashes;
  private readonly debris: DebrisView;
  private readonly drones: DroneView;
  private readonly station: StationView;
  private readonly rig: CameraRig;
  private readonly arrows: DashLines;
  private readonly rings: RingPool;
  private readonly flourish: RingPool;
  private readonly beacons: Beacons;
  private readonly offs: (() => void)[] = [];
  private breaches: BreachView[] = [];
  private ejecta: { debris: number; kind: 'drone' | 'cargo' }[] = [];
  /** Last seen pose per ejected piece (the fizzle plays where it was). */
  private readonly lastPose = new Map<number, { x: number; z: number }>();
  /** Expanding rings: recovered drone, sealed hole. */
  private readonly expanding: { x: number; z: number; age: number; life: number; color: number; r: number }[] = [];
  private readonly look: AirLook = { dark: 0, haze: 0 };
  private readonly vent: VentVector = { x: 0, y: 0, strength: 0 };
  private readonly c = new THREE.Color();
  private time = 0;
  private refreshT = 0;
  private sparkT = 0;
  reduceFlash = false;

  constructor(scene: THREE.Scene, game: Game, deps: { particles: Particles; flashes: Flashes; debris: DebrisView; drones: DroneView; station: StationView; rig: CameraRig }) {
    this.game = game;
    this.particles = deps.particles;
    this.flashes = deps.flashes;
    this.debris = deps.debris;
    this.drones = deps.drones;
    this.station = deps.station;
    this.rig = deps.rig;
    scene.add(this.root);
    this.arrows = new DashLines(this.root, 8);
    this.rings = new RingPool(this.root, 8, 0.07);
    this.flourish = new RingPool(this.root, 0, 0.06);
    this.beacons = new Beacons(this.root);
    this.subscribe();
  }

  dispose(): void {
    for (const off of this.offs) off();
    this.floor?.dispose();
  }

  private fi(i: number): number {
    return this.reduceFlash ? i * 0.35 : i;
  }

  private subscribe(): void {
    const ev = this.game.sim.events;
    this.offs.push(
      ev.on('atmo.breach', (e) => {
        this.refreshT = 0;
        this.flashes.spawn(e.x, 0.5, e.z, BREACH_RED, 2.4, 0.45, this.fi(3));
        this.particles.burst(e.x, 0.4, e.z, { count: 30, color: AIR, intensity: 1.2, speed: [2, 7], life: [0.3, 0.8], size: [0.1, 0.25], drag: 2 });
        this.rig.addTraumaLimited('breach', 0.25, 0.3, 0.4);
      }),
      ev.on('atmo.sealed', (e) => {
        this.refreshT = 0;
        this.expanding.push({ x: e.x, z: e.z, age: 0, life: 0.8, color: CYAN, r: 2.2 });
        this.flashes.spawn(e.x, 0.5, e.z, CYAN, 1.6, 0.35, this.fi(2));
      }),
      ev.on('drone.ejected', (e) => this.ejectBurst(e.x, e.z, null)),
      ev.on('pile.ejected', (e) => this.ejectBurst(e.x, e.z, e.items[0]?.item ?? null)),
      ev.on('drone.recovered', (e) => {
        // A flourish at the Core: rings out from the new drone, sparks, the Core bounces.
        this.expanding.push({ x: e.x, z: e.z, age: 0, life: 0.9, color: DRONE_BEACON, r: 2.6 });
        this.expanding.push({ x: e.x, z: e.z, age: -0.15, life: 0.9, color: CYAN, r: 1.6 });
        this.flashes.spawn(e.x, 0.6, e.z, DRONE_BEACON, 2.2, 0.5, this.fi(3.5));
        this.particles.burst(e.x, 0.5, e.z, { count: 36, color: DRONE_BEACON, intensity: 3, speed: [1, 3.5], life: [0.4, 0.9], size: [0.06, 0.14], lift: 1.2, drag: 2 });
        this.station.squashCore(0.6);
        this.refreshT = 0;
      }),
      ev.on('cargo.recovered', () => {
        this.station.squashCore(0.35);
        this.refreshT = 0;
      }),
      ev.on('ejecta.lost', (e) => {
        const p = this.debris.poses.get(e.debris) ?? this.lastPose.get(e.debris);
        this.lastPose.delete(e.debris);
        this.refreshT = 0;
        if (!p) return;
        const col = e.kind === 'drone' ? DRONE_BEACON : CARGO_BEACON;
        this.particles.burst(p.x, 0.4, p.z, { count: 14, color: col, intensity: 1.6, speed: [0.6, 2.2], life: [0.3, 0.7], size: [0.05, 0.12], drag: 2.5 });
        this.particles.burst(p.x, 0.4, p.z, { count: 8, color: 0x9aa3ad, intensity: 0.5, speed: [0.3, 1], life: [0.6, 1.1], size: [0.12, 0.22], lift: 0.5 });
        this.flashes.spawn(p.x, 0.5, p.z, col, 1, 0.2, this.fi(1.2));
      }),
    );
  }

  /** Something blown out of the hole: a rush of air outward, plus the cargo's colour. */
  private ejectBurst(x: number, z: number, item: string | null): void {
    const b = this.nearestBreach(x, z);
    const dir = b ? { x: b.dx, z: b.dz, spread: 0.5 } : undefined;
    this.particles.burst(x, 0.4, z, { count: 26, color: AIR, intensity: 1.4, speed: [3, 8], life: [0.3, 0.7], size: [0.08, 0.2], drag: 1.5, dir });
    if (item) this.particles.burst(x, 0.4, z, { count: 10, color: ITEM_COLORS[item] ?? '#9aa3ad', intensity: 2, speed: [2, 5], life: [0.3, 0.6], size: [0.06, 0.12], dir });
    this.flashes.spawn(x, 0.5, z, AIR, 1.4, 0.25, this.fi(1.8));
    this.rig.addTraumaLimited('breach', 0.12, 0.3, 0.4);
  }

  private nearestBreach(x: number, z: number): BreachView | null {
    let best: BreachView | null = null;
    let d = Infinity;
    for (const b of this.breaches) {
      const dd = (b.x - x) ** 2 + (b.z - z) ** 2;
      if (dd < d) {
        d = dd;
        best = b;
      }
    }
    return best;
  }

  update(dt: number, paused: boolean): void {
    this.time += dt;
    const sdt = paused ? 0 : dt;
    this.refreshT -= dt;
    if (this.refreshT <= 0) {
      this.refreshT = REFRESH;
      this.refresh();
    }
    const pulse = 0.5 + 0.5 * Math.sin(this.time * PULSE_SPEED);
    this.floor?.frame(this.time, this.breaches.length > 0 ? pulse : 0);
    this.updateBreaches(sdt, pulse);
    this.updateEjecta();
    this.flourish.begin();
    for (let i = this.expanding.length - 1; i >= 0; i--) {
      const e = this.expanding[i]!;
      e.age += dt;
      if (e.age < 0) continue;
      const k = e.age / e.life;
      if (k >= 1) {
        this.expanding.splice(i, 1);
        continue;
      }
      this.flourish.draw(e.x, e.z, 0.3 + (e.r - 0.3) * (1 - (1 - k) ** 3), e.color, 2.4 * (1 - k), 0, 0.06);
    }
    this.flourish.end();
  }

  // ------------------------------------------------------------------ refresh (10 Hz)

  private ensureFloor(): AirFloor {
    const st = this.game.station;
    if (this.floor && this.floorGrid === st.grid) return this.floor;
    this.floor?.dispose();
    this.floor = new AirFloor(this.root, st.grid.width, st.grid.height, st.originX, st.originZ);
    this.floorGrid = st.grid;
    this.floorKey = '';
    return this.floor;
  }

  /** Rebuild the floor texture and the breach / ejecta lists from the sim. */
  private refresh(): void {
    const g = this.game;
    const st = g.station;
    const atmo = st.atmosphere;
    const floor = this.ensureFloor();
    const list = g.breach.breaches();
    const breached = new Set<number>();
    const prev = this.breaches;
    this.breaches = list.map((b) => {
      breached.add(b.room);
      const old = prev.find((p) => p.room === b.room);
      const dir = this.holeDirection(b.room, b.tile, b.x, b.z);
      return { room: b.room, hole: b.tile, x: b.x, z: b.z, pressure: b.pressure, dx: dir.x, dz: dir.z, tiles: st.rooms.getRoom(b.room)?.tiles ?? null, acc: old?.acc ?? 0 };
    });
    // Rewrite the texture only when a room's look changed (levels in 1% steps) or rooms changed.
    let key = `${st.grid.structureVersion}|${st.grid.version}`;
    for (const room of st.rooms.allRooms()) {
      const isBreach = breached.has(room.id);
      if (room.exposed && !isBreach) continue;
      key += `|${room.id}:${Math.round(airLevel(atmo.getPressure(room.id), atmo.getO2Pressure(room.id)) * 100)}${isBreach ? 'b' : ''}`;
    }
    if (key !== this.floorKey) {
      this.floorKey = key;
      floor.clear();
      for (const room of st.rooms.allRooms()) {
        const isBreach = breached.has(room.id);
        // Outdoor platforms (open to space, never sealed): no air look at all.
        if (room.exposed && !isBreach) continue;
        airLook(airLevel(atmo.getPressure(room.id), atmo.getO2Pressure(room.id)), this.look);
        const tiles = room.tiles;
        for (let k = 0; k < tiles.length; k++) floor.set(tiles[k]!, this.look, isBreach);
      }
      floor.commit();
    }
    // Ejected pieces still out there.
    this.ejecta = g.breach.ejectaList().map((e) => ({ debris: e.debris, kind: e.rec.kind }));
    // Skid: drones on a venting room's tiles lean into the push.
    this.updateSkid(breached);
  }

  /** Unit world direction out through a hole: the vent vector on the hole tile, else centre -> hole. */
  private holeDirection(room: number, hole: number, hx: number, hz: number): { x: number; z: number } {
    const st = this.game.station;
    const v = st.atmosphere.getVentVector(hole, this.vent);
    if (v.strength > 0 && (v.x !== 0 || v.y !== 0)) return { x: v.x, z: v.y };
    const r = st.rooms.getRoom(room);
    if (r && r.size > 0) {
      let sx = 0;
      let sz = 0;
      for (let k = 0; k < r.size; k++) {
        const t = r.tiles[k]!;
        sx += st.tileCenterX(st.grid.xOf(t));
        sz += st.tileCenterZ(st.grid.yOf(t));
      }
      const dx = hx - sx / r.size;
      const dz = hz - sz / r.size;
      const l = Math.hypot(dx, dz) || 1;
      return { x: dx / l, z: dz / l };
    }
    return { x: 1, z: 0 };
  }

  private updateSkid(breached: Set<number>): void {
    const skid = this.drones.skid;
    skid.clear();
    if (breached.size === 0) return;
    const st = this.game.station;
    const grid = st.grid;
    const min = this.game.breach.tuning.minPushStrength;
    for (const [eid, p] of this.drones.poses) {
      const tx = st.worldToTileX(p.x);
      const ty = st.worldToTileY(p.z);
      if (!grid.inBounds(tx, ty)) continue;
      const t = grid.index(tx, ty);
      const r = st.rooms.roomId[t];
      if (r === NO_ROOM || !breached.has(r)) continue;
      const v = st.atmosphere.getVentVector(t, this.vent);
      if (v.strength < min) continue;
      skid.set(eid, { x: v.x, z: v.y, k: Math.min(1, v.strength * 2) });
    }
  }

  // ------------------------------------------------------------------ per frame

  private updateBreaches(dt: number, pulse: number): void {
    this.arrows.begin();
    this.rings.begin();
    const st = this.game.station;
    const grid = st.grid;
    for (const b of this.breaches) {
      // Arrow: from inside the room to the hole, pulsing with the floor.
      const ax = b.x - b.dx * 2.6;
      const az = b.z - b.dz * 2.6;
      const tx = b.x - b.dx * 0.55;
      const tz = b.z - b.dz * 0.55;
      const px = -b.dz;
      const pz = b.dx;
      const i = 0.7 + 1.4 * pulse;
      const style = { width: 0.16, y: 0.14 };
      this.arrows.draw(ax, az, tx, tz, BREACH_RED, i, { ...style, dash: 0.5, phase: this.time * 2 });
      for (const side of [-1, 1]) this.arrows.draw(tx, tz, tx - b.dx * 0.6 + px * 0.45 * side, tz - b.dz * 0.6 + pz * 0.45 * side, BREACH_RED, i, style);
      this.rings.draw(b.x, b.z, 0.55 + 0.2 * pulse, BREACH_RED, 1 + 1.5 * pulse, this.time * 2, 0.08);
      if (dt <= 0 || b.pressure < 0.01 || !b.tiles || b.tiles.length === 0) continue;
      // Air streaks toward the hole, more while there is more to vent.
      const k = Math.min(1, b.pressure);
      b.acc += dt * (8 + Math.min(60, b.tiles.length * 1.5)) * k;
      let n = Math.min(12, Math.floor(b.acc));
      b.acc -= n;
      while (n-- > 0) {
        const t = b.tiles[Math.floor(Math.random() * b.tiles.length)]!;
        const v = st.atmosphere.getVentVector(t, this.vent);
        if (v.strength <= 0.01) continue;
        const x = st.tileCenterX(grid.xOf(t)) + (Math.random() - 0.5) * 0.9;
        const z = st.tileCenterZ(grid.yOf(t)) + (Math.random() - 0.5) * 0.9;
        this.particles.burst(x, 0.12 + Math.random() * 0.5, z, {
          count: 1,
          color: AIR,
          intensity: 0.5 + 0.6 * k,
          speed: [2.5 * v.strength + 1.5, 5 * v.strength + 2],
          life: [0.35, 0.7],
          size: [0.05, 0.1],
          lift: 0,
          drag: 0,
          dir: { x: v.x, z: v.y, spread: 0.12 },
        });
      }
      // Jet out of the hole.
      if (Math.random() < dt * 30 * k)
        this.particles.burst(b.x, 0.3, b.z, { count: 2, color: AIR, intensity: 0.9, speed: [4, 9], life: [0.3, 0.8], size: [0.1, 0.22], drag: 1.2, dir: { x: b.dx, z: b.dz, spread: 0.35 } });
    }
    this.arrows.end();
    // Skid sparks under leaning drones, dust off sliding piles.
    this.sparkT -= dt;
    if (dt > 0 && this.sparkT <= 0 && this.breaches.length > 0) {
      this.sparkT = 0.07;
      for (const [eid, s] of this.drones.skid) {
        const p = this.drones.poses.get(eid);
        if (!p) continue;
        this.particles.burst(p.x - s.x * 0.22, 0.05, p.z - s.z * 0.22, { count: 2, color: 0xffc070, intensity: 2.5, speed: [0.8, 2], life: [0.1, 0.25], size: [0.03, 0.06], lift: 0.6, drag: 3, dir: { x: -s.x, z: -s.z, spread: 0.8 } });
      }
      this.pileDust();
    }
  }

  /** Piles in a venting room throw dust as they slide. */
  private pileDust(): void {
    const g = this.game;
    const st = g.station;
    const w = g.sim.world;
    const pos = store(w, Position);
    const rooms = new Set(this.breaches.filter((b) => b.pressure > 0.02).map((b) => b.room));
    if (rooms.size === 0) return;
    for (const eid of queryEntitiesUnordered(w, [Pile, Position])) {
      const x = pos.x[eid]!;
      const z = pos.y[eid]!;
      const tx = st.worldToTileX(x);
      const ty = st.worldToTileY(z);
      if (!st.grid.inBounds(tx, ty)) continue;
      const t = st.grid.index(tx, ty);
      if (!rooms.has(st.rooms.roomId[t]!)) continue;
      const v = st.atmosphere.getVentVector(t, this.vent);
      if (v.strength < g.breach.tuning.minPushStrength) continue;
      this.particles.burst(x, 0.06, z, { count: 2, color: 0x9aa3ad, intensity: 0.6, speed: [0.5, 1.5], life: [0.2, 0.45], size: [0.06, 0.12], drag: 2, dir: { x: -v.x, z: -v.y, spread: 0.9 } });
    }
  }

  /** Beacon ring + blinking light on every ejected piece (they can be beamed back). */
  private updateEjecta(): void {
    this.beacons.begin();
    for (const e of this.ejecta) {
      const p = this.debris.poses.get(e.debris);
      if (!p) continue;
      let last = this.lastPose.get(e.debris);
      if (!last) this.lastPose.set(e.debris, (last = { x: p.x, z: p.z }));
      last.x = p.x;
      last.z = p.z;
      const col = e.kind === 'drone' ? DRONE_BEACON : CARGO_BEACON;
      const ping = (this.time * 0.9 + e.debris * 0.37) % 1;
      this.rings.draw(p.x, p.z, 0.55 + 0.15 * Math.sin(this.time * 3 + e.debris), col, 1.5, this.time * 1.5, 0.06);
      this.rings.draw(p.x, p.z, 0.6 + ping * 1.6, col, 1.4 * (1 - ping), 0, 0.05);
      const on = Math.sin(this.time * 6 + e.debris) > 0.2 ? 1 : 0.15;
      this.c.set(col).multiplyScalar(2.2 * on);
      this.beacons.draw(p.x, 0.85, p.z, this.c, 0.55);
    }
    this.beacons.end();
    this.rings.end();
    if (this.lastPose.size > this.ejecta.length + 16) for (const id of this.lastPose.keys()) if (!this.ejecta.some((e) => e.debris === id)) this.lastPose.delete(id);
  }
}
