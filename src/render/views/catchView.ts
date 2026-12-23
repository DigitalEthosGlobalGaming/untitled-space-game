/**
 * The player's own catching (T115, T117): the beam flash of a tug, the ring that closes on the
 * hovered piece while the beam recharges, the shimmer of glinting debris and the burst when one is
 * caught. Reads sim state and events only.
 */
import * as THREE from 'three';
import type { Game } from '../../game/game';
import { shapeRadius } from '../../sim/salvage/types';
import type { Beams } from '../effects/beams';
import type { Flashes } from '../effects/flashes';
import type { WorldFx } from '../effects/worldFx';
import type { Particles } from '../effects/particles';
import { Ring } from '../effects/rings';
import { ITEM_COLORS } from '../itemIcons';
import type { DebrisView } from './debrisView';

const CYAN = 0x5fe3ff;
const GOLD = 0xffd66b;
/** Seconds the tug's beam flash is on screen. */
const TUG_FLASH = 0.18;
/** Facets of a glinting piece that catch the light in turn, and seconds each glint lasts. */
const GLINTS = 7;
const GLINT_LIFE = 0.55;
/** Seconds between two motes shed by a glinting piece. */
const MOTE_EVERY = 0.12;

interface Glint {
  sprite: THREE.Sprite;
  /** Where on the piece (unit sphere, turns with it), age and size. */
  a: number;
  up: number;
  age: number;
  size: number;
}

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
  fx: WorldFx;
}

export class CatchView {
  reduceFlash = false;
  /** Fraction of the local player's tug cooldown left (set by the controller). */
  cooldown = 0;

  private readonly game: Game;
  private readonly deps: CatchViewDeps;
  private readonly tugs: TugFlash[] = [];
  private readonly coolRing: Ring;
  private readonly glints: Glint[] = [];
  /** The long flare now and then, to spot it from far off. */
  private readonly flare: THREE.Sprite;
  /** Stars thrown out when one is caught. */
  private readonly thrown: { sprite: THREE.Sprite; x: number; y: number; z: number; vx: number; vy: number; vz: number; age: number; life: number }[] = [];
  private readonly gold = new THREE.Color(GOLD);
  private readonly pale = new THREE.Color(0xc8f6ff);
  private readonly to = new THREE.Vector3();
  private readonly offs: (() => void)[];
  private moteT = 0;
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
    const star = starTexture();
    this.flare = sprite(star);
    for (let i = 0; i < GLINTS; i++) this.glints.push({ sprite: sprite(star), a: 0, up: 0, age: (i / GLINTS) * -GLINT_LIFE * 2, size: 1 });
    for (let i = 0; i < 14; i++) this.thrown.push({ sprite: sprite(star), x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, age: 1, life: 0 });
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
    const { sparks } = this.deps.fx;
    sparks.burst(e.x, 0.6, e.z, { count: 90, color: GOLD, intensity: this.flash(5), speed: [3, 9], life: [0.6, 1.5], up: 0.65, width: 0.026 });
    sparks.burst(e.x, 0.6, e.z, { count: 40, color: ITEM_COLORS[e.item] ?? CYAN, intensity: this.flash(4), speed: [1.5, 5], life: [0.7, 1.4], up: 0.85 });
    for (const t of this.thrown) {
      const a = Math.random() * Math.PI * 2;
      const v = 1.5 + Math.random() * 3;
      Object.assign(t, { x: e.x, y: 0.7, z: e.z, vx: Math.cos(a) * v, vy: 1.5 + Math.random() * 3, vz: Math.sin(a) * v, age: 0, life: 0.8 + Math.random() * 0.7 });
    }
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

    this.updateGlint(paused ? 0 : dt, time);
    this.updateThrown(paused ? 0 : dt);
  }

  /** The piece itself sparkles: facets flash one after another, turning with it; motes fall behind. */
  private updateGlint(dt: number, time: number): void {
    const d = this.game.salvage.field.list.find((o) => o.prize);
    const p = d && this.deps.debris.poses.get(d.id);
    const calm = this.reduceFlash;
    this.flare.visible = !!p;
    if (!d || !p) {
      for (const g of this.glints) g.sprite.visible = false;
      return;
    }
    const r = shapeRadius(d.def.shape);
    for (const g of this.glints) {
      g.age += dt * (calm ? 0.4 : 1);
      if (g.age >= GLINT_LIFE) {
        g.age = -Math.random() * GLINT_LIFE;
        g.a = Math.random() * Math.PI * 2;
        g.up = Math.random();
        g.size = 0.45 + Math.random() * 0.75;
      }
      const on = g.age > 0;
      g.sprite.visible = on;
      if (!on) continue;
      const k = Math.sin((g.age / GLINT_LIFE) * Math.PI) ** 2;
      const flat = Math.sqrt(1 - g.up * g.up) * r;
      const a = g.a + time * 0.7;
      g.sprite.position.set(p.x + Math.cos(a) * flat, 0.35 + g.up * r, p.z + Math.sin(a) * flat);
      g.sprite.scale.setScalar(g.size * (0.4 + 0.6 * k));
      const m = g.sprite.material;
      m.rotation = calm ? 0 : g.a + g.age * 1.6;
      m.color.copy(g.up > 0.5 ? this.pale : this.gold).multiplyScalar((calm ? 1 : 3) * k);
    }
    const beat = (time * 0.55) % 1;
    const flare = calm ? 0.35 : Math.max(0, Math.sin(Math.min(1, beat * 3.2) * Math.PI)) ** 3;
    this.flare.position.set(p.x, 0.6 + r, p.z);
    this.flare.scale.set(0.2 + 3.4 * flare, 0.2 + 2.4 * flare, 1);
    this.flare.material.rotation = 0;
    this.flare.material.color.copy(this.pale).lerp(this.gold, 0.35).multiplyScalar(2.4 * flare);

    this.moteT -= dt;
    if (dt <= 0 || this.moteT > 0) return;
    this.moteT = MOTE_EVERY * (calm ? 3 : 1);
    const a = Math.random() * Math.PI * 2;
    this.deps.fx.sparks.burst(p.x + Math.cos(a) * r, 0.3 + Math.random() * r, p.z + Math.sin(a) * r, { count: 1, color: Math.random() < 0.6 ? GOLD : 0xc8f6ff, intensity: calm ? 1.5 : 3.5, speed: [0.2, 0.7], life: [0.6, 1.3], up: 0.5, gravity: 0.2, width: 0.016, trail: 0.12 });
  }

  private updateThrown(dt: number): void {
    for (const t of this.thrown) {
      t.age += dt;
      t.sprite.visible = t.age < t.life;
      if (!t.sprite.visible) continue;
      t.vy -= 5 * dt;
      t.x += t.vx * dt;
      t.y = Math.max(0.2, t.y + t.vy * dt);
      t.z += t.vz * dt;
      const k = 1 - t.age / t.life;
      t.sprite.position.set(t.x, t.y, t.z);
      t.sprite.scale.setScalar(0.3 + 0.8 * k);
      t.sprite.material.rotation = t.age * 5;
      t.sprite.material.color.copy(this.gold).multiplyScalar(this.flash(3) * k);
    }
  }
}
