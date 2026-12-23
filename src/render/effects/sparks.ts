/** Sparks: short hot streaks that fly, fall and bounce once or twice off the deck. */
import * as THREE from 'three';
import { StreakMesh } from './streaks';

export interface SparkOptions {
  count: number;
  color: THREE.ColorRepresentation;
  intensity?: number;
  speed: [number, number];
  life: [number, number];
  /** Half thickness (world units). */
  width?: number;
  /** Share of the speed that goes up: 1 = a fountain, 0 = flat along the deck. */
  up?: number;
  /** m/s² down; negative floats up (embers). */
  gravity?: number;
  /** Streak length in seconds of travel. */
  trail?: number;
  /** Direction (XZ) and half angle; omit for all round. */
  dir?: { x: number; z: number; spread: number };
}

interface Spark {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  width: number;
  gravity: number;
  trail: number;
  k: number;
  color: THREE.Color;
}

const DECK = 0.06;

export class Sparks {
  private readonly live: Spark[] = [];
  private readonly pool: Spark[] = [];
  private readonly mesh: StreakMesh;
  private readonly cap: number;

  constructor(scene: THREE.Scene, cap = 900) {
    this.cap = cap;
    this.mesh = new StreakMesh(scene, cap);
  }

  burst(x: number, y: number, z: number, o: SparkOptions): void {
    const up = o.up ?? 0.5;
    for (let i = 0; i < o.count && this.live.length < this.cap; i++) {
      const s = this.pool.pop() ?? { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, age: 0, life: 0, width: 0, gravity: 0, trail: 0, k: 0, color: new THREE.Color() };
      const a = o.dir ? Math.atan2(o.dir.z, o.dir.x) + (Math.random() * 2 - 1) * o.dir.spread : Math.random() * Math.PI * 2;
      const v = o.speed[0] + Math.random() * (o.speed[1] - o.speed[0]);
      const lift = Math.min(1, up * (0.6 + Math.random() * 0.6));
      const flat = Math.sqrt(1 - lift * lift);
      Object.assign(s, { x, y, z, vx: Math.cos(a) * v * flat, vy: v * lift, vz: Math.sin(a) * v * flat, age: 0 });
      s.life = o.life[0] + Math.random() * (o.life[1] - o.life[0]);
      s.width = (o.width ?? 0.018) * (0.7 + Math.random() * 0.6);
      s.gravity = o.gravity ?? 9;
      s.trail = o.trail ?? 0.05;
      s.k = (o.intensity ?? 3) * (0.7 + Math.random() * 0.5);
      s.color.set(o.color);
      this.live.push(s);
    }
  }

  update(dt: number): void {
    this.mesh.begin();
    for (let i = this.live.length - 1; i >= 0; i--) {
      const s = this.live[i]!;
      s.age += dt;
      if (s.age >= s.life) {
        this.live[i] = this.live[this.live.length - 1]!;
        this.live.pop();
        this.pool.push(s);
        continue;
      }
      s.vy -= s.gravity * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.z += s.vz * dt;
      if (s.y < DECK && s.vy < 0) {
        s.y = DECK;
        s.vy *= -0.35;
        s.vx *= 0.6;
        s.vz *= 0.6;
      }
      const fade = 1 - s.age / s.life;
      this.mesh.add(s.x - s.vx * s.trail, Math.max(DECK, s.y - s.vy * s.trail), s.z - s.vz * s.trail, s.x, s.y, s.z, s.color, s.k * fade, s.width * (0.5 + 0.5 * fade));
    }
    this.mesh.end();
  }

  dispose(): void {
    this.mesh.dispose();
  }
}
