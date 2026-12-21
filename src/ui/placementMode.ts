/**
 * Build placement for tractor arrays: a ghost follows the cursor snapped to the grid, tinted
 * green/red for valid/invalid, with its cost (greyed/red when unaffordable) and range preview.
 * Placing sends a command; the sim validates again.
 */
import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { TRACTOR_ARRAY, type Game } from '../game/game';
import { loadModel, normalizedClone, placeholderRoot } from '../render/assets';
import { itemIconUrl } from '../render/itemIcons';
import type { Ring } from '../render/effects/rings';

export class PlacementMode {
  active = false;
  /** Tile under the cursor (valid only while active). */
  tx = 0;
  ty = 0;
  valid = false;
  affordable = false;

  private readonly group = new THREE.Group();
  private readonly tile: THREE.Mesh;
  private ghost: THREE.Object3D | null = null;
  private readonly ghostMat = new THREE.MeshBasicMaterial({
    color: 0x55ff99,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
  });
  private readonly label: CSS2DObject;
  private readonly labelEl: HTMLElement;
  private readonly costEls = new Map<string, HTMLElement>();
  private readonly game: Game;
  private readonly range: Ring;
  private time = 0;

  constructor(scene: THREE.Scene, game: Game, range: Ring) {
    this.game = game;
    this.range = range;
    this.group.visible = false;
    scene.add(this.group);
    this.tile = new THREE.Mesh(
      new THREE.PlaneGeometry(0.96, 0.96).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x55ff99, transparent: true, opacity: 0.25, depthWrite: false }),
    );
    this.tile.position.y = 0.02;
    this.group.add(this.tile);

    this.labelEl = document.createElement('div');
    this.labelEl.className = 'ghost-cost';
    for (const c of game.buildingDef(TRACTOR_ARRAY).buildCost) {
      const span = document.createElement('span');
      span.className = 'cost-item';
      const img = document.createElement('img');
      img.src = itemIconUrl(c.item);
      img.alt = '';
      const n = document.createElement('b');
      n.textContent = String(c.qty);
      span.append(img, n);
      this.labelEl.append(span);
      this.costEls.set(c.item, span);
    }
    this.label = new CSS2DObject(this.labelEl);
    this.label.position.set(0.7, 1.2, 0);
    this.label.center.set(0, 1);
    this.group.add(this.label);
    void this.loadGhost();
  }

  private async loadGhost(): Promise<void> {
    const src = (await loadModel('kenney/space-kit/models/satelliteDish.glb')) ?? placeholderRoot();
    const g = normalizedClone(src, { size: 0.95 });
    g.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.material = this.ghostMat;
    });
    this.ghost = g;
    this.group.add(g);
  }

  enter(): void {
    this.active = true;
    this.group.visible = true;
    this.labelEl.style.display = '';
  }

  exit(): void {
    this.active = false;
    this.group.visible = false;
    this.labelEl.style.display = 'none';
    this.range.hide();
  }

  /** Update from the ground point under the cursor (null = off the plane). */
  update(ground: THREE.Vector3 | null, dt: number): void {
    if (!this.active) return;
    this.time += dt;
    if (!ground) {
      this.group.visible = false;
      return;
    }
    const st = this.game.station;
    this.tx = st.worldToTileX(ground.x);
    this.ty = st.worldToTileY(ground.z);
    const check = this.game.placementCheck(this.tx, this.ty);
    this.valid = check.valid;
    this.affordable = check.affordable;
    const x = st.tileCenterX(this.tx);
    const z = st.tileCenterZ(this.ty);
    this.group.visible = true;
    this.group.position.set(x, 0, z);
    const ok = check.valid && check.affordable;
    const color = ok ? 0x55ff99 : check.valid ? 0xffc14d : 0xff4d4d;
    this.ghostMat.color.set(color);
    this.ghostMat.opacity = 0.45 + 0.15 * Math.sin(this.time * 6);
    (this.tile.material as THREE.MeshBasicMaterial).color.set(color);
    if (this.ghost) this.ghost.rotation.y = this.time * 0.8;
    this.labelEl.classList.toggle('unaffordable', !check.affordable);
    for (const c of check.cost) {
      const el = this.costEls.get(c.item);
      el?.classList.toggle('short', this.game.itemCount(c.item) < c.qty);
    }
    const range = this.game.sim.modifiers.getStat(TRACTOR_ARRAY, 'beamRange');
    this.range.set(x, z, range, ok ? 0x55ff99 : 0xff6a4d, 0.5, this.time, 0.03);
  }
}
