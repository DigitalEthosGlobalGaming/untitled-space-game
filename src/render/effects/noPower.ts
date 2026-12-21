/**
 * "No power" warning, readable at normal zoom without the power overlay:
 * - a floating icon (crossed-out bolt in a red/amber badge) over each unpowered building: a pool
 *   of sprites sharing one material, so the pulse is one uniform write;
 * - a pulsing red/amber outline box per building (one instanced HighlightBoxes);
 * - `setDimmed` swaps a model's materials for cached dimmed clones (emissives near off).
 * Set the list only when it changes; `update` just advances the pulse.
 */
import * as THREE from 'three';
import { HighlightBoxes, type BoxSpec } from './highlightBoxes';

const OUTLINE = new THREE.Color(1.5, 0.42, 0.12);

let iconTex: THREE.Texture | null = null;

/** Badge texture: dark disc, amber rim, amber bolt, red slash. */
export function noPowerTexture(): THREE.Texture {
  if (iconTex) return iconTex;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  g.beginPath();
  g.arc(32, 32, 28, 0, Math.PI * 2);
  g.fillStyle = 'rgba(20, 6, 4, 0.85)';
  g.fill();
  g.lineWidth = 4;
  g.strokeStyle = '#ffb347';
  g.stroke();
  g.beginPath();
  g.moveTo(36, 10);
  g.lineTo(19, 35);
  g.lineTo(30, 35);
  g.lineTo(27, 54);
  g.lineTo(45, 28);
  g.lineTo(34, 28);
  g.closePath();
  g.fillStyle = '#ffc04d';
  g.fill();
  g.beginPath();
  g.moveTo(14, 14);
  g.lineTo(50, 50);
  g.lineWidth = 6;
  g.lineCap = 'round';
  g.strokeStyle = '#ff3b30';
  g.stroke();
  iconTex = new THREE.CanvasTexture(c);
  iconTex.colorSpace = THREE.SRGBColorSpace;
  return iconTex;
}

export interface NoPowerSpec {
  /** Outline box over the footprint. */
  box: BoxSpec;
  /** Icon height above the ground. */
  iconY: number;
}

export class NoPowerMarkers {
  private readonly parent: THREE.Object3D;
  private readonly mat: THREE.SpriteMaterial;
  private readonly icons: THREE.Sprite[] = [];
  private readonly boxes: HighlightBoxes;
  private used = 0;
  private time = 0;

  constructor(parent: THREE.Object3D) {
    this.parent = parent;
    this.mat = new THREE.SpriteMaterial({ map: noPowerTexture(), transparent: true, depthWrite: false, depthTest: false });
    this.boxes = new HighlightBoxes(parent, 256, { fill: 0.05, edge: 0.85, pulseSpeed: 4, pulseDepth: 0.6 });
  }

  set(list: readonly NoPowerSpec[]): void {
    const boxes: BoxSpec[] = [];
    this.used = 0;
    for (const s of list) {
      boxes.push({ ...s.box, color: OUTLINE });
      let sp = this.icons[this.used];
      if (!sp) {
        sp = new THREE.Sprite(this.mat);
        sp.scale.setScalar(0.55);
        sp.renderOrder = 30;
        this.icons.push(sp);
        this.parent.add(sp);
      }
      this.used++;
      sp.visible = true;
      sp.position.set(s.box.x, s.iconY, s.box.z);
    }
    for (let i = this.used; i < this.icons.length; i++) this.icons[i]!.visible = false;
    this.boxes.set(boxes);
  }

  update(dt: number): void {
    this.time += dt;
    this.boxes.update(dt);
    const k = 0.5 + 0.5 * Math.sin(this.time * 4);
    this.mat.opacity = 0.7 + 0.3 * k;
  }
}

const dimmed = new WeakMap<THREE.Material, THREE.Material>();
const DIM_OF = 'noPowerDimOf';

/** The cached dimmed clone of `m` (darker colour, emissive almost off). */
export function dimOf(m: THREE.Material): THREE.Material {
  let d = dimmed.get(m);
  if (!d) {
    d = m.clone();
    const s = d as THREE.MeshStandardMaterial;
    if (s.color) s.color.multiplyScalar(0.55);
    if (typeof s.emissiveIntensity === 'number') s.emissiveIntensity *= 0.08;
    d.userData[DIM_OF] = m;
    dimmed.set(m, d);
  }
  return d;
}

/** Dim (or restore) every mesh under `root`: darker colour, emissives almost off. Cached clones. */
export function setDimmed(root: THREE.Object3D, on: boolean): void {
  if ((root.userData.noPowerDimmed ?? false) === on) return;
  root.userData.noPowerDimmed = on;
  const swap = (m: THREE.Material): THREE.Material => (on ? dimOf(m) : ((m.userData[DIM_OF] as THREE.Material | undefined) ?? m));
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(swap) : swap(mesh.material);
  });
}
