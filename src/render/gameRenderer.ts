/**
 * GameRenderer: owns the scene and all views/effects, reads Game state each frame, and turns
 * sim events into feedback (game-feel tiers: small/medium/large). Never writes sim state.
 */
import * as THREE from 'three';
import type { Game } from '../game/game';
import { Backdrop } from './backdrop';
import { isBigCatch } from './bigCatch';
import { CameraRig } from './cameraRig';
import { Beams } from './effects/beams';
import { DashLines } from './effects/dashLines';
import { Flashes, glowTexture } from './effects/flashes';
import { HighlightBoxes, type BoxSpec } from './effects/highlightBoxes';
import { ItemFlyers } from './effects/itemFlyers';
import { Particles } from './effects/particles';
import { Ring } from './effects/rings';
import { ITEM_COLORS } from './itemIcons';
import { ModelDetail } from './modelLevels';
import { RenderContext } from './renderContext';
import { AirView } from './views/airView';
import { BuildingsView } from './views/buildingsView';
import { CatchView } from './views/catchView';
import { DebrisView } from './views/debrisView';
import { DroneView } from './views/droneView';
import { CollectorRanges, collectorZones, type CollectorZone } from './views/collectorRanges';
import { WorldFx } from './effects/worldFx';
import { FireView } from './views/fireView';
import { MachinesView } from './views/machinesView';
import { OverlayView } from './views/overlayView';
import { StationView } from './views/stationView';
import { StoryView } from './views/storyView';

const CYAN = 0x5fe3ff;
const GOLD = 0xffd66b;
const ORANGE = 0xff7a2a;
/**
 * Tiles past the debris spawn line the view must stay clear of (about the biggest piece's radius),
 * so a piece is never seen appearing (T89).
 */
const SPAWN_HIDE_MARGIN = 3.5;
/** Hovered debris no beam can reach. */
const OUT_OF_REACH = 0xff3b30;
/** Drone hover / selection outline: soft (under 1, so it doesn't bloom over the small model). */
const DRONE_HOVER = new THREE.Color(0.3, 0.7, 0.85);
const DRONE_SELECT = new THREE.Color(0.45, 0.95, 1.1);

/** Feedback tiers (see .claude/skills/game-feel). Trauma per tier. */
export const TRAUMA = { small: 0.15, medium: 0.35, large: 0.75 } as const;
/**
 * Shake limits for repeating sources (T87), per channel: `burst` trauma at most at once, refilled
 * at `perSecond`. Hull hits also skip tiny scrapes and repeat hits on the same tile.
 */
const SHAKE_LIMIT = {
  hull: { perSecond: 0.3, burst: 0.7 },
  explosion: { perSecond: 0.6, burst: 1 },
  catch: { perSecond: 0.5, burst: 0.8 },
} as const;
/**
 * Shadow map redraws per second when only movers (drones, doors, pop-ins) changed (T63). The map
 * is also redrawn at once when the shadow camera moves or the station structure changes.
 */
const SHADOW_HZ = 10;
/** Hull damage below this (non-destroying) gives no shake. */
const HULL_SHAKE_MIN_DAMAGE = 3;
/** Seconds before the same tile can shake the camera again (unless it is destroyed). */
const HULL_SHAKE_TILE_COOLDOWN = 0.6;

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
  readonly buildings: BuildingsView;
  readonly drones: DroneView;
  readonly flyers: ItemFlyers;
  readonly particles: Particles;
  readonly flashes: Flashes;
  readonly overlay: OverlayView;
  /** Hover / selection outline over buildings, blueprints and piles (set by the controller on change). */
  readonly focusBoxes: HighlightBoxes;
  /** Deconstruct tool preview (set by the placement tool). */
  readonly previewBoxes: HighlightBoxes;
  /** Storm, derelict and surge visuals (T97-T99). */
  readonly story: StoryView;
  /** Room air, breaches, ejecta (T101/T102). */
  readonly air: AirView;
  /** Flames, smoke, sparks, arcs… shared by the views. */
  readonly fx: WorldFx;
  /** Fires and fire damage (T142/T143). */
  readonly fires: FireView;
  /** Machine activity, output pops (T104-T106). */
  readonly machines: MachinesView;
  /** Tug flashes, glinting debris (T115, T117). */
  readonly catches: CatchView;
  /** Level of detail of the models, by zoom. */
  readonly detail: ModelDetail;

  /** Set by the player controller each frame. */
  hoverId: number | null = null;
  /** Drone under the cursor / selected drone (ringed). */
  hoverDrone: number | null = null;
  selectedDrone: number | null = null;
  /** Hovered / selected building (set by the controller): a collector shows its range + catch zone. */
  hoverBuilding: number | null = null;
  selectedBuilding: number | null = null;
  hintId: number | null = null;
  /** Whose Core beam gets the lock ring (every player's beam is drawn). */
  playerId = 'local';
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
  /** Drone hover / selection: a soft outline (drones are small; a building-strength box swamps them). */
  private readonly droneBoxes: HighlightBoxes;
  private readonly droneBoxList: BoxSpec[] = [];
  readonly rangeRing: Ring;
  private readonly focusRanges: CollectorRanges;
  /** Out-of-reach debris guide line (hover). */
  private readonly guideLines: DashLines;
  private readonly reach = { inRange: true, x: 0, z: 0 };
  private readonly focusZones: CollectorZone[] = [];
  private time = 0;
  /** Render time each tile last shook the camera (hull hit cooldown). */
  private readonly hullShakeAt = new Map<number, number>();
  private haloFlash = 0;
  /** Base sun key and bloom intensity (a power surge dips / boosts them: StoryView, T112). */
  private sunBase = 1;
  private bloomBase = 1;
  private pauseK = 0;
  private heldAlpha = 1;
  private readonly v1 = new THREE.Vector3();
  private readonly v2 = new THREE.Vector3();
  private readonly c = new THREE.Color();
  private readonly offs: (() => void)[] = [];
  /** Render-only hazard light phase per volatile debris. */
  private readonly fusePhase = new Map<number, number>();
  /** Emitter id -> collector building, rebuilt each frame (beam origins). */
  private readonly eidByEmitter = new Map<number, number>();
  /** Seconds until the next throttled shadow map redraw. */
  private shadowT = 0;
  private shadowStructure = -1;
  private shadowBuildings = -1;
  /** Warm-up pass: sync the views without drawing. */
  private noDraw = false;

  constructor(container: HTMLElement, game: Game) {
    this.game = game;
    this.ctx = new RenderContext(container, this.rig.camera);
    const scene = this.ctx.scene;
    this.backdrop = new Backdrop(scene);
    this.sunBase = this.backdrop.sun.intensity;
    this.bloomBase = this.ctx.bloom.intensity;
    this.station = new StationView(scene, game);
    this.debris = new DebrisView(scene, game.sim.registry);
    this.beams = new Beams(scene);
    this.particles = new Particles(scene);
    this.fx = new WorldFx(scene);
    this.flashes = new Flashes(scene);
    this.buildings = new BuildingsView(scene, game);
    this.drones = new DroneView(scene, game, this.particles);
    this.flyers = new ItemFlyers(scene);
    this.markers = new Markers(scene);
    this.hoverRing = new Ring(scene, 6, 0.1);
    this.lockRing = new Ring(scene, 3, 0.12);
    this.hintRing = new Ring(scene, 0, 0.12);
    this.halo = new Ring(scene, 48, 0.03);
    this.rangeRing = new Ring(scene, 64, 0.012);
    this.droneBoxes = new HighlightBoxes(scene, 4, { fill: 0.025, edge: 0.5, pulseSpeed: 3, pulseDepth: 0.2 });
    this.focusBoxes = new HighlightBoxes(scene, 4, { fill: 0.08, edge: 0.75, pulseSpeed: 4, pulseDepth: 0.3 });
    this.previewBoxes = new HighlightBoxes(scene, 512, { fill: 0.26, edge: 1, pulseSpeed: 6, pulseDepth: 0.25, renderOrder: 4 });
    this.overlay = new OverlayView(scene, game, (o) => this.ctx.labelAnchor(o));
    this.focusRanges = new CollectorRanges(scene);
    this.guideLines = new DashLines(scene, 6);
    this.story = new StoryView(scene, game, { debris: this.debris, buildings: this.buildings, particles: this.particles, flashes: this.flashes, fx: this.fx, rig: this.rig });
    this.air = new AirView(scene, game, { particles: this.particles, flashes: this.flashes, debris: this.debris, drones: this.drones, station: this.station, rig: this.rig });
    this.fires = new FireView(scene, game, { fx: this.fx, rig: this.rig, dronePoses: this.drones.poses });
    this.machines = new MachinesView(scene, game, this.fx);
    this.catches = new CatchView(scene, game, { debris: this.debris, particles: this.particles, flashes: this.flashes, fx: this.fx });
    this.detail = new ModelDetail(scene);
    this.station.dronePoses = this.drones.poses;
    const fit = () => {
      this.particles.setViewportHeight(window.innerHeight);
      this.fx.smoke.setViewportHeight(window.innerHeight);
    };
    fit();
    window.addEventListener('resize', fit);
    this.offs.push(() => window.removeEventListener('resize', fit));
    this.flyers.onArrive = () => this.station.squashCore(0.35);
    this.subscribe();
  }

  async load(): Promise<void> {
    await Promise.all([this.station.load(), this.debris.preload(), this.buildings.load(), this.drones.load()]);
  }

  /**
   * Shader warm-up (T67), after `load`: sync the views once (so the station, drones and debris
   * exist), keep every building def's instanced variants in the graph, pre-compile the scene's
   * programs and draw one full frame (shadow + post-processing), so the first real frame doesn't
   * stall compiling shaders.
   */
  async warmUp(): Promise<void> {
    this.buildings.setWarm(true);
    this.noDraw = true;
    try {
      this.update(1, 0, this.game.sim.paused);
    } finally {
      this.noDraw = false;
    }
    await this.ctx.warmUp();
    // Draw the other levels of detail once too: that uploads them, so the first zoom out doesn't stall.
    const { level } = this.detail;
    for (const l of [0, 1, 2, level] as const) {
      this.detail.show(l);
      this.ctx.render(0);
    }
    this.buildings.setWarm(false);
  }

  dispose(): void {
    for (const off of this.offs) off();
    this.story.dispose();
    this.air.dispose();
    this.fires.dispose();
    this.machines.dispose();
    this.fx.dispose();
    this.catches.dispose();
    this.ctx.dispose();
  }

  // ------------------------------------------------------------------ sim events -> feedback

  private subscribe(): void {
    const ev = this.game.sim.events;
    this.offs.push(
      ev.on('salvage.captured', (e) => {
        const wreck = isBigCatch(e.def);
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
        // A collector keeps its catch: the icons fly into it, and the Core doesn't react.
        const zone = e.byCollector ? this.game.collectorZones().find((z) => z.eid === e.catcher) : undefined;
        this.flyers.launch(e.x, e.z, e.loot, zone ? { x: zone.x, z: zone.z } : undefined);
        if (!zone) {
          this.station.squashCore(wreck ? 1 : 0.6);
          this.haloFlash = Math.min(1.5, this.haloFlash + (wreck ? 1.5 : 0.8));
        }
        this.shake('catch', wreck ? TRAUMA.large : clean ? 0.06 : TRAUMA.small);
      }),
      ev.on('salvage.jackpot', () => {
        this.station.squashCore(1);
        this.haloFlash = 1.5;
        this.shake('catch', TRAUMA.medium);
      }),
      // Debris that hit a structure breaks up: a small grey puff and a spark (no loot).
      ev.on('salvage.wrecked', (e) => {
        const r = Math.max(0.5, e.radius);
        this.flashes.spawn(e.x, 0.5, e.z, ORANGE, r * 0.8, 0.25, this.flashI(2), 1.5);
        this.particles.burst(e.x, 0.4, e.z, { count: 14, color: 0x8a8580, intensity: 0.6, speed: [1, 3], life: [0.5, 1.1], size: [0.15, 0.35], drag: 1.5 });
        this.particles.burst(e.x, 0.4, e.z, { count: 8, color: ORANGE, intensity: 3, speed: [2, 5], life: [0.15, 0.35], size: [0.06, 0.12] });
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
        this.shake('explosion', TRAUMA.large);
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
        this.hullShake(e.tile, e.amount, e.destroyed, e.destroyed ? TRAUMA.large * 0.8 : big ? TRAUMA.medium : TRAUMA.small);
      }),
      ev.on('construction.completed', (e) => {
        const tile = !!this.game.sim.registry.buildings.tryGet(e.def)?.tile;
        this.particles.burst(e.x, 0.2, e.z, {
          count: tile ? 8 : 24,
          color: CYAN,
          intensity: 2.5,
          speed: [1, 3.5],
          life: [0.3, 0.7],
          size: [0.08, 0.18],
        });
        this.flashes.spawn(e.x, 0.5, e.z, CYAN, tile ? 1.1 : 2, 0.3, this.flashI(tile ? 1.5 : 3));
        if (!tile) this.rig.addTrauma(TRAUMA.small * 0.6);
      }),
      ev.on('construction.deconstructed', (e) => {
        this.particles.burst(e.x, 0.3, e.z, { count: 16, color: ORANGE, intensity: 2.5, speed: [1, 3], life: [0.3, 0.6], size: [0.06, 0.14] });
        this.particles.burst(e.x, 0.3, e.z, { count: 10, color: 0x9aa3ad, intensity: 0.6, speed: [0.5, 2], life: [0.6, 1.2], size: [0.15, 0.3] });
      }),
      ev.on('construction.destroyed', (e) => {
        // A platform scrapped outright (T111): a sharp flash and grey fragments.
        this.flashes.spawn(e.x, 0.2, e.z, ORANGE, 1.2, 0.25, this.flashI(2));
        this.particles.burst(e.x, 0.1, e.z, { count: 14, color: 0x9aa3ad, intensity: 0.8, speed: [1, 3], life: [0.5, 1], size: [0.1, 0.22] });
      }),
      ev.on('drone.fabricated', (e) => {
        this.flashes.spawn(e.x, 0.4, e.z, CYAN, 1.8, 0.4, this.flashI(3));
        this.particles.burst(e.x, 0.3, e.z, { count: 20, color: CYAN, intensity: 3, speed: [1, 3], life: [0.3, 0.6], size: [0.06, 0.14] });
        this.station.squashCore(0.4);
      }),
      ev.on('drone.destroyed', (e) => {
        // A small puff: a few orange sparks and grey smoke where it stood.
        this.flashes.spawn(e.x, 0.4, e.z, ORANGE, 1, 0.2, this.flashI(1.5));
        this.particles.burst(e.x, 0.35, e.z, { count: 10, color: ORANGE, intensity: 2, speed: [1, 2.5], life: [0.2, 0.45], size: [0.05, 0.1] });
        this.particles.burst(e.x, 0.35, e.z, { count: 8, color: 0x9aa3ad, intensity: 0.5, speed: [0.3, 1.2], life: [0.5, 1], size: [0.12, 0.24], lift: 0.6, drag: 2 });
      }),
      ev.on('drone.dropoff', (e) => {
        const col = ITEM_COLORS[e.item];
        if (col) this.particles.burst(e.x, 0.4, e.z, { count: 4, color: col, intensity: 2, speed: [0.4, 1.2], life: [0.2, 0.4], size: [0.06, 0.1] });
      }),
      ev.on('inventory.overflow', (e) => {
        // Excess loot fizzles at the Core: a red-grey spark puff per lost item.
        for (const l of e.lost) {
          const col = ITEM_COLORS[l.item] ?? '#9aa3ad';
          this.particles.burst(e.x, 1.2, e.z, { count: Math.min(14, 3 + l.qty * 2), color: col, intensity: 1.4, speed: [1.5, 3.5], life: [0.4, 0.8], size: [0.06, 0.12], lift: 1.2, drag: 3 });
        }
        this.particles.burst(e.x, 1.2, e.z, { count: 12, color: 0xff4a3a, intensity: 2.2, speed: [2, 4], life: [0.15, 0.35], size: [0.05, 0.1], drag: 4 });
        this.flashes.spawn(e.x, 1.2, e.z, 0xff4a3a, 1.2, 0.25, this.flashI(2));
      }),
    );
  }

  private flashI(i: number): number {
    return this.reduceFlash ? i * 0.35 : i;
  }

  /** Shake from a repeating source, through its channel's budget (SHAKE_LIMIT). */
  private shake(channel: keyof typeof SHAKE_LIMIT, amount: number): void {
    const l = SHAKE_LIMIT[channel];
    this.rig.addTraumaLimited(channel, amount, l.perSecond, l.burst);
  }

  /** Hull hit shake: tiny scrapes and repeat hits on one tile don't add up (debris stuck on a wall). */
  private hullShake(tile: number, damage: number, destroyed: boolean, amount: number): void {
    if (!destroyed) {
      if (damage < HULL_SHAKE_MIN_DAMAGE) return;
      const last = this.hullShakeAt.get(tile);
      if (last !== undefined && this.time - last < HULL_SHAKE_TILE_COOLDOWN) return;
    }
    if (this.hullShakeAt.size > 256)
      for (const [t, at] of this.hullShakeAt) if (this.time - at >= HULL_SHAKE_TILE_COOLDOWN) this.hullShakeAt.delete(t);
    this.hullShakeAt.set(tile, this.time);
    this.shake('hull', amount);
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

  /** As `update` without drawing (a hidden tab in co-op): effects run out instead of piling up. */
  updateHidden(alpha: number, dt: number, paused: boolean): void {
    this.noDraw = true;
    try {
      this.update(alpha, dt, paused);
    } finally {
      this.noDraw = false;
    }
  }

  update(alpha: number, dt: number, paused: boolean): void {
    this.time += dt;
    // Gameplay pause: physics / drone prev+current stop advancing, so hold the last alpha (the
    // exact pose on screen). Jumping to alpha 1 snapped everything forward on pause and back on
    // resume.
    if (paused) alpha = this.heldAlpha;
    else this.heldAlpha = alpha;
    const g = this.game;
    const realDt = dt;

    // Pause: desaturate the world, dim the Core.
    this.pauseK += ((paused ? 1 : 0) - this.pauseK) * (1 - Math.exp(-8 * realDt));
    this.ctx.saturation.saturation = this.ctx.gradeSaturation - 0.9 * this.pauseK;
    this.station.setPausedDim(paused);

    // Debris (interpolated) + tints.
    const field = g.salvage.field;
    this.debris.tint.clear();
    if (this.hoverId !== null) this.debris.tint.set(this.hoverId, 1.7);
    const coreEm = g.beamOf(this.playerId);
    for (const t of coreEm?.targets ?? []) this.debris.tint.set(t, 1.45);
    this.catches.tint();
    this.debris.update(g.physics.getRenderSnapshot(), alpha, field);

    this.station.update(realDt, this.targetOfBuilding);
    this.buildings.update(realDt);
    this.drones.update(alpha, realDt);
    this.backdrop.update(realDt);

    // Rings.
    const hp = this.hoverId === null ? undefined : this.debris.poses.get(this.hoverId);
    const hd = this.hoverId === null ? undefined : field.get(this.hoverId);
    this.guideLines.begin();
    if (hp && hd) {
      // Out of every beam's reach: red ring + a dashed guide to the nearest collector (or Core).
      const reach = this.nearestReach(hp.x, hp.z);
      const tug = Math.hypot(hp.x - g.coreX, hp.z - g.coreZ) <= g.tugRange();
      if (reach.inRange) this.hoverRing.set(hp.x, hp.z, this.radiusOf(this.hoverId!) + 0.45, CYAN, 1.6, this.time * 4);
      // Past the beam but a tap still reaches it: a dimmer, still ring.
      else if (tug) this.hoverRing.set(hp.x, hp.z, this.radiusOf(this.hoverId!) + 0.45, CYAN, 0.8, 0);
      else {
        this.hoverRing.set(hp.x, hp.z, this.radiusOf(this.hoverId!) + 0.45, OUT_OF_REACH, 1.8, 0);
        this.guideLines.draw(hp.x, hp.z, reach.x, reach.z, OUT_OF_REACH, 1.3, { width: 0.1, dash: 0.7, phase: this.time * 1.2, y: 0.09 });
      }
    } else this.hoverRing.hide();
    this.guideLines.end();
    const lockId = coreEm?.targets[0];
    const lp = lockId === undefined ? undefined : this.debris.poses.get(lockId);
    if (lp) this.lockRing.set(lp.x, lp.z, this.radiusOf(lockId!) + 0.3, coreEm!.pullSpeed < coreEm!.maxPullSpeed * 0.75 ? 0x6dffd8 : CYAN, 2.2, -this.time * 6);
    else this.lockRing.hide();
    const np = this.hintId === null ? undefined : this.debris.poses.get(this.hintId);
    if (np && this.hintId !== this.hoverId) {
      const pulse = 0.5 + 0.5 * Math.sin(this.time * 3.2);
      this.hintRing.set(np.x, np.z, this.radiusOf(this.hintId!) + 0.35 + pulse * 0.35, CYAN, 0.6 + pulse * 1.4, 0);
    } else this.hintRing.hide();
    const list = this.droneBoxList;
    list.length = 0;
    for (const id of [this.hoverDrone, this.selectedDrone]) {
      if (id === null || (id === this.selectedDrone && id === this.hoverDrone && list.length > 0)) continue;
      const p = this.drones.poses.get(id);
      if (p) list.push({ x: p.x, z: p.z, w: 0.66, d: 0.66, height: 0.55, color: id === this.selectedDrone ? DRONE_SELECT : DRONE_HOVER });
    }
    this.droneBoxes.set(list);
    this.droneBoxes.update(realDt);
    this.focusBoxes.update(realDt);
    this.previewBoxes.update(realDt);
    this.overlay.update(realDt);
    this.updateFocusRanges();
    this.haloFlash = Math.max(0, this.haloFlash - realDt * 2.5);
    // A power surge makes the halo stutter with the station lights (T112).
    const haloDip = 1 - 0.9 * this.story.lightDip;
    this.halo.set(g.coreX, g.coreZ, g.coreStandoff() + 0.55, CYAN, (0.35 + this.haloFlash * 2.2) * haloDip, this.time, 0.02);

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
    const eidByEmitter = this.eidByEmitter;
    eidByEmitter.clear();
    if (tractor.locks.size > 0) for (const [b, id] of g.emitterByEid) eidByEmitter.set(id, b);
    for (const lock of tractor.locks.values()) {
      const tp = this.debris.poses.get(lock.targetId);
      if (!tp) continue;
      for (const emId of lock.emitterIds) {
        const em = tractor.getEmitter(emId);
        if (!em) continue;
        const from = this.v1;
        if (g.isCoreBeam(emId)) from.copy(this.station.coreEye);
        else {
          const eid = eidByEmitter.get(emId) ?? -1;
          if (eid < 0 || !this.station.arrayTip(eid, from)) from.set(em.x, 0.8, em.z);
        }
        this.beams.draw(
          {
            from,
            to: this.v2.set(tp.x, 0.25, tp.z),
            strain: lock.strain,
            overload: Math.min(1, lock.overload / breakTime),
            gentle: em.pullSpeed < em.maxPullSpeed * 0.75,
            width: g.isCoreBeam(emId) ? 0.6 : 0.42,
          },
          this.rig.camera,
          this.time,
        );
      }
    }
    this.catches.drawBeams(this.beams, this.station.coreEye, this.rig.camera, this.time);
    this.beams.end();

    this.fx.begin();
    this.story.reduceFlash = this.reduceFlash;
    this.story.update(realDt, paused);
    // Surge (T112): the station lights dip, the trip blooms.
    this.backdrop.sun.intensity = this.sunBase * (1 - 0.6 * this.story.lightDip);
    this.ctx.bloom.intensity = this.bloomBase + this.story.bloomBoost;
    this.air.reduceFlash = this.reduceFlash;
    this.air.update(realDt, paused);
    this.fires.reduceFlash = this.reduceFlash;
    this.fires.update(realDt, paused);
    this.machines.reduceFlash = this.reduceFlash;
    this.machines.update(realDt, paused);
    this.catches.reduceFlash = this.reduceFlash;
    this.catches.update(realDt, this.time, paused, this.hoverId);

    this.fx.end(paused ? 0 : realDt, this.reduceFlash);
    this.flyers.update(realDt, this.station.coreEye);
    this.particles.update(realDt);
    this.flashes.update(realDt);

    this.fitCameraBounds();
    this.rig.update(realDt);
    this.detail.update(realDt, 1 / this.rig.worldPerPixel(this.ctx.canvas.height));
    this.backdrop.follow(this.rig.camera);
    // Shadows cover what's on screen: centred on the view's ground point, sized by zoom.
    let shadowMoved = false;
    if (this.rig.screenToGround(innerWidth / 2, innerHeight / 2, innerWidth, innerHeight, this.v1))
      shadowMoved = this.backdrop.fitShadow(this.v1, this.rig.zoomDistance * 0.85 + 6);
    this.updateShadowMap(realDt, shadowMoved);
    if (!this.noDraw) this.ctx.render(realDt);
  }

  /**
   * The shadow map is redrawn only when needed (T63): at once when the shadow camera moved or the
   * station / building set changed, otherwise at SHADOW_HZ so drones and doors keep casting.
   */
  private updateShadowMap(dt: number, moved: boolean): void {
    const sm = this.ctx.renderer.shadowMap;
    if (!this.backdrop.sun.castShadow) return;
    const structure = this.game.station.grid.structureVersion;
    const blds = this.buildings.instanceCount;
    this.shadowT -= dt;
    if (moved || this.shadowT <= 0 || structure !== this.shadowStructure || blds !== this.shadowBuildings) {
      sm.needsUpdate = true;
      this.shadowT = 1 / SHADOW_HZ;
      this.shadowStructure = structure;
      this.shadowBuildings = blds;
    }
  }

  /**
   * Whether (x, z) is inside the Core beam's range or any collector's, and the nearest collector
   * (by distance; the Core when there are none) for the out-of-reach guide line.
   */
  private nearestReach(x: number, z: number): { inRange: boolean; x: number; z: number } {
    const g = this.game;
    const out = this.reach;
    const core = g.coreEmitter();
    out.inRange = !!core && (x - core.x) ** 2 + (z - core.z) ** 2 <= core.range * core.range;
    out.x = core?.x ?? g.coreX;
    out.z = core?.z ?? g.coreZ;
    let best = Infinity;
    for (const zn of g.collectorZones()) {
      const d2 = (x - zn.x) ** 2 + (z - zn.z) ** 2;
      if (d2 <= zn.range * zn.range) out.inRange = true;
      if (d2 < best) {
        best = d2;
        out.x = zn.x;
        out.z = zn.z;
      }
    }
    return out;
  }

  /** Range + catch zone of the hovered / selected collector (the Collectors overlay shows all). */
  private updateFocusRanges(): void {
    const list = this.focusZones;
    list.length = 0;
    const h = this.hoverBuilding;
    const sel = this.selectedBuilding;
    if (this.overlay.kind !== 'collectors' && (h !== null || sel !== null))
      for (const z of collectorZones(this.game)) if (z.eid === h || z.eid === sel) list.push(z);
    this.focusRanges.draw(list, this.time);
  }

  /** Shadow casting on/off (perf HUD). */
  get shadows(): boolean {
    return this.backdrop.sun.castShadow;
  }

  set shadows(on: boolean) {
    if (on === this.backdrop.sun.castShadow) return;
    this.backdrop.sun.castShadow = on;
    this.ctx.renderer.shadowMap.needsUpdate = true;
  }

  /**
   * Camera pan limits follow the station grid (bigger grids, e.g. the stress station), and the
   * debris spawn line stays off-screen at every zoom and rotation (T89): pieces drift in from
   * beyond the view instead of popping into existence.
   */
  private fitCameraBounds(): void {
    const st = this.game.station;
    const sc = this.game.salvage.field.config;
    const line = this.game.salvage.field.spawnLine;
    const lineMin = Math.min(line.ax, line.bx);
    const lineMax = Math.max(line.ax, line.bx);
    // Upstream side only: with a rightward drift the line is on the left.
    this.rig.keepOut.minX = sc.driftX >= 0 ? lineMax + SPAWN_HIDE_MARGIN : -Infinity;
    this.rig.keepOut.maxX = sc.driftX < 0 ? lineMin - SPAWN_HIDE_MARGIN : Infinity;
    const b = this.rig.bounds;
    const m = 16; // room to see the debris stream beside the grid
    const minX = st.originX - m;
    const minZ = st.originZ - m;
    if (b.minX === minX && b.minZ === minZ) return;
    b.minX = minX;
    b.minZ = minZ;
    b.maxX = st.originX + st.grid.width + m;
    b.maxZ = st.originZ + st.grid.height + m;
  }

  private radiusOf(id: number): number {
    const d = this.game.salvage.field.get(id);
    if (!d) return 0.5;
    const s = d.def.shape;
    return s.kind === 'ball' ? s.radius : Math.hypot(s.halfX, s.halfZ);
  }
}
