/** Electric arcs: jagged lightning between two points, redrawn many times a second, with small forks. */
import * as THREE from 'three';
import { StreakMesh } from './streaks';

export interface Point {
  x: number;
  y: number;
  z: number;
}

export interface ArcOptions {
  color?: THREE.ColorRepresentation;
  intensity?: number;
  /** Seconds. */
  life?: number;
  /** Half thickness of the core. */
  width?: number;
  /** Sideways wander as a share of the length. */
  jag?: number;
  /** Seconds before it strikes. */
  delay?: number;
  onStrike?: () => void;
}

interface Arc {
  from: Point;
  to: Point;
  age: number;
  life: number;
  width: number;
  jag: number;
  k: number;
  color: THREE.Color;
  /** Offsets of the inner joints (3 per joint), re-rolled every REDRAW seconds. */
  joints: Float32Array;
  n: number;
  redraw: number;
  fork: number;
  onStrike: (() => void) | undefined;
}

const REDRAW = 0.045;
const WHITE = new THREE.Color(1, 1, 1);

export class Arcs {
  /** Reduced flashing: arcs hold one shape and are dimmer. */
  calm = false;
  private readonly live: Arc[] = [];
  private readonly mesh: StreakMesh;

  constructor(scene: THREE.Scene, cap = 1600) {
    this.mesh = new StreakMesh(scene, cap);
  }

  strike(from: Point, to: Point, o: ArcOptions = {}): void {
    if (this.live.length >= 90) return;
    const len = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
    const n = Math.max(3, Math.min(16, Math.round(len * 2.4)));
    this.live.push({
      from: { ...from },
      to: { ...to },
      age: -(o.delay ?? 0),
      life: o.life ?? 0.25,
      width: o.width ?? 0.03,
      jag: Math.min(0.6, len * (o.jag ?? 0.12)),
      k: o.intensity ?? 3,
      color: new THREE.Color(o.color ?? 0x8fdcff),
      joints: new Float32Array(n * 3),
      n,
      redraw: 0,
      fork: 0,
      onStrike: o.onStrike,
    });
  }

  update(dt: number): void {
    this.mesh.begin();
    for (let i = this.live.length - 1; i >= 0; i--) {
      const a = this.live[i]!;
      const waiting = a.age < 0;
      a.age += dt;
      if (a.age < 0) continue;
      if (waiting || a.onStrike) {
        a.onStrike?.();
        a.onStrike = undefined;
      }
      if (a.age >= a.life) {
        this.live.splice(i, 1);
        continue;
      }
      a.redraw -= dt;
      if (a.redraw <= 0) {
        a.redraw = this.calm ? Infinity : REDRAW;
        for (let j = 0; j < a.joints.length; j++) a.joints[j] = (Math.random() * 2 - 1) * a.jag;
        a.fork = 1 + Math.floor(Math.random() * (a.n - 1));
      }
      this.draw(a);
    }
    this.mesh.end();
  }

  private draw(a: Arc): void {
    const fade = 1 - a.age / a.life;
    const k = a.k * (this.calm ? 0.4 : 1) * (0.35 + 0.65 * fade);
    let px = a.from.x;
    let py = a.from.y;
    let pz = a.from.z;
    for (let j = 1; j <= a.n; j++) {
      const t = j / a.n;
      const loose = j === a.n ? 0 : Math.sin(t * Math.PI) ** 0.5;
      const o = (j - 1) * 3;
      const x = a.from.x + (a.to.x - a.from.x) * t + a.joints[o]! * loose;
      const y = Math.max(0.08, a.from.y + (a.to.y - a.from.y) * t + a.joints[o + 1]! * loose * 0.6);
      const z = a.from.z + (a.to.z - a.from.z) * t + a.joints[o + 2]! * loose;
      // A coloured sheath around a thin white core.
      this.mesh.add(px, py, pz, x, y, z, a.color, k * 0.5, a.width * 2.6);
      this.mesh.add(px, py, pz, x, y, z, WHITE, k, a.width * 0.7);
      if (j === a.fork) {
        const f = a.jag * 1.6;
        this.mesh.add(x, y, z, x + Math.sign(a.joints[o]!) * f, Math.max(0.08, y - f * 0.4), z + Math.sign(a.joints[o + 2]!) * f, a.color, k * 0.7, a.width);
      }
      px = x;
      py = y;
      pz = z;
    }
  }

  dispose(): void {
    this.mesh.dispose();
  }
}
