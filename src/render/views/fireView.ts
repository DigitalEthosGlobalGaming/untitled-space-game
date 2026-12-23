/**
 * Fire in the world (T142, T143). Read-only over `game.fire`.
 *
 * - Burning: flames over the whole footprint, more and taller as it heats up; embers and dark
 *   smoke above; warm light on the deck. A gauge floats over it: the building's condition falling
 *   and, under that, the air left in the room.
 * - Drones dousing it spray it white; when it is out, steam.
 * - Damaged: the gauge stays until drones finish the repair. Burnt out: it also keeps smoking.
 */
import * as THREE from 'three';
import type { Game } from '../../game/game';
import { Drone } from '../../sim/drones/drone';
import { store } from '../../sim/ecs/world';
import type { CameraRig } from '../cameraRig';
import { Gauges } from '../effects/gauges';
import type { WorldFx } from '../effects/worldFx';
import { footprintBox } from '../footprints';

const LIGHT = new THREE.Color(1.5, 0.5, 0.1);
const EMBER = 0xff8a2c;
const SMOKE = 0x1d1a19;
const STEAM = 0xdfeaf0;
/** O2 partial pressure of normal air. */
const AIR_O2 = 0.21;
/** Flames per tile of footprint. */
const PER_TILE = 4;

const hash = (n: number): number => {
  const s = Math.sin(n * 91.7 + 3.1) * 43758.5453;
  return s - Math.floor(s);
};

export class FireView {
  reduceFlash = false;
  private readonly game: Game;
  private readonly fx: WorldFx;
  private readonly poses: ReadonlyMap<number, { x: number; z: number }>;
  private readonly gauges: Gauges;
  private readonly offs: (() => void)[];
  private time = 0;
  private smokeT = 0;
  private emberT = 0;
  private sprayT = 0;

  constructor(scene: THREE.Scene, game: Game, deps: { fx: WorldFx; rig: CameraRig; dronePoses: ReadonlyMap<number, { x: number; z: number }> }) {
    this.game = game;
    this.fx = deps.fx;
    this.poses = deps.dronePoses;
    this.gauges = new Gauges(scene);
    const ev = game.sim.events;
    this.offs = [
      ev.on('fire.started', (e) => {
        this.fx.sparks.burst(e.x, 0.8, e.z, { count: 40, color: EMBER, intensity: 4, speed: [1.5, 5], life: [0.4, 1], up: 0.7, gravity: 5 });
        for (let i = 0; i < 6; i++) this.fx.smoke.puff(e.x, 0.8, e.z, { color: SMOKE, alpha: 0.6, size: [0.4, 1.6], life: [1, 1.8], vy: 1.2, jitter: 0.9 });
        deps.rig.addTraumaLimited('fire', e.cause === 'spread' ? 0.08 : 0.25, 0.3, 0.4);
      }),
      ev.on('fire.out', (e) => {
        const steam = e.how === 'doused';
        for (let i = 0; i < 12; i++) this.fx.smoke.puff(e.x, 0.5, e.z, { color: steam ? STEAM : SMOKE, alpha: steam ? 0.4 : 0.6, size: [0.4, 1.9], life: [1.2, 2.4], vy: 1.1, jitter: 0.9 });
      }),
      ev.on('fire.repaired', (e) => this.fx.sparks.burst(e.x, 0.7, e.z, { count: 18, color: 0x6dff9a, intensity: 3, speed: [1, 2.6], life: [0.3, 0.7], up: 0.8 })),
    ];
  }

  dispose(): void {
    for (const off of this.offs) off();
    this.gauges.dispose();
  }

  update(dt: number, paused: boolean): void {
    const g = this.game;
    const { flames, light, smoke, sparks } = this.fx;
    const sdt = paused ? 0 : dt;
    this.time += sdt;
    this.smokeT -= sdt;
    this.emberT -= sdt;
    const smoking = this.smokeT <= 0 && sdt > 0;
    const embers = this.emberT <= 0 && sdt > 0;
    if (smoking) this.smokeT = 0.12;
    if (embers) this.emberT = 0.07;

    this.gauges.begin();
    for (const eid of g.fire.burning()) {
      const fp = g.station.grid.getBuilding(eid);
      if (!fp) continue;
      const b = footprintBox(g, fp, 0, eid, 0);
      const heat = g.fire.heat(eid);
      const n = Math.max(3, Math.round(fp.w * fp.h * PER_TILE * (0.45 + 0.55 * heat)));
      for (let i = 0; i < n; i++) {
        const s = hash(eid * 17 + i);
        const u = hash(eid * 31 + i * 7) - 0.5;
        const v = hash(eid * 53 + i * 11) - 0.5;
        // Half of them lick up the sides from the deck, half stand on top.
        const top = i % 2 === 0;
        const edge = top ? 0.7 : 1.05 / Math.max(0.35, 2 * Math.max(Math.abs(u), Math.abs(v)));
        const h = (0.55 + 0.75 * s) * (0.6 + 0.7 * heat) * (top ? 1 : 1.15);
        flames.add(b.x + u * b.w * edge, top ? b.height * 0.7 : 0.08, b.z + v * b.d * edge, h * 0.75, h, s, heat);
      }
      const flick = this.reduceFlash ? 1 : 0.82 + 0.12 * Math.sin(this.time * 13 + eid) + 0.1 * Math.sin(this.time * 21.7 + eid * 2);
      light.add(b.x, b.z, b.w, b.d, LIGHT, heat * flick * 0.8);
      const rx = b.x + (Math.random() - 0.5) * b.w * 0.7;
      const rz = b.z + (Math.random() - 0.5) * b.d * 0.7;
      if (smoking) smoke.puff(rx, b.height + 0.5, rz, { color: SMOKE, alpha: 0.3 + 0.3 * heat, size: [0.35, 1.7], life: [1.6, 2.8], vy: 1.3, jitter: 0.3 });
      if (embers && Math.random() < 0.3 + 0.7 * heat) sparks.burst(rx, b.height * 0.8, rz, { count: 1, color: EMBER, intensity: 3.5, speed: [0.6, 1.6], life: [0.7, 1.5], up: 0.9, gravity: -0.6, width: 0.014 });
      this.gauges.add(b.x, b.height + 1.15, b.z, g.fire.condition(eid), Math.min(1, g.fire.o2At(eid) / AIR_O2), true);
    }
    for (const eid of g.fire.damaged()) {
      const fp = g.station.grid.getBuilding(eid);
      if (!fp) continue;
      const b = footprintBox(g, fp, 0, eid, 0);
      this.gauges.add(b.x, b.height + 0.8, b.z, g.fire.condition(eid), -1, false);
      if (smoking && g.fire.isDead(eid) && Math.random() < 0.35) smoke.puff(b.x + (Math.random() - 0.5) * b.w * 0.5, b.height * 0.8, b.z, { color: SMOKE, alpha: 0.4, size: [0.2, 1], life: [1.5, 2.6], vy: 0.7, jitter: 0.12 });
    }
    this.gauges.end(sdt);
    this.spray(sdt);
  }

  /** White spray from each dousing drone onto the fire. */
  private spray(dt: number): void {
    this.sprayT -= dt;
    if (this.sprayT > 0 || dt <= 0) return;
    this.sprayT = 0.035;
    const minds = store(this.game.sim.world, Drone).mind;
    for (const [eid, p] of this.poses) {
      const m = minds[eid];
      if (m?.activity !== 'douse') continue;
      const dx = m.wx - p.x;
      const dz = m.wy - p.z;
      this.fx.smoke.puff(p.x + dx * 0.15, 0.5, p.z + dz * 0.15, { color: STEAM, alpha: 0.55, size: [0.12, 0.8], life: [0.45, 0.7], vx: dx * 1.9, vy: 0.5, vz: dz * 1.9, jitter: 0.35 });
    }
  }
}
