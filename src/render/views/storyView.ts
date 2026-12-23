/**
 * Story event visuals in the world (T97 storm, T98 derelict, T99 surge). Read-only over sim
 * state: persistent visuals poll the storyteller's running instances each frame (so they come
 * back after a load); one-shots (trip sparks, caught / lost) come from events.
 *
 * - Storm warning: two dashed band edges from the source toward the Core, an arrow along the
 *   heading and sparse red streaks far out; while active: dense streaks through the station.
 * - Derelict: dashed predicted path entry -> exit with a pulsing entry ring while it is due; once
 *   it arrives a gold ring on the hulk, a red ring that swells with beam overload; caught = gold
 *   burst ring, left = the path fades.
 * - Surge (T99, T112, T145): warning = arcs crawl over the warned generator, faster as the trip
 *   nears, and in the last seconds the station lights and the Core halo stutter (`lightDip`). The
 *   trip: lightning runs out from the generator along the power links, node to node, then jumps to
 *   the buildings that lose power, with sparks where it lands; camera shake, a bloom flash
 *   (`bloomBoost`), a pulse along the floor power reaches (TileTint, path distance), so it reads
 *   even with the generator off screen. While out: the generator arcs, smokes and blinks a red
 *   light; shed buildings stutter and go dark one by one in shed order (BuildingsView cascade).
 *   Recovery: a green sweep along the grid, buildings relight outward, each with a small spark.
 */
import * as THREE from 'three';
import type { Game } from '../../game/game';
import { num, type StoryInstance } from '../../sim/storyteller/storyteller';
import { SIM_HZ } from '../../sim/world';
import type { CameraRig } from '../cameraRig';
import { DashLines } from '../effects/dashLines';
import { glowTexture, type Flashes } from '../effects/flashes';
import { TileTint } from '../effects/tileTint';
import type { Particles } from '../effects/particles';
import { Ring, RingPool } from '../effects/rings';
import { footprintBox } from '../footprints';
import { closestOnSegment } from '../../ui/story/storyLogic';
import type { WorldFx } from '../effects/worldFx';
import type { BuildingsView } from './buildingsView';
import type { DebrisView } from './debrisView';

const STORM_RED = 0xff4a32;
const GOLD = 0xffc95a;
const OVERLOAD_RED = 0xff3b30;
const MAX_STREAKS = 180;
/** Streaks alive while warned / per unit intensity while active. */
const STREAKS_WARN = 22;
const STREAKS_ACTIVE = 110;
/** Seconds a lost derelict's path takes to fade. */
const LOST_FADE = 2.5;

// ---- T112 surge tuning
/** Grid pulse at the trip / power-up sweep on recovery: speed (tiles/s) and colour (linear HDR). */
const SURGE_PULSE_SPEED = 16;
const SURGE_SWEEP_SPEED = 12;
const SURGE_PULSE_COLOR = new THREE.Color(1.0, 1.45, 2.2);
const SURGE_SWEEP_COLOR = new THREE.Color(0.3, 1.5, 0.95);
/** Seconds the pulse's front ring takes to die away after passing the last tile. */
const SURGE_PULSE_FADE = 0.4;
/** Last seconds of the warning in which the station lights stutter. */
const SURGE_WARN_STUTTER = 2.2;
/** Seconds the lights dip (flickering) after the trip / blink on recovery. */
const SURGE_HIT_DIP = 1.1;
const SURGE_RECOVER_BLINK = 0.45;
/** Bloom intensity added at the trip / on recovery (decays at SURGE_BLOOM_DECAY per second). */
const SURGE_BLOOM_HIT = 1.6;
const SURGE_BLOOM_RECOVER = 0.5;
const SURGE_BLOOM_DECAY = 3.5;
/** Camera shake at the trip (own budget: amount, refill per second, burst). */
const SURGE_SHAKE = 0.42;
/** Seconds the power-up cascade stays on after recovery (buildings relighting in a sweep). */
const SURGE_RECOVER_CASCADE = 4;
const SURGE_RED = new THREE.Color(2.6, 0.18, 0.1);
const MAX_BEACONS = 4;
/** Seconds an arc of the trip lasts / between one hop along the grid and the next. */
const SURGE_ARC_LIFE = 0.55;
const SURGE_HOP = 0.09;
const ARC_BLUE = 0xa8e6ff;
const SMOKE = 0x2a2725;

interface Streak {
  alive: boolean;
  /** Along the heading, tiles from the Core (negative = upstream). */
  u: number;
  /** Sideways, tiles. */
  v: number;
  y: number;
  speed: number;
  len: number;
}

/** Fast red streak lines for the storm: one LineSegments, additive, head bright, tail dark. */
class Streaks {
  readonly lines: THREE.LineSegments;
  private readonly pos: Float32Array;
  private readonly col: Float32Array;
  private readonly list: Streak[] = [];

  constructor(scene: THREE.Object3D) {
    this.pos = new Float32Array(MAX_STREAKS * 6);
    this.col = new Float32Array(MAX_STREAKS * 6);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    this.lines = new THREE.LineSegments(
      g,
      new THREE.LineBasicMaterial({ vertexColors: true, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false }),
    );
    this.lines.frustumCulled = false;
    this.lines.renderOrder = 5;
    this.lines.visible = false;
    scene.add(this.lines);
    for (let i = 0; i < MAX_STREAKS; i++) this.list.push({ alive: false, u: 0, v: 0, y: 0, speed: 0, len: 0 });
  }

  /**
   * Advance and redraw. `target` streaks are kept alive (new ones start at the source);
   * `warn`: they fade out before reaching the station. `k`: overall brightness.
   */
  update(dt: number, cx: number, cz: number, dx: number, dz: number, dist: number, spread: number, target: number, warn: boolean, k: number): void {
    let alive = 0;
    for (const s of this.list) if (s.alive) alive++;
    const px = -dz;
    const pz = dx;
    const fadeEnd = warn ? -dist * 0.3 : 14;
    // Spawn a few per frame toward the target count, spread along the first stretch.
    let spawn = Math.min(target - alive, Math.ceil(target * dt * 1.5) + 1);
    for (const s of this.list) {
      if (spawn <= 0) break;
      if (s.alive) continue;
      s.alive = true;
      s.u = -dist - 4 + Math.random() * dist * (warn ? 0.4 : 0.25);
      s.v = (Math.random() * 2 - 1) * spread * 1.25;
      s.y = 0.3 + Math.random() * 1.6;
      s.speed = (warn ? 10 : 16) + Math.random() * 8;
      s.len = 1.2 + Math.random() * 2.4;
      spawn--;
    }
    let n = 0;
    const p = this.pos;
    const c = this.col;
    for (const s of this.list) {
      if (!s.alive) continue;
      s.u += s.speed * dt;
      if (s.u - s.len > fadeEnd) {
        s.alive = false;
        continue;
      }
      // Fade in from the source, out toward the end.
      const fin = Math.min(1, (s.u + dist + 4) / 4);
      const fout = Math.max(0, Math.min(1, (fadeEnd - s.u) / (warn ? dist * 0.3 : 6)));
      const a = fin * fout * k;
      const hx = cx + dx * s.u + px * s.v;
      const hz = cz + dz * s.u + pz * s.v;
      const o = n * 6;
      p[o] = hx;
      p[o + 1] = s.y;
      p[o + 2] = hz;
      p[o + 3] = hx - dx * s.len;
      p[o + 4] = s.y;
      p[o + 5] = hz - dz * s.len;
      c[o] = 2.4 * a;
      c[o + 1] = 0.75 * a;
      c[o + 2] = 0.45 * a;
      c[o + 3] = 0;
      c[o + 4] = 0;
      c[o + 5] = 0;
      n++;
    }
    const g = this.lines.geometry;
    g.setDrawRange(0, n * 2);
    g.attributes.position!.needsUpdate = true;
    g.attributes.color!.needsUpdate = true;
    this.lines.visible = n > 0;
  }

  clear(): void {
    for (const s of this.list) s.alive = false;
    this.lines.visible = false;
  }
}

export class StoryView {
  private readonly scene: THREE.Scene;
  private readonly game: Game;
  private readonly debris: DebrisView;
  private readonly buildings: BuildingsView;
  private readonly particles: Particles;
  private readonly fx: WorldFx;
  private readonly flashes: Flashes;
  private readonly rig: CameraRig;
  private readonly streaks: Streaks;
  private readonly lines: DashLines;
  private readonly entryRing: Ring;
  private readonly hulkRing: Ring;
  private readonly overloadRing: Ring;
  private readonly bursts: RingPool;
  private readonly offs: (() => void)[] = [];
  private time = 0;
  /** Expanding rings (caught derelict, surge trip): x, z, age, life, color, maxRadius. */
  private readonly expanding: { x: number; z: number; age: number; life: number; color: number; r: number }[] = [];
  /** A derelict path still fading after the hulk left: path + seconds left. */
  private lost: { x0: number; z0: number; x1: number; z1: number; t: number } | null = null;
  /** Spark timers per surging generator. */
  private sparkT = 0;
  /** Smoke / arc timer while a generator is out. */
  private smokeT = 0;
  /** Sim-paced render time (stops while paused): surge timers. */
  private stime = 0;
  /** The surge being shown (T112): generator, centre, model height, when it tripped / recovered. */
  private readonly surge = { uid: -1, eid: -1, x: 0, z: 0, h: 1, hitAt: -1e9, endAt: -1e9 };
  /** Generators flickering this frame (reused). */
  private readonly flickerList: number[] = [];
  /** Grid pulse layer (lazily sized to the grid) + its BFS scratch. */
  private pulse: TileTint | null = null;
  private pulseDist: Float32Array | null = null;
  private pulseQueue: Int32Array | null = null;
  private pulseT = 0;
  private pulseMax = 0;
  private pulseSpeed = SURGE_PULSE_SPEED;
  private pulseOn = false;
  /** Red status lights on tripped generators. */
  private readonly beacons: THREE.Sprite[] = [];
  /** Bloom intensity to add this frame (the renderer applies it). */
  bloomBoost = 0;
  /** 0..1: how far the station lights and Core halo dip this frame (the renderer applies it). */
  lightDip = 0;
  /** Reduce-flash accessibility (mirrors the renderer's toggle). */
  reduceFlash = false;

  constructor(scene: THREE.Scene, game: Game, deps: { debris: DebrisView; buildings: BuildingsView; particles: Particles; flashes: Flashes; fx: WorldFx; rig: CameraRig }) {
    this.game = game;
    this.debris = deps.debris;
    this.buildings = deps.buildings;
    this.particles = deps.particles;
    this.fx = deps.fx;
    this.flashes = deps.flashes;
    this.rig = deps.rig;
    this.streaks = new Streaks(scene);
    this.lines = new DashLines(scene, 6);
    this.entryRing = new Ring(scene, 0, 0.1);
    this.hulkRing = new Ring(scene, 10, 0.07);
    this.overloadRing = new Ring(scene, 0, 0.12);
    this.bursts = new RingPool(scene, 0, 0.06);
    for (let i = 0; i < MAX_BEACONS; i++) {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
      sp.visible = false;
      sp.renderOrder = 6;
      scene.add(sp);
      this.beacons.push(sp);
    }
    this.scene = scene;
    this.buildings.onCascade = (x, z, off) => this.cascadeStep(x, z, off);
    this.subscribe();
  }

  dispose(): void {
    for (const off of this.offs) off();
    this.buildings.onCascade = null;
    this.buildings.setCascade(false);
    this.pulse?.dispose();
    for (const b of this.beacons) {
      b.removeFromParent();
      b.material.dispose();
    }
  }

  private subscribe(): void {
    const ev = this.game.sim.events;
    this.offs.push(
      ev.on('storm.started', () => this.rig.addTraumaLimited('story', 0.2, 0.2, 0.3)),
      ev.on('derelict.caught', (e) => {
        this.expanding.push({ x: e.x, z: e.z, age: 0, life: 1.2, color: GOLD, r: 7 });
        this.particles.burst(e.x, 0.8, e.z, { count: 40, color: GOLD, intensity: 3.5, speed: [1, 4], life: [0.6, 1.3], size: [0.1, 0.22], lift: 1, drag: 2 });
      }),
      ev.on('derelict.left', (e) => {
        const d = this.game.storyteller.running('derelict_signal').find((i) => i.uid === e.uid)?.data;
        const pose = this.debris.poses.get(e.eid);
        if (d && pose) this.lost = { x0: pose.x, z0: pose.z, x1: num(d.exitX, pose.x), z1: num(d.exitZ, pose.z), t: LOST_FADE };
        if (pose && e.reason !== 'left') this.flashes.spawn(pose.x, 0.6, pose.z, 0x9aa3ad, 3, 0.5, this.fi(1.5));
      }),
      ev.on('power.surge', (e) => {
        const s = this.trackSurge(e.uid, e.eid, e.x, e.z);
        s.hitAt = this.stime;
        const y = Math.max(0.8, s.h * 0.7);
        this.fx.sparks.burst(s.x, y, s.z, { count: 110, color: 0xffd27a, intensity: 5, speed: [3, 9], life: [0.4, 1.2], up: 0.6, width: 0.022 });
        this.fx.sparks.burst(s.x, y, s.z, { count: 40, color: ARC_BLUE, intensity: 5, speed: [2, 6], life: [0.15, 0.4], up: 0.4 });
        for (let i = 0; i < 8; i++) this.fx.smoke.puff(s.x, y, s.z, { color: SMOKE, alpha: 0.55, size: [0.3, 1.6], life: [1.2, 2.2], vy: 1.1, jitter: 0.8 });
        this.chainLightning(e.eid, s.x, y, s.z);
        this.rig.addTraumaLimited('surge', SURGE_SHAKE, 0.15, SURGE_SHAKE + 0.05);
        this.bloomBoost = Math.max(this.bloomBoost, SURGE_BLOOM_HIT * (this.reduceFlash ? 0.3 : 1));
        this.firePulse(e.eid, SURGE_PULSE_COLOR, SURGE_PULSE_SPEED);
      }),
      ev.on('power.surgeEnded', (e) => {
        const s = this.surge;
        if (s.uid === e.uid) s.endAt = this.stime;
        if (!e.restored) return;
        const c = s.uid === e.uid ? s : this.genCentre(e.eid, NaN, NaN);
        if (!Number.isFinite(c.x)) return;
        this.fx.sparks.burst(c.x, 0.8, c.z, { count: 30, color: 0x8dffc0, intensity: 3.5, speed: [1, 3], life: [0.4, 0.9], up: 0.9 });
        this.rig.addTraumaLimited('surge', 0.08, 0.15, SURGE_SHAKE + 0.05);
        this.bloomBoost = Math.max(this.bloomBoost, SURGE_BLOOM_RECOVER * (this.reduceFlash ? 0.3 : 1));
        this.firePulse(e.eid, SURGE_SWEEP_COLOR, SURGE_SWEEP_SPEED);
      }),
    );
  }

  private fi(i: number): number {
    return this.reduceFlash ? i * 0.35 : i;
  }

  /** A generator's footprint centre (world), else the given point. */
  private genCentre(eid: number, x: number, z: number): { x: number; z: number } {
    const fp = this.game.station.grid.getBuilding(eid);
    if (!fp) return { x, z };
    const b = footprintBox(this.game, fp, 0, eid);
    return { x: b.x, z: b.z };
  }

  update(dt: number, paused: boolean): void {
    this.time += dt;
    const sdt = paused ? 0 : dt;
    this.stime += sdt;
    this.lines.begin();
    this.updateStorm(sdt);
    this.updateDerelict(dt);
    this.updateSurge(sdt);
    this.lines.end();
    this.bursts.begin();
    for (let i = this.expanding.length - 1; i >= 0; i--) {
      const e = this.expanding[i]!;
      e.age += dt;
      const k = e.age / e.life;
      if (k >= 1) {
        this.expanding.splice(i, 1);
        continue;
      }
      this.bursts.draw(e.x, e.z, 0.5 + (e.r - 0.5) * (1 - (1 - k) ** 3), e.color, 2.5 * (1 - k), 0, 0.06);
    }
    this.bursts.end();
  }

  // ------------------------------------------------------------------ T97 storm

  private updateStorm(dt: number): void {
    const g = this.game;
    const inst = g.storyteller.running('debris_storm')[0];
    if (!inst) {
      this.streaks.clear();
      return;
    }
    const d = inst.data;
    const dx = num(d.dirX, 1);
    const dz = num(d.dirZ, 0);
    const spread = num(d.spread, 5);
    const dist = Math.hypot(g.coreX - num(d.fromX, g.coreX), g.coreZ - num(d.fromZ, g.coreZ)) || 30;
    const warn = inst.phase === 'warning';
    const cx = g.coreX;
    const cz = g.coreZ;
    const target = warn ? STREAKS_WARN : Math.min(MAX_STREAKS, Math.round(STREAKS_ACTIVE * Math.sqrt(Math.max(0.5, inst.intensity))));
    this.streaks.update(dt, cx, cz, dx, dz, dist, spread, target, warn, warn ? 0.55 : 1);

    // Band edges (dashes marching toward the station) + an arrow along the heading.
    const px = -dz;
    const pz = dx;
    const pulse = 0.65 + 0.35 * Math.sin(this.time * 5);
    const edgeI = warn ? 1.1 * pulse : 0.35;
    const phase = this.time * 1.6;
    for (const side of [-1, 1]) {
      const ox = px * spread * side;
      const oz = pz * spread * side;
      this.lines.draw(cx - dx * dist + ox, cz - dz * dist + oz, cx + dx * 3 + ox, cz + dz * 3 + oz, STORM_RED, edgeI, { width: 0.12, dash: 1.4, phase, y: 0.1 });
    }
    if (warn) {
      const ax = cx - dx * dist * 0.55;
      const az = cz - dz * dist * 0.55;
      const tx = ax + dx * 2;
      const tz = az + dz * 2;
      const style = { width: 0.32, y: 0.12 };
      const ai = 1.6 * pulse;
      this.lines.draw(ax - dx * 4, az - dz * 4, tx, tz, STORM_RED, ai, style);
      for (const side of [-1, 1])
        this.lines.draw(tx, tz, tx - dx * 1.8 + px * 1.5 * side, tz - dz * 1.8 + pz * 1.5 * side, STORM_RED, ai, style);
    }
  }

  // ------------------------------------------------------------------ T98 derelict

  private updateDerelict(dt: number): void {
    const g = this.game;
    const inst = g.storyteller.running('derelict_signal')[0];
    let hulk = false;
    if (inst && !inst.data.caught) {
      const d = inst.data;
      const ex = num(d.entryX, 0);
      const ez = num(d.entryZ, 0);
      const xx = num(d.exitX, ex);
      const xz = num(d.exitZ, ez);
      const phase = this.time * 1.2;
      if (inst.phase === 'warning') {
        const pulse = 0.6 + 0.4 * Math.sin(this.time * 4);
        this.lines.draw(ex, ez, xx, xz, GOLD, 1.3 * pulse + 0.4, { width: 0.14, dash: 1.2, phase, y: 0.1 });
        // Sonar ping where it will pass closest to the Core (the entry itself is off screen).
        const c = closestOnSegment(ex, ez, xx, xz, g.coreX, g.coreZ);
        const ping = (this.time * 0.8) % 1;
        this.entryRing.set(c.x, c.z, 1 + ping * 3.5, GOLD, 2.2 * (1 - ping), 0);
      } else {
        this.entryRing.hide();
        const eid = num(d.eid, -1);
        const p = this.debris.poses.get(eid);
        if (p) {
          hulk = true;
          // Remaining path from where it is now.
          this.lines.draw(p.x, p.z, xx, xz, GOLD, 0.55, { width: 0.1, dash: 1.2, phase, y: 0.1 });
          const r = this.radiusOf(eid) + 0.7;
          this.hulkRing.set(p.x, p.z, r + 0.12 * Math.sin(this.time * 3), GOLD, 1.8, this.time * 0.6);
          const lock = g.salvage.tractor.locks.get(eid);
          const over = lock ? Math.min(1, lock.overload / Math.max(0.01, g.salvage.tuning.beamBreakTime)) : 0;
          if (over > 0) {
            const blink = 0.5 + 0.5 * Math.sin(this.time * (10 + over * 20));
            this.overloadRing.set(p.x, p.z, r + 0.35 + over * 0.8, OVERLOAD_RED, (1.2 + 2.5 * over) * (0.5 + 0.5 * blink), 0);
          } else this.overloadRing.hide();
        }
      }
    } else this.entryRing.hide();
    if (!hulk) {
      this.hulkRing.hide();
      this.overloadRing.hide();
    }
    if (this.lost) {
      this.lost.t -= dt;
      if (this.lost.t <= 0) this.lost = null;
      else {
        const l = this.lost;
        this.lines.draw(l.x0, l.z0, l.x1, l.z1, 0x9aa3ad, 0.8 * (l.t / LOST_FADE), { width: 0.1, dash: 1.2, y: 0.1 });
      }
    }
  }

  private radiusOf(id: number): number {
    const d = this.game.salvage.field.get(id);
    if (!d) return 2;
    const s = d.def.shape;
    return s.kind === 'ball' ? s.radius : Math.hypot(s.halfX, s.halfZ);
  }

  // ------------------------------------------------------------------ T99 surge

  private updateSurge(dt: number): void {
    const g = this.game;
    const flicker = this.flickerList;
    flicker.length = 0;
    this.sparkT -= dt;
    this.smokeT -= dt;
    const spark = this.sparkT <= 0 && dt > 0;
    const smoke = this.smokeT <= 0 && dt > 0;
    let dip = 0;
    let beacon = 0;
    let cascade: StoryInstance | null = null;
    for (const inst of g.storyteller.running('power_surge')) {
      const eid = num(inst.data.eid, -1);
      if (eid < 0) continue;
      const warn = inst.phase === 'warning';
      if (warn) flicker.push(eid);
      const s = this.trackSurge(inst.uid, eid, num(inst.data.x, NaN), num(inst.data.z, NaN));
      if (!Number.isFinite(s.x)) continue;
      if (warn) {
        // The last seconds: the station's lights stutter, harder as the trip nears.
        const left = (inst.startTick - g.sim.tick) / SIM_HZ;
        const k = 1 - left / SURGE_WARN_STUTTER;
        if (k > 0) {
          const n = Math.sin(this.time * 29) + Math.sin(this.time * 47.3 + 1.3) * 0.8;
          if (n > 1.25 - k * 0.7) dip = Math.max(dip, 0.2 + 0.4 * Math.min(1, k));
        }
      } else {
        cascade = inst;
        // Red status light, blinking.
        if (beacon < MAX_BEACONS) {
          const b = this.beacons[beacon++]!;
          const on = Math.sin(this.time * 7) > -0.2 ? 1 : 0.15;
          b.position.set(s.x, s.h + 0.35, s.z);
          b.scale.setScalar(0.34 + 0.06 * on);
          b.material.color.copy(SURGE_RED).multiplyScalar(on * (this.reduceFlash ? 0.6 : 1));
          b.visible = true;
        }
        // Lights dip at the trip, flickering back up.
        const since = this.stime - s.hitAt;
        if (since >= 0 && since < SURGE_HIT_DIP && s.uid === inst.uid) {
          const d = 1 - since / SURGE_HIT_DIP;
          const flick = Math.sin(this.time * 53) > -0.35 ? 1 : 0.35;
          dip = Math.max(dip, d * flick);
        }
      }
      if (spark) {
        this.casingArc(s, warn ? 1 : 0.7);
        if (warn) this.fx.sparks.burst(s.x + (Math.random() - 0.5) * 1.2, s.h * 0.8, s.z + (Math.random() - 0.5) * 1.2, { count: 7, color: ARC_BLUE, intensity: 4, speed: [1, 3], life: [0.15, 0.4], up: 0.5 });
      }
      if (smoke && !warn) this.fx.smoke.puff(s.x + (Math.random() - 0.5) * 0.6, s.h * 0.85, s.z, { color: SMOKE, alpha: 0.5, size: [0.25, 1.3], life: [1.4, 2.4], vy: 1, jitter: 0.2 });
    }
    if (spark) this.sparkT = flicker.length > 0 ? 0.08 + Math.random() * 0.22 : 0.35 + Math.random() * 0.8;
    if (smoke) this.smokeT = 0.15 + Math.random() * 0.2;
    for (let i = beacon; i < MAX_BEACONS; i++) this.beacons[i]!.visible = false;
    this.buildings.setFlicker(flicker);

    // Recovery: a short blink as the power comes back.
    const s = this.surge;
    const back = this.stime - s.endAt;
    if (back >= 0 && back < SURGE_RECOVER_BLINK) dip = Math.max(dip, (Math.sin(this.time * 60) > 0 ? 0.3 : 0) * (1 - back / SURGE_RECOVER_BLINK));
    // Cascade: shed buildings die one by one while out, relight in a sweep after.
    if (cascade) this.buildings.setCascade(true, s.eid, s.x, s.z);
    else this.buildings.setCascade(back >= 0 && back < SURGE_RECOVER_CASCADE, s.eid, s.x, s.z);

    this.lightDip = this.reduceFlash ? dip * 0.35 : dip;
    this.bloomBoost = Math.max(0, this.bloomBoost - SURGE_BLOOM_DECAY * dt);
    this.updatePulse(dt);
  }

  /** A short arc from one edge of the generator's casing to another, over its top. */
  private casingArc(s: { x: number; z: number; h: number }, k: number): void {
    const a = Math.random() * Math.PI * 2;
    const b = a + 1.2 + Math.random() * 2.4;
    const at = (t: number, y: number) => ({ x: s.x + Math.cos(t) * 0.95, y, z: s.z + Math.sin(t) * 0.95 });
    this.fx.arcs.strike(at(a, s.h * (0.2 + 0.7 * Math.random())), at(b, s.h * (0.6 + 0.5 * Math.random())), { life: 0.12 + Math.random() * 0.12, width: 0.02 * (0.6 + k), intensity: 3.5 * k, jag: 0.2 });
  }

  /**
   * The trip: lightning from the generator to the nearest power node of its grid, on along the
   * links, and from each node to the buildings around it, one hop after another.
   */
  private chainLightning(gen: number, x: number, y: number, z: number): void {
    const g = this.game;
    const net = g.power.networkOf(gen)?.id ?? -1;
    if (net < 0) return;
    const at = new Map<number, { x: number; y: number; z: number }>();
    for (const n of g.power.nodes()) {
      const fp = n.network === net ? g.station.grid.getBuilding(n.id) : undefined;
      if (!fp) continue;
      const b = footprintBox(g, fp, 0, n.id);
      at.set(n.id, { x: b.x, y: b.height * 0.9, z: b.z });
    }
    const from = { x, y, z };
    const d2 = (p: { x: number; z: number }, q: { x: number; z: number }): number => (p.x - q.x) ** 2 + (p.z - q.z) ** 2;
    const start = [...at.entries()].sort((p, q) => d2(p[1], from) - d2(q[1], from))[0];
    if (!start) return;
    const land = (p: { x: number; y: number; z: number }, n: number) => (): void => this.fx.sparks.burst(p.x, p.y, p.z, { count: n, color: ARC_BLUE, intensity: 4.5, speed: [1.5, 4.5], life: [0.25, 0.7], up: 0.5 });
    const hop = new Map([[start[0], 1]]);
    this.fx.arcs.strike(from, start[1], { life: SURGE_ARC_LIFE, width: 0.05, intensity: 5, onStrike: land(start[1], 16) });
    const links = g.power.links();
    const queue = [start[0]];
    for (const id of queue) {
      for (const [a, b] of links) {
        const next = a === id ? b : b === id ? a : -1;
        const to = at.get(next);
        if (!to || hop.has(next)) continue;
        hop.set(next, hop.get(id)! + 1);
        queue.push(next);
        this.fx.arcs.strike(at.get(id)!, to, { life: SURGE_ARC_LIFE, width: 0.045, intensity: 4.5, delay: hop.get(id)! * SURGE_HOP, onStrike: land(to, 14) });
      }
    }
    // Then from the nearest node to each building on the grid.
    for (const eid of g.power.buildings()) {
      if (eid === gen || at.has(eid) || g.power.networkOf(eid)?.id !== net) continue;
      const fp = g.station.grid.getBuilding(eid);
      if (!fp) continue;
      const box = footprintBox(g, fp, 0, eid);
      const to = { x: box.x, y: box.height * 0.8, z: box.z };
      let near = start[0];
      for (const id of hop.keys()) if (d2(at.get(id)!, to) < d2(at.get(near)!, to)) near = id;
      this.fx.arcs.strike(at.get(near)!, to, { life: SURGE_ARC_LIFE * 0.7, width: 0.028, intensity: 3.5, delay: hop.get(near)! * SURGE_HOP + Math.random() * 0.1, onStrike: land(to, 9) });
    }
  }

  /** The surge being shown: (re)fill it for `uid` (centre + model height cached per surge). */
  private trackSurge(uid: number, eid: number, x: number, z: number): typeof this.surge {
    const s = this.surge;
    if (s.uid === uid && s.eid === eid) return s;
    s.uid = uid;
    s.eid = eid;
    s.hitAt = -1e9;
    s.endAt = -1e9;
    const fp = this.game.station.grid.getBuilding(eid);
    if (fp) {
      const b = footprintBox(this.game, fp, 0, eid);
      s.x = b.x;
      s.z = b.z;
      s.h = b.height;
    } else {
      s.x = x;
      s.z = z;
      s.h = 1;
    }
    return s;
  }

  /**
   * Start an electric pulse along the floor power reaches, out from the generator's footprint
   * (path distance over the coverage map, so it rounds walls and passes doors). Runs once per
   * trip / recovery; the frame update only moves uniforms.
   */
  private firePulse(eid: number, color: THREE.Color, speed: number): void {
    const g = this.game;
    const st = g.station;
    const grid = st.grid;
    const fp = grid.getBuilding(eid);
    if (!fp) return;
    const W = grid.width;
    const N = grid.size;
    if (!this.pulse || this.pulse.width !== W || this.pulse.height !== grid.height || this.pulse.mesh.position.x !== st.originX + W / 2 || this.pulse.mesh.position.z !== st.originZ + grid.height / 2) {
      this.pulse?.dispose();
      this.pulse = new TileTint(this.scene, W, grid.height, st.originX, st.originZ, { y: 0.06, opacity: 0.05, renderOrder: 22, depthTest: true });
      this.pulseDist = new Float32Array(N);
      this.pulseQueue = new Int32Array(N);
    }
    const tint = this.pulse;
    const d = this.pulseDist!;
    const q = this.pulseQueue!;
    const cover = g.power.coverage();
    d.fill(-1);
    let tail = 0;
    for (let y = fp.y; y < fp.y + fp.h; y++)
      for (let x = fp.x; x < fp.x + fp.w; x++) {
        if (!grid.inBounds(x, y)) continue;
        const i = grid.index(x, y);
        d[i] = 0;
        q[tail++] = i;
      }
    let head = 0;
    let max = 0;
    while (head < tail) {
      const i = q[head++]!;
      const v = d[i]! + 1;
      const x = i % W;
      for (let k = 0; k < 4; k++) {
        const n = k === 0 ? (x > 0 ? i - 1 : -1) : k === 1 ? (x < W - 1 ? i + 1 : -1) : k === 2 ? i - W : i + W;
        if (n < 0 || n >= N || d[n]! >= 0 || cover[n]! < 0) continue;
        d[n] = v;
        if (v > max) max = v;
        q[tail++] = n;
      }
    }
    tint.clear();
    for (let i = 0; i < N; i++) {
      if (d[i]! < 0) d[i] = max + 1;
      else tint.set(i, color, 1);
    }
    tint.commit();
    tint.setDistances(d);
    tint.setLate(max + 0.5, 0);
    this.pulseMax = max;
    this.pulseSpeed = speed;
    this.pulseT = 0;
    this.pulseOn = true;
    tint.visible = true;
  }

  private updatePulse(dt: number): void {
    const tint = this.pulse;
    if (!tint || !this.pulseOn) return;
    this.pulseT += dt;
    const front = this.pulseT * this.pulseSpeed;
    const over = (front - this.pulseMax - 2) / this.pulseSpeed;
    if (over > SURGE_PULSE_FADE) {
      this.pulseOn = false;
      tint.visible = false;
      return;
    }
    tint.reveal = front;
    const k = over <= 0 ? 1 : Math.max(0, 1 - over / SURGE_PULSE_FADE);
    tint.ring = (this.reduceFlash ? 0.6 : 1.4) * k;
    // The wake behind the front fades out as it travels.
    tint.fade = k * Math.max(0.25, 1 - this.pulseT * 0.6);
  }

  /** A building caught up with the sim in the cascade: a dying spark, or a power-up pop. */
  private cascadeStep(x: number, z: number, off: boolean): void {
    if (off) {
      this.fx.sparks.burst(x, 0.8, z, { count: 9, color: 0xffa040, intensity: 3.5, speed: [1, 2.8], life: [0.25, 0.6], up: 0.6 });
    } else {
      this.fx.sparks.burst(x, 0.7, z, { count: 8, color: 0x8dffe0, intensity: 3, speed: [0.8, 2], life: [0.3, 0.6], up: 0.9 });
    }
  }
}
