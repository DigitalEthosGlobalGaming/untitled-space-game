/**
 * The player's own catching (T115, T117): the beam flash of a tug, the ring that closes on the
 * hovered piece while the beam recharges, the shimmer of glinting debris and the burst when one is
 * caught. Reads sim state and events only.
 */
import * as THREE from 'three';
import type { Game } from '../../game/game';
import { shapeRadius } from '../../sim/salvage/types';
import type { Beams } from '../effects/beams';
import { glowTexture, type Flashes } from '../effects/flashes';
import type { Particles } from '../effects/particles';
import { Ring } from '../effects/rings';
import { ITEM_COLORS } from '../itemIcons';
import type { DebrisView } from './debrisView';

const CYAN = 0x5fe3ff;
const GOLD = 0xffd66b;
/** Seconds the tug's beam flash is on screen. */
const TUG_FLASH = 0.18;
/** Seconds between two sparkles around a glinting piece. */
const SPARKLE_EVERY = 0.09;

interface TugFlash {
  eid: number;
  x: number;
  z: number;
  t: number;
}

/** Four-pointed star, for the twinkle. */
function starTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  g.translate(64, 64);
  g.fillStyle = '#fff';
  g.shadowColor = '#fff';
  g.shadowBlur = 8;
  g.beginPath();
  for (let i = 0; i < 8; i++) {
    const r = i % 2 === 0 ? 58 : 7;
    const a = (i * Math.PI) / 4;
    g.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  g.closePath();
  g.fill();
  return new THREE.CanvasTexture(c);
}

export interface CatchViewDeps {
  debris: DebrisView;
  particles: Particles;
  flashes: Flashes;
}

export class CatchView {
  reduceFlash = false;
  /** Fraction of the local player's tug cooldown left (set by the controller). */
  cooldown = 0;

  private readonly game: Game;
  private readonly deps: CatchViewDeps;
  private readonly tugs: TugFlash[] = [];
  private readonly coolRing: Ring;
  private readonly glow: THREE.Sprite;
  private readonly star: THREE.Sprite;
  private readonly gold = new THREE.Color(GOLD);
  private readonly pale = new THREE.Color(0xc8f6ff);
  private readonly c = new THREE.Color();
  private readonly to = new THREE.Vector3();
  private readonly offs: (() => void)[];
  private sparkleT = 0;
  /** Cooldown as drawn (the sim's steps at 20 Hz, smoothed). */
  private coolShown = 0;

  constructor(scene: THREE.Scene, game: Game, deps: CatchViewDeps) {
    this.game = game;
    this.deps = deps;
    this.coolRing = new Ring(scene, 0, 0.05);
    const sprite = (map: THREE.Texture): THREE.Sprite => {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
      s.visible = false;
      s.renderOrder = 6;
      scene.add(s);
      return s;
    };
    this.glow = sprite(glowTexture());
    this.star = sprite(starTexture());
    const ev = game.sim.events;
    this.offs = [ev.on('beam.tugged', (e) => this.tugged(e)), ev.on('salvage.jackpot', (e) => this.jackpot(e))];
  }

  dispose(): void {
    for (const off of this.offs) off();
  }

  private flash(i: number): number {
    return this.reduceFlash ? i * 0.35 : i;
  }

  private tugged(e: { eid: number; x: number; z: number; speed: number }): void {
    this.tugs.push({ eid: e.eid, x: e.x, z: e.z, t: 0 });
    // Sparks fly off toward the Core, more for a piece that really moves.
    const dx = this.game.coreX - e.x;
    const dz = this.game.coreZ - e.z;
    const d = Math.hypot(dx, dz) || 1;
    const k = Math.min(1, e.speed / this.game.salvage.tuning.tugMaxSpeed);
    const { particles, flashes } = this.deps;
    flashes.spawn(e.x, 0.45, e.z, CYAN, 1 + 0.9 * k, 0.18, this.flash(3.5), 1.4);
    particles.burst(e.x, 0.35, e.z, {
      count: Math.round(5 + 9 * k),
      color: CYAN,
      intensity: 3,
      speed: [2, 3 + 5 * k],
      life: [0.12, 0.3],
      size: [0.06, 0.14],
      drag: 4,
      dir: { x: dx / d, z: dz / d, spread: 0.45 },
    });
  }

  private jackpot(e: { item: string; x: number; z: number }): void {
    const { particles, flashes } = this.deps;
    flashes.spawn(e.x, 0.8, e.z, GOLD, 5, 0.7, this.flash(4), 1.8);
    flashes.spawn(e.x, 0.9, e.z, 0xffffff, 1.8, 0.25, this.flash(5), 1.4);
    particles.burst(e.x, 0.6, e.z, { count: 60, color: GOLD, intensity: this.flash(4.5), speed: [2, 8], life: [0.6, 1.5], size: [0.1, 0.26], lift: 0.9, drag: 2.2 });
    particles.burst(e.x, 0.6, e.z, { count: 26, color: ITEM_COLORS[e.item] ?? CYAN, intensity: this.flash(3), speed: [1, 4], life: [0.9, 1.8], size: [0.12, 0.24], lift: 1.2, drag: 1.8 });
  }

  /** Brighten glinting pieces (call before the debris view draws). */
  tint(): void {
    for (const d of this.game.salvage.field.list) if (d.prize) this.deps.debris.tint.set(d.id, Math.max(1.55, this.deps.debris.tint.get(d.id) ?? 0));
  }

  /** Draw the tug flashes: a wide beam that snaps thin (call between beams.begin and beams.end). */
  drawBeams(beams: Beams, from: THREE.Vector3, camera: THREE.Camera, time: number): void {
    for (const f of this.tugs) {
      const p = this.deps.debris.poses.get(f.eid) ?? f;
      const k = 1 - f.t / TUG_FLASH;
      beams.draw({ from, to: this.to.set(p.x, 0.25, p.z), strain: 0, overload: 0, gentle: false, width: 0.25 + 0.95 * k * k, level: this.flash(0.4 + 1.6 * k) }, camera, time);
    }
  }

  /** `hover`: the debris under the cursor. */
  update(dt: number, time: number, paused: boolean, hover: number | null): void {
    for (let i = this.tugs.length - 1; i >= 0; i--) if ((this.tugs[i]!.t += dt) >= TUG_FLASH) this.tugs.splice(i, 1);

    // Recharging: a thin ring closes onto the hovered piece and is gone when the beam is ready.
    this.coolShown = this.cooldown > this.coolShown ? this.cooldown : this.coolShown + (this.cooldown - this.coolShown) * Math.min(1, dt * 18);
    const hp = hover === null ? undefined : this.deps.debris.poses.get(hover);
    const hd = hover === null ? undefined : this.game.salvage.field.get(hover);
    if (hp && hd && this.coolShown > 0.02) this.coolRing.set(hp.x, hp.z, shapeRadius(hd.def.shape) + 0.45 + 0.9 * this.coolShown, CYAN, 0.35 + 0.5 * (1 - this.coolShown), 0, 0.05);
    else this.coolRing.hide();

    this.updateGlint(dt, time, paused);
  }

  private updateGlint(dt: number, time: number, paused: boolean): void {
    const d = this.game.salvage.field.list.find((o) => o.prize);
    const p = d && this.deps.debris.poses.get(d.id);
    this.glow.visible = this.star.visible = !!p;
    if (!d || !p) return;
    const r = shapeRadius(d.def.shape);
    const calm = this.reduceFlash;
    const slow = 0.5 + 0.5 * Math.sin(time * (calm ? 1.2 : 2.6));
    this.c.copy(this.gold).lerp(this.pale, slow);
    this.glow.position.set(p.x, 0.5, p.z);
    this.glow.scale.setScalar(r * 3.6 + 1 + 0.5 * slow);
    (this.glow.material as THREE.SpriteMaterial).color.copy(this.c).multiplyScalar(calm ? 0.7 : 0.8 + 0.5 * slow);
    // The twinkle: short bright glints off one edge, then the other (a steady star with reduced flash).
    const beat = time * 0.9;
    const twinkle = calm ? 0.6 : Math.pow(Math.max(0, Math.sin((beat % 1) * Math.PI)), 6);
    const side = Math.floor(beat) % 2 === 0 ? 1 : -1;
    this.star.position.set(p.x + side * r * 0.45, 0.9 + r, p.z - r * 0.3);
    this.star.scale.setScalar(0.3 + 2.4 * twinkle);
    const star = this.star.material as THREE.SpriteMaterial;
    star.rotation = calm ? 0 : beat * 0.8;
    star.color.copy(this.pale).multiplyScalar(calm ? 1 : 3 * twinkle);

    if (paused) return;
    this.sparkleT -= dt;
    if (this.sparkleT > 0) return;
    this.sparkleT = SPARKLE_EVERY * (calm ? 3 : 1);
    const a = Math.random() * Math.PI * 2;
    const k = r * (0.6 + Math.random() * 0.7);
    this.deps.particles.burst(p.x + Math.cos(a) * k, 0.4 + Math.random() * 0.7, p.z + Math.sin(a) * k, {
      count: 1,
      color: this.c,
      intensity: calm ? 1.4 : 3.2,
      speed: [0.1, 0.5],
      life: [0.5, 1.1],
      size: [0.1, 0.22],
      lift: 1,
      drag: 1,
    });
  }
}
