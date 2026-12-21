/**
 * GameRenderer: owns the scene and all views/effects, reads Game state each frame, and turns
 * sim events into feedback (game-feel tiers: small/medium/large). Never writes sim state.
 */
import * as THREE from 'three';
import type { Game } from '../game/game';
import { Backdrop } from './backdrop';
import { CameraRig } from './cameraRig';
import { Beams } from './effects/beams';
import { Flashes, glowTexture } from './effects/flashes';
import { ItemFlyers } from './effects/itemFlyers';
import { Particles } from './effects/particles';
import { Ring } from './effects/rings';
import { ITEM_COLORS } from './itemIcons';
import { RenderContext } from './renderContext';
import { DebrisView } from './views/debrisView';
import { StationView } from './views/stationView';

const CYAN = 0x5fe3ff;
const GOLD = 0xffd66b;
const ORANGE = 0xff7a2a;

/** Feedback tiers (see .claude/skills/game-feel). Trauma per tier. */
export const TRAUMA = { small: 0.15, medium: 0.35, large: 0.75 } as const;

class Markers {
  private readonly pool: THREE.Sprite[] = [];
  private used = 0;
  private readonly scene: THREE.Scene;
  constructor(scene: THREE.Scene) {
    this.scene = scene;
  }
  begin(): void {
    this.used = 0;
  }
  draw(x: number, y: number, z: number, color: THREE.Color, size: number): void {
    let s = this.pool[this.used];
    if (!s) {
      s = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: glowTexture(), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }),
      );
      this.pool.push(s);
      this.scene.add(s);
    }
    this.used++;
    s.visible = true;
    s.position.set(x, y, z);
    s.scale.set(size, size, 1);
    (s.material as THREE.SpriteMaterial).color.copy(color);
  }
  end(): void {
    for (let i = this.used; i < this.pool.length; i++) this.pool[i].visible = false;
  }
}

export class GameRenderer {
  readonly rig = new CameraRig();
  readonly ctx: RenderContext;
  readonly station: StationView;
  readonly debris: DebrisView;
  readonly flyers: ItemFlyers;
  readonly particles: Particles;
  readonly flashes: Flashes;

  /** Set by the player controller each frame. */
  hoverId: number | null = null;
  hintId: number | null = null;
  /** Reduce-flash accessibility toggle. */
  reduceFlash = false;

  private readonly game: Game;
  private readonly backdrop: Backdrop;
  private readonly beams: Beams;
  private readonly markers: Markers;
  private readonly hoverRing: Ring;
  private readonly lockRing: Ring;
  private readonly hintRing: Ring;
  private readonly halo: Ring;
  readonly rangeRing: Ring;
  private time = 0;
  private haloFlash = 0;
  private pauseK = 0;
  private readonly v1 = new THREE.Vector3();
  private readonly v2 = new THREE.Vector3();
  private readonly c = new THREE.Color();
  private readonly offs: (() => void)[] = [];
  /** Render-only hazard light phase per volatile debris. */
  private readonly fusePhase = new Map<number, number>();

  constructor(container: HTMLElement, game: Game) {
    this.game = game;
    this.ctx = new RenderContext(container, this.rig.camera);
    const scene = this.ctx.scene;
    this.backdrop = new Backdrop(scene);
    this.station = new StationView(scene, game);
    this.debris = new DebrisView(scene, game.sim.registry);
    this.beams = new Beams(scene);
    this.particles = new Particles(scene);
    this.flashes = new Flashes(scene);
    this.flyers = new ItemFlyers(scene);
    this.markers = new Markers(scene);
    this.hoverRing = new Ring(scene, 6, 0.1);
    this.lockRing = new Ring(scene, 3, 0.12);
    this.hintRing = new Ring(scene, 0, 0.12);
    this.halo = new Ring(scene, 48, 0.03);
    this.rangeRing = new Ring(scene, 64, 0.012);
    this.particles.setViewportHeight(window.innerHeight);
    window.addEventListener('resize', () => this.particles.setViewportHeight(window.innerHeight));
    this.flyers.onArrive = () => this.station.squashCore(0.35);
    this.subscribe();
  }

  async load(): Promise<void> {
    await Promise.all([this.station.load(), this.debris.preload()]);
  }

  dispose(): void {
    for (const off of this.offs) off();
  }

  // ------------------------------------------------------------------ sim events -> feedback

  private subscribe(): void {
    const ev = this.game.sim.events;
    this.offs.push(
      ev.on('salvage.captured', (e) => {
        const wreck = e.def === 'derelict_wreck';
        const clean = e.quality === 'clean';
        this.flashes.spawn(e.x, 0.4, e.z, CYAN, wreck ? 6 : 2.6, wreck ? 0.6 : 0.35, this.flashI(3));
        this.particles.burst(e.x, 0.3, e.z, {
          count: wreck ? 40 : 12,
          color: CYAN,
          intensity: 3,
          speed: [1.5, 4],
          life: [0.25, 0.6],
          size: [0.12, 0.25],
        });
        if (clean) {
          this.particles.burst(e.x, 0.6, e.z, {
            count: wreck ? 50 : 18,
            color: GOLD,
            intensity: 4,
            speed: [0.6, 2.5],
            life: [0.5, 1.1],
            size: [0.08, 0.18],
            lift: 0.9,
            drag: 2.5,
          });
          this.flashes.spawn(e.x, 0.8, e.z, GOLD, 1.6, 0.5, this.flashI(2.5), 2.2);
        }
        for (const l of e.loot) {
          const col = ITEM_COLORS[l.item];
          if (col)
            this.particles.burst(e.x, 0.5, e.z, { count: 3, color: col, intensity: 2, speed: [1, 2.5], life: [0.3, 0.6], size: [0.1, 0.16] });
        }
        this.flyers.launch(e.x, e.z, e.loot);
        this.station.squashCore(wreck ? 1 : 0.6);
        this.haloFlash = Math.min(1.5, this.haloFlash + (wreck ? 1.5 : 0.8));
        this.rig.addTrauma(wreck ? TRAUMA.large : clean ? 0.06 : TRAUMA.small);
      }),
      ev.on('salvage.exploded', (e) => {
        this.flashes.spawn(e.x, 0.6, e.z, ORANGE, e.radius * 1.2, 0.5, this.flashI(3.5), 1.7);
        this.flashes.spawn(e.x, 0.7, e.z, 0xfff1c8, e.radius * 0.5, 0.15, this.flashI(5), 1.3);
        this.particles.burst(e.x, 0.4, e.z, {
          count: 45,
          color: ORANGE,
          intensity: 4,
          speed: [3, 11],
          life: [0.3, 0.9],
          size: [0.15, 0.4],
          drag: 2.2,
        });
        this.particles.burst(e.x, 0.4, e.z, { count: 25, color: 0x8a8580, intensity: 0.6, speed: [1, 4], life: [0.8, 1.6], size: [0.3, 0.6], drag: 1.2 });
        this.rig.addTrauma(TRAUMA.large);
      }),
      ev.on('salvage.beamBroken', (e) => {
        if (Number.isNaN(e.x) || e.reason === 'destroyed') return;
        const hard = e.reason === 'overload';
        this.particles.burst(e.x, 0.4, e.z, {
          count: hard ? 22 : 8,
          color: hard ? ORANGE : CYAN,
          intensity: 3.5,
          speed: [2, 6],
          life: [0.15, 0.4],
          size: [0.06, 0.14],
          drag: 3,
        });
        this.flashes.spawn(e.x, 0.5, e.z, hard ? ORANGE : CYAN, hard ? 2.2 : 1.2, 0.2, this.flashI(4));
        if (hard) this.rig.addTrauma(TRAUMA.small + 0.05);
      }),
      ev.on('salvage.hullHit', (e) => {
        this.station.flashWall(e.tile);
        const big = e.destroyed || e.amount > 25;
        this.particles.burst(e.x, 0.6, e.z, {
          count: e.destroyed ? 40 : Math.min(20, 4 + e.amount * 0.5),
          color: 0xffb060,
          intensity: 3.5,
          speed: [2, e.destroyed ? 8 : 5],
          life: [0.15, e.destroyed ? 0.9 : 0.45],
          size: [0.05, e.destroyed ? 0.25 : 0.12],
          lift: 0.8,
          drag: 2.5,
        });
        if (e.destroyed) {
          this.flashes.spawn(e.x, 0.6, e.z, ORANGE, 3.5, 0.4, this.flashI(5));
          this.particles.burst(e.x, 0.5, e.z, { count: 20, color: 0x9aa3ad, intensity: 0.8, speed: [1, 4], life: [0.6, 1.4], size: [0.12, 0.25] });
        }
        this.rig.addTrauma(e.destroyed ? TRAUMA.large * 0.8 : big ? TRAUMA.medium : TRAUMA.small);
      }),
      ev.on('building.placed', (e) => {
        const st = this.game.station;
        const x = st.tileCenterX(e.tx);
        const z = st.tileCenterZ(e.ty);
        this.particles.burst(x, 0.2, z, { count: 24, color: CYAN, intensity: 2.5, speed: [1, 3.5], life: [0.3, 0.7], size: [0.08, 0.18] });
        this.flashes.spawn(x, 0.5, z, CYAN, 2, 0.35, this.flashI(3));
        this.rig.addTrauma(TRAUMA.small);
      }),
    );
  }

  private flashI(i: number): number {
    return this.reduceFlash ? i * 0.35 : i;
  }

  // ------------------------------------------------------------------ per frame

  /** Arrays' current target position (dish aim), from the debris poses. */
  private targetOfBuilding = (eid: number): THREE.Vector3 | null => {
    const id = this.game.emitterByEid.get(eid);
    const em = id === undefined ? undefined : this.game.salvage.tractor.getEmitter(id);
    const t = em?.targets[0];
    const p = t === undefined ? undefined : this.debris.poses.get(t);
    return p ? this.v2.set(p.x, 0, p.z) : null;
  };

  update(alpha: number, dt: number, paused: boolean): void {
    this.time += dt;
    const g = this.game;
    const realDt = dt;

    // Pause: desaturate the world, dim the Core.
    this.pauseK += ((paused ? 1 : 0) - this.pauseK) * (1 - Math.exp(-8 * realDt));
    this.ctx.saturation.saturation = -0.85 * this.pauseK;
    this.station.setPausedDim(paused);

    // Debris (interpolated) + tints.
    const field = g.salvage.field;
    this.debris.tint.clear();
    if (this.hoverId !== null) this.debris.tint.set(this.hoverId, 1.7);
    const coreEm = g.coreEmitter();
    for (const t of coreEm?.targets ?? []) this.debris.tint.set(t, 1.45);
    this.debris.update(g.physics.getRenderSnapshot(), alpha, field);

    this.station.update(realDt, this.targetOfBuilding);
    this.backdrop.update(realDt);

    // Rings.
    const hp = this.hoverId === null ? undefined : this.debris.poses.get(this.hoverId);
    const hd = this.hoverId === null ? undefined : field.get(this.hoverId);
    if (hp && hd) this.hoverRing.set(hp.x, hp.z, this.radiusOf(this.hoverId!) + 0.45, CYAN, 1.6, this.time * 4);
    else this.hoverRing.hide();
    const lockId = coreEm?.targets[0];
    const lp = lockId === undefined ? undefined : this.debris.poses.get(lockId);
    if (lp) this.lockRing.set(lp.x, lp.z, this.radiusOf(lockId!) + 0.3, g.coreGentle ? 0x6dffd8 : CYAN, 2.2, -this.time * 6);
    else this.lockRing.hide();
    const np = this.hintId === null ? undefined : this.debris.poses.get(this.hintId);
    if (np && this.hintId !== this.hoverId) {
      const pulse = 0.5 + 0.5 * Math.sin(this.time * 3.2);
      this.hintRing.set(np.x, np.z, this.radiusOf(this.hintId!) + 0.35 + pulse * 0.35, CYAN, 0.6 + pulse * 1.4, 0);
    } else this.hintRing.hide();
    this.haloFlash = Math.max(0, this.haloFlash - realDt * 2.5);
    this.halo.set(g.coreX, g.coreZ, g.config.coreStandoff + 0.55, CYAN, 0.35 + this.haloFlash * 2.2, this.time, 0.02);

    // Hazard markers: volatile canisters pulse red, wrecks blink an amber beacon.
    this.markers.begin();
    for (const d of field.list) {
      const p = this.debris.poses.get(d.id);
      if (!p) continue;
      if (d.def.volatile) {
        // Hazard light: slow pulse; races as the over-pull fuse burns.
        const fuse = d.def.volatile.fuse ?? 0;
        const burn = fuse > 0 ? Math.min(1, d.overpull / fuse) : 0;
        const phase = (this.fusePhase.get(d.id) ?? d.id) + realDt * (7 + burn * 45);
        this.fusePhase.set(d.id, phase);
        const k = burn > 0 ? 0.6 + 0.4 * Math.sin(phase) + burn : 0.5 + 0.5 * Math.sin(phase);
        this.markers.draw(p.x, 0.45, p.z, this.c.setRGB(2.2 * k + 0.4, 0.25 * k, 0.1 * k), 0.8 + 0.3 * k);
      } else if (d.def.wreck) {
        const on = Math.sin(this.time * 4 + d.id) > 0.3 ? 1 : 0.15;
        this.markers.draw(p.x, 1.3, p.z, this.c.setRGB(3 * on, 1.4 * on, 0.3 * on), 1.4);
      }
    }
    this.markers.end();
    for (const id of this.fusePhase.keys()) if (!field.get(id)) this.fusePhase.delete(id);

    // Beams.
    this.beams.begin();
    const tractor = g.salvage.tractor;
    const breakTime = g.salvage.tuning.beamBreakTime;
    for (const lock of tractor.locks.values()) {
      const tp = this.debris.poses.get(lock.targetId);
      if (!tp) continue;
      for (const emId of lock.emitterIds) {
        const em = tractor.getEmitter(emId);
        if (!em) continue;
        const from = this.v1;
        if (em === coreEm) from.copy(this.station.coreEye);
        else {
          let eid = -1;
          for (const [b, id] of g.emitterByEid) if (id === emId) eid = b;
          if (eid < 0 || !this.station.arrayTip(eid, from)) from.set(em.x, 0.8, em.z);
        }
        this.beams.draw(
          {
            from,
            to: this.v2.set(tp.x, 0.25, tp.z),
            strain: lock.strain,
            overload: Math.min(1, lock.overload / breakTime),
            gentle: em.pullSpeed < em.maxPullSpeed * 0.75,
            width: em === coreEm ? 0.6 : 0.42,
          },
          this.rig.camera,
          this.time,
        );
      }
    }
    this.beams.end();

    this.flyers.update(realDt, this.station.coreEye);
    this.particles.update(realDt);
    this.flashes.update(realDt);

    this.rig.update(realDt);
    this.backdrop.follow(this.rig.camera);
    this.ctx.render(realDt);
  }

  private radiusOf(id: number): number {
    const d = this.game.salvage.field.get(id);
    if (!d) return 0.5;
    const s = d.def.shape;
    return s.kind === 'ball' ? s.radius : Math.hypot(s.halfX, s.halfZ);
  }
}
