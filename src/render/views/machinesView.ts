/**
 * Production machines in the world (T104-T106). Read-only over sim state: machine states are
 * polled a few times a second (`game.production.state`), one-shots come from events.
 *
 * - Smelter: embers stream off the top over a low flame, and molten light flickers on the deck.
 * - Fabricator: bursts of white-blue welding sparks with a small arc (amber light while it waits).
 * - Recycler: chips of the item tumble out over the deck.
 * - Combustion generator: exhaust smoke, with now and then a lick of flame.
 * - O2 Generator (T149): pale vapour rolls out of all four sides while it feeds the room.
 * - Output pops: the items a smelt / craft gives pop up off the machine as icons and fade.
 * Fires are drawn by FireView.
 */
import * as THREE from 'three';
import type { Game } from '../../game/game';
import type { MachineKind } from '../../sim/production/production';
import { Building } from '../../sim/ecs/components';
import { queryEntities } from '../../sim/ecs/world';
import type { WorldFx } from '../effects/worldFx';
import { footprintBox } from '../footprints';
import { ITEM_COLORS, itemIconTexture } from '../itemIcons';

const POLL = 0.2;
const MOLTEN = new THREE.Color(1.7, 0.6, 0.12);
const WELD = new THREE.Color(0.35, 0.8, 1.3);
const WAIT = new THREE.Color(0.7, 0.42, 0.08);
const AIR = new THREE.Color(0.12, 0.45, 0.6);
const EMBER = 0xff9a3a;
const WELD_SPARK = 0xcdf0ff;
const EXHAUST = 0x3a3634;
const VAPOUR = 0xbfeeff;
const POP_LIFE = 1.1;

interface MachineFx {
  kind: MachineKind | 'o2';
  x: number;
  z: number;
  /** Model top (world y). */
  top: number;
  /** Footprint size (world). */
  w: number;
  d: number;
  working: boolean;
  waiting: boolean;
  /** Item being worked (a recycler's chips take its colour). */
  item: string | null;
  /** Eased 0..1 activity (light and flames fade in / out). */
  k: number;
  /** Seconds to the next puff / burst, and of the burst still to run. */
  t: number;
  burst: number;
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

export class MachinesView {
  private readonly game: Game;
  private readonly root = new THREE.Group();
  private readonly world: WorldFx;
  private readonly fx = new Map<number, MachineFx>();
  private readonly pops: Pop[] = [];
  private readonly popPool: THREE.Sprite[] = [];
  private readonly offs: (() => void)[] = [];
  private pollT = 0;
  private pass = 0;
  private time = 0;
  reduceFlash = false;

  constructor(scene: THREE.Scene, game: Game, world: WorldFx) {
    this.game = game;
    this.world = world;
    scene.add(this.root);
    this.subscribe();
  }

  dispose(): void {
    for (const off of this.offs) off();
  }

  private subscribe(): void {
    const ev = this.game.sim.events;
    this.offs.push(
      ev.on('smelter.smelted', (e) => {
        this.popOutputs(e.eid, e.x, e.z, e.outputs);
        const c = this.centre(e.eid, e.x, e.z);
        this.world.sparks.burst(c.x, c.top, c.z, { count: 26, color: EMBER, intensity: 4, speed: [1.5, 3.6], life: [0.5, 1.1], up: 0.8 });
      }),
      ev.on('crafter.crafted', (e) => this.popOutputs(e.eid, e.x, e.z, e.outputs)),
      ev.on('recycler.recycled', (e) => {
        this.popOutputs(e.eid, e.x, e.z, e.outputs);
        const c = this.centre(e.eid, e.x, e.z);
        this.world.scraps.toss(c.x, c.top, c.z, 7, ITEM_COLORS[e.item] ?? 0x9aa3ad, 1.9);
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
      if (col) this.world.sparks.burst(c.x, c.top, c.z, { count: 5, color: col, intensity: 2, speed: [0.8, 1.8], life: [0.25, 0.5], up: 0.7 });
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
    this.updatePops(dt);
  }

  // ------------------------------------------------------------------ state poll

  private poll(): void {
    const g = this.game;
    this.pass++;
    for (const eid of g.production.machines()) {
      const st = g.production.state(eid);
      const f = st && this.track(eid, st.kind);
      if (!f) continue;
      f.working = st.status === 'working';
      f.waiting = st.status === 'noInput' || st.status === 'outputFull';
      f.item = st.kind === 'recycler' ? st.current : null;
    }
    for (const eid of queryEntities(g.sim.world, [Building])) {
      if (eid === g.coreEid || !((g.sim.registry.buildings.tryGet(g.sim.defOf(eid)?.id ?? '')?.o2Supply ?? 0) > 0)) continue;
      const f = this.track(eid, 'o2');
      const fp = g.station.grid.getBuilding(eid);
      const room = fp && g.station.rooms.roomAt(g.station.grid.index(fp.x, fp.y));
      if (f) f.working = !!room && !room.exposed && g.power.isPowered(eid);
    }
    for (const [eid, f] of this.fx) if (f.seen !== this.pass) this.fx.delete(eid);
  }

  private track(eid: number, kind: MachineFx['kind']): MachineFx | null {
    const fp = this.game.station.grid.getBuilding(eid);
    if (!fp) return null;
    let f = this.fx.get(eid);
    if (!f || f.kind !== kind) {
      const b = footprintBox(this.game, fp, 0, eid, 0);
      f = { kind, x: b.x, z: b.z, top: b.height, w: b.w, d: b.d, working: false, waiting: false, item: null, k: 0, t: Math.random(), burst: 0, seen: 0 };
      this.fx.set(eid, f);
    }
    f.seen = this.pass;
    return f;
  }

  // ------------------------------------------------------------------ per frame

  private animate(f: MachineFx, dt: number, sdt: number): void {
    f.k += ((f.working ? 1 : 0) - f.k) * (1 - Math.exp(-4 * dt));
    f.t -= sdt;
    const due = f.working && sdt > 0 && f.t <= 0;
    const { sparks, arcs, flames, smoke, scraps, light } = this.world;
    const rnd = (size: number): number => (Math.random() - 0.5) * size;
    if (f.kind === 'smelter') {
      const flick = this.reduceFlash ? 0.9 : 0.8 + 0.14 * Math.sin(this.time * 7 + f.z) + 0.08 * Math.sin(this.time * 17.3 + f.x);
      light.add(f.x, f.z, f.w, f.d, MOLTEN, f.k * flick * 0.75);
      if (f.k > 0.05) for (let i = 0; i < 3; i++) flames.add(f.x + (i - 1) * f.w * 0.16, f.top * 0.88, f.z + (i % 2) * 0.12, 0.42 * f.k, (0.42 + 0.12 * i) * f.k, 0.21 + i * 0.29, 0.5);
      if (due) {
        f.t = 0.09 + Math.random() * 0.1;
        sparks.burst(f.x + rnd(f.w * 0.4), f.top, f.z + rnd(f.d * 0.4), { count: 1, color: EMBER, intensity: 3.5, speed: [0.6, 1.5], life: [0.6, 1.3], up: 0.9, gravity: -0.4, width: 0.014 });
      }
    } else if (f.kind === 'crafter') {
      // Weld, pause, weld: sparks shower off one spot at a time.
      f.burst -= sdt;
      if (due && f.burst <= 0) {
        f.burst = 0.25 + Math.random() * 0.5;
        f.t = f.burst + 0.2 + Math.random() * 0.6;
        // Over the housing, which fills the back right of the footprint.
        const x = f.x + f.w * 0.17 + rnd(f.w * 0.22);
        const z = f.z - f.d * 0.17 + rnd(f.d * 0.24);
        arcs.strike({ x, y: f.top + 0.45, z }, { x: x + rnd(0.2), y: f.top * 0.85, z: z + rnd(0.2) }, { life: f.burst, width: 0.018, intensity: 3 });
        sparks.burst(x, f.top * 0.9, z, { count: 22, color: WELD_SPARK, intensity: 4.5, speed: [1.2, 3.6], life: [0.3, 0.8], up: 0.45, width: 0.014 });
      }
      if (f.working) light.add(f.x, f.z, f.w, f.d, WELD, f.burst > 0 ? (this.reduceFlash ? 0.4 : 0.5 + 0.5 * Math.random()) : 0.12);
      else if (f.waiting) light.add(f.x, f.z, f.w, f.d, WAIT, 0.35);
    } else if (f.kind === 'recycler') {
      if (due) {
        f.t = 0.22 + Math.random() * 0.2;
        scraps.toss(f.x, f.top, f.z, 2, (f.item && ITEM_COLORS[f.item]) || 0x9aa3ad, 1.1, 0.085);
        if (Math.random() < 0.5) sparks.burst(f.x, f.top, f.z, { count: 4, color: 0xffd9a0, intensity: 3, speed: [1, 2.4], life: [0.2, 0.45], up: 0.4, width: 0.012 });
      }
    } else if (f.kind === 'o2') {
      light.add(f.x, f.z, f.w, f.d, AIR, f.k * (0.8 + 0.2 * Math.sin(this.time * 1.6)));
      if (due) {
        f.t = 0.09;
        // Out of the side it is this vent's turn for, low over the deck.
        const side = Math.floor(Math.random() * 4);
        const sx = side === 0 ? 1 : side === 1 ? -1 : 0;
        const sz = side === 2 ? 1 : side === 3 ? -1 : 0;
        smoke.puff(f.x + sx * f.w * 0.5 + (sx ? 0 : rnd(f.w * 0.6)), 0.3, f.z + sz * f.d * 0.5 + (sz ? 0 : rnd(f.d * 0.6)), { color: VAPOUR, alpha: 0.3, size: [0.2, 1.3], life: [1.4, 2.4], vx: sx * 1.3, vy: 0.22, vz: sz * 1.3, jitter: 0.12 });
      }
    } else if (due) {
      f.t = 0.16 + Math.random() * 0.12;
      const x = f.x + f.w * 0.38;
      const z = f.z - f.d * 0.31;
      smoke.puff(x, f.top + 0.05, z, { color: EXHAUST, alpha: 0.42, size: [0.16, 0.95], life: [1.1, 1.9], vx: 0.25, vy: 1.1, jitter: 0.1 });
      if (Math.random() < 0.12) sparks.burst(x, f.top, z, { count: 5, color: EMBER, intensity: 3.5, speed: [0.8, 2], life: [0.3, 0.7], up: 0.9, width: 0.013 });
    }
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
