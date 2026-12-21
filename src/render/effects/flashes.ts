/**
 * Short additive glow flashes (explosions, captures, beam snaps) from a sprite pool.
 */
import * as THREE from 'three';

let glowTex: THREE.Texture | null = null;
export function glowTexture(): THREE.Texture {
  if (glowTex) return glowTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.25, 'rgba(255,255,255,0.55)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  glowTex = new THREE.CanvasTexture(c);
  return glowTex;
}

interface Flash {
  sprite: THREE.Sprite;
  t: number;
  dur: number;
  size: number;
  grow: number;
  color: THREE.Color;
  intensity: number;
}

export class Flashes {
  private readonly pool: Flash[] = [];
  private readonly scene: THREE.Scene;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
  }

  spawn(x: number, y: number, z: number, color: THREE.ColorRepresentation, size: number, dur: number, intensity = 3, grow = 1.6): void {
    let f = this.pool.find((p) => p.t >= p.dur);
    if (!f) {
      const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: glowTexture(), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }),
      );
      f = { sprite, t: 0, dur: 0, size: 0, grow: 1, color: new THREE.Color(), intensity: 1 };
      this.pool.push(f);
      this.scene.add(sprite);
    }
    f.t = 0;
    f.dur = dur;
    f.size = size;
    f.grow = grow;
    f.intensity = intensity;
    f.color.set(color);
    f.sprite.position.set(x, y, z);
    f.sprite.visible = true;
    this.apply(f);
  }

  update(dt: number): void {
    for (const f of this.pool) {
      if (f.t >= f.dur) continue;
      f.t += dt;
      if (f.t >= f.dur) {
        f.sprite.visible = false;
        continue;
      }
      this.apply(f);
    }
  }

  private apply(f: Flash): void {
    const k = f.t / f.dur;
    const fade = (1 - k) * (1 - k);
    const s = f.size * (1 + (f.grow - 1) * (1 - (1 - k) * (1 - k)));
    f.sprite.scale.set(s, s, 1);
    (f.sprite.material as THREE.SpriteMaterial).color.copy(f.color).multiplyScalar(f.intensity * fade);
  }
}
