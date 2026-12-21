/**
 * Captured loot as item icons: they pop out of the catch point (overshoot), then arc into the
 * Core, or into the collector that caught them. Until a Core-bound icon lands, its quantity counts
 * as "in flight" so the inventory display ticks up exactly when the icon arrives.
 */
import * as THREE from 'three';
import { itemIconTexture } from '../itemIcons';

interface Flyer {
  sprite: THREE.Sprite;
  item: string;
  qty: number;
  t: number;
  delay: number;
  start: THREE.Vector3;
  pop: THREE.Vector3;
  active: boolean;
  /** Fixed destination (a collector), or null to fly to the Core and count as in flight. */
  dest: THREE.Vector3 | null;
}

const POP = 0.28;
const FLY = 0.55;

export class ItemFlyers {
  /** item -> quantity still flying. */
  readonly inFlight = new Map<string, number>();
  onArrive: ((item: string, qty: number) => void) | null = null;

  private readonly pool: Flyer[] = [];
  /** Flyers bound for a collector (fixed destination; not counted in flight). */
  private readonly dests = new Set<Flyer>();
  private readonly scene: THREE.Scene;
  private readonly tmp = new THREE.Vector3();
  private readonly ctrl = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    this.scene = scene;
  }

  /** Launch icons for a capture. Large stacks are split across a few icons. */
  launch(x: number, z: number, loot: readonly { item: string; qty: number }[], dest?: { x: number; z: number }): void {
    let n = 0;
    for (const l of loot) {
      const icons = Math.min(l.qty, 3);
      for (let i = 0; i < icons; i++) {
        const share = Math.floor(l.qty / icons) + (i < l.qty % icons ? 1 : 0);
        this.spawn(l.item, share, x, z, n++, dest);
      }
    }
  }

  private spawn(item: string, qty: number, x: number, z: number, index: number, dest?: { x: number; z: number }): void {
    let f = this.pool.find((p) => !p.active);
    if (!f) {
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ depthTest: false, transparent: true }));
      sprite.renderOrder = 10;
      f = { sprite, item, qty, t: 0, delay: 0, start: new THREE.Vector3(), pop: new THREE.Vector3(), active: false, dest: null };
      this.pool.push(f);
      this.scene.add(f.sprite);
    }
    const mat = f.sprite.material as THREE.SpriteMaterial;
    mat.map = itemIconTexture(item);
    mat.color.setScalar(1.6);
    mat.needsUpdate = true;
    f.item = item;
    f.qty = qty;
    f.t = 0;
    f.delay = index * 0.07;
    f.active = true;
    f.start.set(x, 0.6, z);
    const a = index * 2.399 + Math.random() * 0.5;
    const r = 0.9 + Math.random() * 0.5;
    f.pop.set(x + Math.cos(a) * r, 1.6 + Math.random() * 0.6, z + Math.sin(a) * r);
    f.sprite.position.copy(f.start);
    f.sprite.scale.setScalar(0.01);
    f.sprite.visible = true;
    if (dest) {
      f.dest ??= new THREE.Vector3();
      f.dest.set(dest.x, 0.9, dest.z);
      this.dests.add(f);
    } else {
      this.dests.delete(f);
      this.inFlight.set(item, (this.inFlight.get(item) ?? 0) + qty);
    }
  }

  update(dt: number, coreTarget: THREE.Vector3): void {
    for (const f of this.pool) {
      if (!f.active) continue;
      const toCollector = this.dests.has(f);
      const target = toCollector ? f.dest! : coreTarget;
      f.t += dt;
      const t = f.t - f.delay;
      if (t < 0) continue;
      if (t < POP) {
        const k = t / POP;
        const e = 1 - Math.pow(1 - k, 3);
        f.sprite.position.lerpVectors(f.start, f.pop, e);
        const c1 = 1.70158;
        const back = 1 + (c1 + 1) * Math.pow(k - 1, 3) + c1 * Math.pow(k - 1, 2);
        f.sprite.scale.setScalar(0.75 * back);
      } else if (t < POP + FLY) {
        const k = (t - POP) / FLY;
        const e = k * k * (3 - 2 * k);
        // Quadratic bezier: pop -> (lifted midpoint) -> Core or collector.
        this.ctrl.lerpVectors(f.pop, target, 0.5).setY(Math.max(f.pop.y, target.y) + 1.5);
        this.tmp.lerpVectors(f.pop, this.ctrl, e);
        f.sprite.position.lerpVectors(this.tmp, this.ctrl.lerp(target, e), e);
        f.sprite.scale.setScalar(0.75 * (1 - 0.55 * e));
      } else {
        f.active = false;
        f.sprite.visible = false;
        if (toCollector) {
          this.dests.delete(f);
          continue;
        }
        const left = (this.inFlight.get(f.item) ?? 0) - f.qty;
        if (left > 0) this.inFlight.set(f.item, left);
        else this.inFlight.delete(f.item);
        this.onArrive?.(f.item, f.qty);
      }
    }
  }
}
