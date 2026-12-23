/**
 * Ground drones: a small robot per drone, interpolated between sim ticks, facing its heading. It
 * floats a hand's breadth over the floor on its thrusters and leans into its way.
 * Shows what it carries (item icon), a work beam + sparks while building / repairing /
 * deconstructing, a charging glow, and a blinking red light when its battery is low.
 * A drone pushed by a venting breach (T102; `skid`, set by AirView) leans into the push; its
 * slide itself is the interpolated sim position.
 */
import * as THREE from 'three';
import type { Game } from '../../game/game';
import { Drone } from '../../sim/drones/drone';
import { Battery, Position } from '../../sim/ecs/components';
import { store } from '../../sim/ecs/world';
import { loadModel, normalizedClone, placeholderRoot } from '../assets';
import { HighlightBoxes, type BoxSpec } from '../effects/highlightBoxes';
import type { Particles } from '../effects/particles';
import { glowTexture } from '../effects/flashes';
import { itemIconTexture } from '../itemIcons';
import { lerpAngle } from './debrisView';

const FALLBACK_MODEL = 'models/robots/drone.glb';
/** Height it floats at, how far that swings, and its forward lean while moving (radians). */
const HOVER = { y: 0.09, swing: 0.02, lean: 0.2 };
/** Middle of the status light and of the cargo icon. */
const LIGHT_Y = 0.66;
const CARGO_Y = 0.98;

/** Drone counter highlight: a soft outline (kept under 1 so it doesn't bloom over the drone). */
const HIGHLIGHT = new THREE.Color(0.3, 0.72, 0.9);

const WORK_COLORS = { build: 0x5fe3ff, repair: 0x6dff9a, deconstruct: 0xff8a3a } as const;

interface DroneObj {
  root: THREE.Group;
  body: THREE.Object3D;
  cargo: THREE.Sprite;
  cargoItem: string;
  light: THREE.Sprite;
  glow: THREE.Sprite;
  beam: THREE.Line;
  yaw: number;
  /** Eased 0..1 amount of moving (the sim's 'move' flag flickers for a tick at waypoints). */
  bob: number;
  sparkT: number;
  /** Eased lean (radians about x / z) while skidding. */
  leanX: number;
  leanZ: number;
}

export class DroneView {
  readonly group = new THREE.Group();
  /** Interpolated drone positions this frame (picking, panels). */
  readonly poses = new Map<number, { x: number; z: number }>();
  private readonly posePool: { x: number; z: number }[] = [];
  private readonly seen = new Set<number>();
  private readonly objs = new Map<number, DroneObj>();
  private model: THREE.Object3D | null = null;
  private readonly game: Game;
  private readonly particles: Particles;
  private time = 0;
  /** Drones being pushed toward a breach: push direction (world x / z, unit) and strength 0..1. */
  readonly skid = new Map<number, { x: number; z: number; k: number }>();
  /** Outline every drone (e.g. while the drone counter is hovered). */
  highlightAll = false;
  private readonly highlight: HighlightBoxes;
  private readonly highlightList: BoxSpec[] = [];

  constructor(scene: THREE.Scene, game: Game, particles: Particles) {
    this.game = game;
    this.particles = particles;
    scene.add(this.group);
    this.highlight = new HighlightBoxes(this.group, 64, { fill: 0.025, edge: 0.45, pulseSpeed: 3, pulseDepth: 0.2 });
  }

  /** Glowing box over every drone while `highlightAll` is set (re-placed every frame: they move). */
  private updateHighlight(dt: number): void {
    if (!this.highlightAll) {
      this.highlight.clear();
      return;
    }
    const list = this.highlightList;
    list.length = 0;
    for (const p of this.poses.values()) list.push({ x: p.x, z: p.z, w: 0.68, d: 0.68, height: 0.75, color: HIGHLIGHT });
    this.highlight.set(list);
    this.highlight.update(dt);
  }

  async load(): Promise<void> {
    const def = this.game.sim.registry.robots.tryGet(this.game.drones.tuning.robot);
    this.model = (await loadModel(def?.model ?? FALLBACK_MODEL)) ?? placeholderRoot(0x9fb3c8);
  }

  private make(): DroneObj {
    const root = new THREE.Group();
    const body = normalizedClone(this.model ?? placeholderRoot(0x9fb3c8), { size: 0.55 });
    body.rotation.order = 'YXZ'; // heading first, then the lean along it
    body.traverse((o) => (o.castShadow = true));
    const cargo = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthWrite: false }));
    cargo.scale.setScalar(0.38);
    cargo.position.y = CARGO_Y;
    cargo.visible = false;
    const light = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: glowTexture(), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }),
    );
    light.scale.setScalar(0.32);
    light.position.y = LIGHT_Y;
    const glow = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: glowTexture(), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }),
    );
    glow.scale.setScalar(1.1);
    glow.position.y = 0.2;
    glow.visible = false;
    const beamGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
    const beam = new THREE.Line(
      beamGeo,
      new THREE.LineBasicMaterial({ color: 0x5fe3ff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    beam.frustumCulled = false;
    beam.visible = false;
    root.add(body, cargo, light, glow);
    this.group.add(root, beam);
    return { root, body, cargo, cargoItem: '', light, glow, beam, yaw: 0, bob: 0, sparkT: 0, leanX: 0, leanZ: 0 };
  }

  update(alpha: number, dt: number): void {
    this.time += dt;
    const g = this.game;
    const w = g.sim.world;
    const pos = store(w, Position);
    const dr = store(w, Drone);
    const bat = store(w, Battery);
    const low = g.drones.tuning.lowBattery;
    const seen = this.seen;
    seen.clear();
    this.poses.clear();
    for (const eid of g.drones.drones()) {
      seen.add(eid);
      let o = this.objs.get(eid);
      if (!o) {
        o = this.make();
        this.objs.set(eid, o);
        o.root.scale.setScalar(0.01);
      }
      const m = dr.mind[eid];
      const x = dr.prevX[eid]! + (pos.x[eid]! - dr.prevX[eid]!) * alpha;
      const z = dr.prevY[eid]! + (pos.y[eid]! - dr.prevY[eid]!) * alpha;
      let pose = this.posePool[this.poses.size];
      if (!pose) this.posePool.push((pose = { x: 0, z: 0 }));
      pose.x = x;
      pose.z = z;
      this.poses.set(eid, pose);
      o.bob += ((m?.activity === 'move' ? 1 : 0) - o.bob) * (1 - Math.exp(-10 * dt));
      o.root.position.set(x, HOVER.y + HOVER.swing * Math.sin(this.time * 3.1 + eid), z);
      o.root.scale.setScalar(Math.min(1, o.root.scale.x + dt * 4));
      // Skid: it leans with the push, with a little shudder.
      const sk = this.skid.get(eid);
      const shudder = sk ? 1 + 0.25 * Math.sin(this.time * 41 + eid) : 0;
      const wantX = sk ? sk.z * 0.38 * sk.k * shudder : 0;
      const wantZ = sk ? -sk.x * 0.38 * sk.k * shudder : 0;
      const ease = 1 - Math.exp(-12 * dt);
      o.leanX += (wantX - o.leanX) * ease;
      o.leanZ += (wantZ - o.leanZ) * ease;
      o.root.rotation.set(o.leanX, 0, o.leanZ);
      o.yaw = lerpAngle(o.yaw, m?.heading ?? o.yaw, 1 - Math.exp(-12 * dt));
      o.body.rotation.set(o.bob * HOVER.lean, o.yaw, 0);

      // Cargo icon.
      const carry = m?.carry;
      o.cargo.visible = !!carry;
      if (carry && carry.item !== o.cargoItem) {
        const mat = o.cargo.material as THREE.SpriteMaterial;
        mat.map = itemIconTexture(carry.item);
        mat.needsUpdate = true;
        o.cargoItem = carry.item;
      }
      if (carry) o.cargo.position.y = CARGO_Y + Math.sin(this.time * 4 + eid) * 0.04;

      // Status light: cyan ok, amber charging, red blink when low/flat.
      const frac = (bat.capacity[eid] ?? 0) > 0 ? bat.charge[eid]! / bat.capacity[eid]! : 0;
      const lm = o.light.material as THREE.SpriteMaterial;
      if (frac < low) {
        const rate = frac <= 0 ? 10 : 4;
        const on = Math.sin(this.time * rate * Math.PI) > 0 ? 1 : 0.15;
        lm.color.setRGB(3 * on, 0.25 * on, 0.15 * on);
        o.light.scale.setScalar(0.42);
      } else if (m?.activity === 'charge') {
        lm.color.setRGB(0.6, 2.4, 0.9);
        o.light.scale.setScalar(0.3 + 0.08 * Math.sin(this.time * 6));
      } else {
        lm.color.setRGB(0.4, 1.6, 2.2);
        o.light.scale.setScalar(0.26);
      }

      // Charging glow.
      o.glow.visible = m?.activity === 'charge';
      if (o.glow.visible) (o.glow.material as THREE.SpriteMaterial).color.setRGB(0.2, 0.9 + 0.3 * Math.sin(this.time * 5), 0.4);

      // Work beam + sparks.
      const act = m?.activity;
      const working = act === 'build' || act === 'repair' || act === 'deconstruct';
      o.beam.visible = working;
      if (working && m) {
        const col = WORK_COLORS[act];
        const attr = o.beam.geometry.attributes.position as THREE.BufferAttribute;
        attr.setXYZ(0, x, 0.32, z);
        attr.setXYZ(1, m.wx, 0.25 + 0.1 * Math.sin(this.time * 20), m.wy);
        attr.needsUpdate = true;
        const bm = o.beam.material as THREE.LineBasicMaterial;
        bm.color.set(col).multiplyScalar(2 + Math.sin(this.time * 30));
        o.sparkT -= dt;
        if (o.sparkT <= 0) {
          o.sparkT = 0.09;
          this.particles.burst(m.wx, 0.3, m.wy, { count: 3, color: col, intensity: 3, speed: [0.6, 2], life: [0.15, 0.35], size: [0.05, 0.1], lift: 1 });
        }
      }
    }
    for (const [eid, o] of this.objs) {
      if (seen.has(eid)) continue;
      this.group.remove(o.root, o.beam);
      this.objs.delete(eid);
    }
    this.updateHighlight(dt);
  }
}
