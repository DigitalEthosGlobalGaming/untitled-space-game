/**
 * Production machines in the world (T104-T106). Read-only over sim state: machine states are
 * polled a few times a second (`game.production.state`), one-shots come from events.
 *
 * - Smelter: an orange glow on it while it works, flickering a little.
 * - Fabricator: a work light that blinks while it crafts (steady amber while it waits for input).
 * - Recycler: a green glow pulsing on top while it breaks an item down.
 * - Combustion generator: a smoke puff from its stack every second or so while it burns.
 * - Output pops: the items a smelt / craft gives pop up off the machine as icons and fade.
 * - Generator fire (T106): flames and smoke on the building, a flickering red glow and a pulsing
 *   red outline (the warning) until 'generator.fireOut', when the smoke clears in one last puff.
 */
import * as THREE from 'three';
import type { Game } from '../../game/game';
import type { MachineKind } from '../../sim/production/production';
import type { CameraRig } from '../cameraRig';
import { glowTexture, type Flashes } from '../effects/flashes';
import { HighlightBoxes, type BoxSpec } from '../effects/highlightBoxes';
import type { Particles } from '../effects/particles';
import { footprintBox } from '../footprints';
import { ITEM_COLORS, itemIconTexture } from '../itemIcons';

const POLL = 0.2;
const SMELT_GLOW = new THREE.Color(2.4, 0.9, 0.25);
const FAB_ON = new THREE.Color(0.5, 2.2, 2.6);
const FAB_WAIT = new THREE.Color(1.2, 0.75, 0.15);
const RECYCLE_GLOW = new THREE.Color(0.6, 2.4, 0.9);
const FIRE_GLOW = new THREE.Color(2.8, 0.7, 0.15);
const FIRE_RED = new THREE.Color(1.6, 0.25, 0.1);
const FLAME = 0xff7a2a;
const FLAME_HOT = 0xffd27a;
const SMOKE = 0x7d7873;
const POP_LIFE = 1.1;

interface MachineFx {
  kind: MachineKind;
  x: number;
  z: number;
  /** Model top (world y). */
  top: number;
  /** Footprint size (world). */
  w: number;
  d: number;
  working: boolean;
  waiting: boolean;
  onFire: boolean;
  /** Eased 0..1 activity (glows fade in / out). */
  k: number;
  glow: THREE.Sprite;
  smokeT: number;
  flameT: number;
  seen: number;
}

interface Pop {
  sprite: THREE.Sprite;
  x: number;
  y: number;
  z: number;
  dx: number;
  age: number;
}

function glowSprite(scale: number): THREE.Sprite {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
  s.scale.setScalar(scale);
  s.visible = false;
  return s;
}

export class MachinesView {
  private readonly game: Game;
  private readonly root = new THREE.Group();
  private readonly particles: Particles;
  private readonly flashes: Flashes;
  private readonly rig: CameraRig;
  private readonly fx = new Map<number, MachineFx>();
  private readonly fireBoxes: HighlightBoxes;
  private readonly fireList: BoxSpec[] = [];
  private fireKey = '';
  private readonly pops: Pop[] = [];
  private readonly popPool: THREE.Sprite[] = [];
  private readonly offs: (() => void)[] = [];
  private pollT = 0;
  private pass = 0;
  private time = 0;
  reduceFlash = false;

  constructor(scene: THREE.Scene, game: Game, deps: { particles: Particles; flashes: Flashes; rig: CameraRig }) {
    this.game = game;
    this.particles = deps.particles;
    this.flashes = deps.flashes;
    this.rig = deps.rig;
    scene.add(this.root);
    this.fireBoxes = new HighlightBoxes(this.root, 16, { fill: 0.12, edge: 1, pulseSpeed: 7, pulseDepth: 0.6 });
    this.subscribe();
  }

  dispose(): void {
    for (const off of this.offs) off();
  }

  private fi(i: number): number {
    return this.reduceFlash ? i * 0.35 : i;
  }

  private subscribe(): void {
    const ev = this.game.sim.events;
    this.offs.push(
      ev.on('smelter.smelted', (e) => this.popOutputs(e.eid, e.x, e.z, e.outputs)),
      ev.on('crafter.crafted', (e) => this.popOutputs(e.eid, e.x, e.z, e.outputs)),
      ev.on('recycler.recycled', (e) => this.popOutputs(e.eid, e.x, e.z, e.outputs)),
      ev.on('generator.fire', (e) => {
        this.pollT = 0;
        const f = this.centre(e.eid, e.x, e.z);
        this.flashes.spawn(f.x, f.top * 0.7, f.z, FLAME, 3, 0.45, this.fi(4), 1.8);
        this.particles.burst(f.x, f.top * 0.6, f.z, { count: 40, color: FLAME, intensity: 3.5, speed: [1.5, 5], life: [0.3, 0.8], size: [0.08, 0.2], lift: 1.2, drag: 2 });
        this.particles.burst(f.x, f.top * 0.8, f.z, { count: 16, color: SMOKE, intensity: 0.6, speed: [0.5, 1.5], life: [1, 1.8], size: [0.3, 0.6], lift: 1.5, drag: 1.5 });
        this.rig.addTraumaLimited('fire', 0.25, 0.3, 0.4);
      }),
      ev.on('generator.fireOut', (e) => {
        this.pollT = 0;
        // The smoke clears: one big grey billow and a hiss of steam, then nothing.
        const f = this.centre(e.eid, e.x, e.z);
        this.particles.burst(f.x, f.top * 0.8, f.z, { count: 28, color: SMOKE, intensity: 0.7, speed: [0.6, 2.2], life: [1.2, 2.2], size: [0.35, 0.8], lift: 1.6, drag: 1.2 });
        this.particles.burst(f.x, f.top * 0.8, f.z, { count: 14, color: 0xdff4ff, intensity: 1, speed: [1, 3], life: [0.4, 0.9], size: [0.1, 0.22], lift: 1.2, drag: 2 });
      }),
    );
  }

  /** A machine's footprint centre and model top, else the event position. */
  private centre(eid: number, x: number, z: number): { x: number; z: number; top: number } {
    const f = this.fx.get(eid);
    if (f) return { x: f.x, z: f.z, top: f.top };
    const fp = this.game.station.grid.getBuilding(eid);
    if (!fp) return { x, z, top: 1 };
    const b = footprintBox(this.game, fp, 0, eid);
    return { x: b.x, z: b.z, top: b.height };
  }

  /** Output icons pop up off the machine (one per item, staggered sideways) + a spark of colour. */
  private popOutputs(eid: number, x: number, z: number, outputs: readonly { item: string; qty: number }[]): void {
    const c = this.centre(eid, x, z);
    outputs.forEach((o, i) => {
      let s = this.popPool.pop();
      if (!s) {
        s = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthWrite: false, depthTest: false }));
        s.renderOrder = 30;
        this.root.add(s);
      }
      const mat = s.material as THREE.SpriteMaterial;
      const tex = itemIconTexture(o.item);
      if (mat.map !== tex) {
        mat.map = tex;
        mat.needsUpdate = true;
      }
      s.visible = true;
      this.pops.push({ sprite: s, x: c.x, y: c.top + 0.15, z: c.z, dx: (i - (outputs.length - 1) / 2) * 0.35, age: -i * 0.08 });
      const col = ITEM_COLORS[o.item];
      if (col) this.particles.burst(c.x, c.top, c.z, { count: 5, color: col, intensity: 2, speed: [0.6, 1.6], life: [0.25, 0.5], size: [0.05, 0.1], lift: 1 });
    });
  }

  update(dt: number, paused: boolean): void {
    this.time += dt;
    const sdt = paused ? 0 : dt;
    this.pollT -= dt;
    if (this.pollT <= 0) {
      this.pollT = POLL;
      this.poll();
    }
    for (const f of this.fx.values()) this.animate(f, dt, sdt);
    this.fireBoxes.update(dt);
    this.updatePops(dt);
  }

  // ------------------------------------------------------------------ state poll

  private poll(): void {
    const g = this.game;
    const pass = ++this.pass;
    const fires: string[] = [];
    this.fireList.length = 0;
    for (const eid of g.production.machines()) {
      const st = g.production.state(eid);
      const fp = g.station.grid.getBuilding(eid);
      if (!st || !fp) continue;
      let f = this.fx.get(eid);
      if (!f || f.kind !== st.kind) {
        if (f) this.drop(eid, f);
        const b = footprintBox(g, fp, 0, eid);
        f = { kind: st.kind, x: b.x, z: b.z, top: b.height, w: b.w, d: b.d, working: false, waiting: false, onFire: false, k: 0, glow: glowSprite(1), smokeT: Math.random(), flameT: 0, seen: 0 };
        this.root.add(f.glow);
        this.fx.set(eid, f);
      }
      f.seen = pass;
      f.working = st.status === 'working';
      f.waiting = st.status === 'noInput' || st.status === 'outputFull';
      f.onFire = st.status === 'onFire';
      if (f.onFire) {
        fires.push(String(eid));
        this.fireList.push(footprintBox(g, fp, FIRE_RED, eid, 0.12));
      }
    }
    for (const [eid, f] of this.fx) if (f.seen !== pass) this.drop(eid, f);
    const key = fires.join(',');
    if (key !== this.fireKey) {
      this.fireKey = key;
      this.fireBoxes.set(this.fireList);
    }
  }

  private drop(eid: number, f: MachineFx): void {
    this.root.remove(f.glow);
    f.glow.material.dispose();
    this.fx.delete(eid);
  }

  // ------------------------------------------------------------------ per frame

  private animate(f: MachineFx, dt: number, sdt: number): void {
    const target = f.onFire || f.working ? 1 : f.waiting && f.kind === 'crafter' ? 0.5 : 0;
    f.k += (target - f.k) * (1 - Math.exp(-4 * dt));
    const glow = f.glow;
    const mat = glow.material as THREE.SpriteMaterial;
    if (f.onFire) {
      const flick = 0.7 + 0.3 * Math.sin(this.time * 23 + f.x) * Math.sin(this.time * 9.7);
      mat.color.copy(FIRE_GLOW).multiplyScalar(flick * f.k);
      glow.position.set(f.x, f.top * 0.6, f.z);
      glow.scale.setScalar(Math.max(f.w, f.d) * 1.6);
      glow.visible = true;
      this.flames(f, sdt);
      return;
    }
    if (f.kind === 'smelter') {
      const flick = 0.85 + 0.15 * Math.sin(this.time * 7 + f.z) * Math.sin(this.time * 3.1 + f.x);
      mat.color.copy(SMELT_GLOW).multiplyScalar(f.k * flick);
      glow.position.set(f.x, f.top * 0.45, f.z);
      glow.scale.setScalar(Math.max(f.w, f.d) * 1.25);
      glow.visible = f.k > 0.02;
    } else if (f.kind === 'crafter') {
      // Work light on top: blinks while crafting, steady amber while waiting.
      const on = f.working ? (Math.sin(this.time * 2 * Math.PI * 2.2) > 0 ? 1 : 0.12) : 1;
      mat.color.copy(f.working ? FAB_ON : FAB_WAIT).multiplyScalar(on * f.k);
      glow.position.set(f.x + f.w * 0.3, f.top + 0.08, f.z - f.d * 0.3);
      glow.scale.setScalar(0.45);
      glow.visible = f.k > 0.02;
    } else if (f.kind === 'recycler') {
      const pulse = 0.65 + 0.35 * Math.sin(this.time * 2 * Math.PI * 1.5 + f.x);
      mat.color.copy(RECYCLE_GLOW).multiplyScalar(f.k * pulse);
      glow.position.set(f.x, f.top + 0.05, f.z);
      glow.scale.setScalar(Math.max(f.w, f.d) * 0.9);
      glow.visible = f.k > 0.02;
    } else {
      glow.visible = false;
      // Smoke puffs from the exhaust stack while burning.
      if (f.working && sdt > 0) {
        f.smokeT -= sdt;
        if (f.smokeT <= 0) {
          f.smokeT = 0.7 + Math.random() * 0.6;
          this.particles.burst(f.x + f.w * 0.38, f.top + 0.05, f.z - f.d * 0.31, { count: 4, color: SMOKE, intensity: 0.45, speed: [0.2, 0.5], life: [1.1, 1.8], size: [0.22, 0.4], lift: 3, drag: 0.8 });
        }
      }
    }
  }

  /** Flames licking up off a burning generator, with smoke above. */
  private flames(f: MachineFx, dt: number): void {
    if (dt <= 0) return;
    f.flameT -= dt;
    if (f.flameT > 0) return;
    f.flameT = 0.05;
    const jx = f.x + (Math.random() - 0.5) * f.w * 0.7;
    const jz = f.z + (Math.random() - 0.5) * f.d * 0.7;
    this.particles.burst(jx, f.top * 0.5, jz, { count: 3, color: Math.random() < 0.3 ? FLAME_HOT : FLAME, intensity: 3, speed: [0.2, 0.7], life: [0.3, 0.6], size: [0.12, 0.26], lift: 4, drag: 1 });
    if (Math.random() < 0.35) this.particles.burst(jx, f.top * 0.9, jz, { count: 2, color: SMOKE, intensity: 0.5, speed: [0.2, 0.5], life: [1.2, 2], size: [0.3, 0.55], lift: 3.5, drag: 0.6 });
  }

  private updatePops(dt: number): void {
    for (let i = this.pops.length - 1; i >= 0; i--) {
      const p = this.pops[i]!;
      p.age += dt;
      const s = p.sprite;
      if (p.age < 0) {
        s.visible = false;
        continue;
      }
      const k = p.age / POP_LIFE;
      if (k >= 1) {
        s.visible = false;
        this.popPool.push(s);
        this.pops.splice(i, 1);
        continue;
      }
      s.visible = true;
      // Pop up with a little overshoot, drift aside, fade over the last third.
      const pop = k < 0.2 ? 1.7 * (k / 0.2) - 0.7 * (k / 0.2) ** 2 : 1;
      s.position.set(p.x + p.dx * Math.min(1, k * 3), p.y + 0.9 * (1 - (1 - k) ** 2), p.z);
      s.scale.setScalar(0.42 * pop);
      (s.material as THREE.SpriteMaterial).opacity = k < 0.65 ? 1 : 1 - (k - 0.65) / 0.35;
    }
  }
}
