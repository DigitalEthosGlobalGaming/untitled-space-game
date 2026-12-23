/**
 * The Core's station-level parts (T125; what they are: ../coreLooks.ts). Lives inside the Core's
 * body group, so it squashes with it.
 *
 * Draw calls: all metalwork is baked into one vertex-coloured mesh and all lamps into one emissive
 * mesh, whatever the level. The halo and its motes (one instanced mesh) add two from HALO_LEVEL.
 * While a new stage grows in, it is a separate pair of meshes; it is merged once it has settled.
 *
 * The level is read each frame: the first level seen (a new game or a load) shows at once; a rise of
 * one grows in.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { bakeParts, loadModel, normalizedClone, placeholderRoot } from '../assets';
import { CORE_STAGES, coreGlow, coreModels, coreMotes, coreStages, HALO_LEVEL, MAX_MOTES, type CorePart } from '../coreLooks';

const GROW_SECONDS = 1.3;
const HALO_RADIUS = 1.28;
/** Height parts grow out from. */
const GROW_PIVOT = 0.6;
const GLOW = 2.4;
const METAL = new THREE.Color(0xb9c2cd);

const easeOutBack = (t: number) => 1 + 2.4 * Math.pow(t - 1, 3) + 1.4 * Math.pow(t - 1, 2);

interface StageGeometry {
  metal: THREE.BufferGeometry | null;
  glow: THREE.BufferGeometry | null;
}

export class CoreGrowth {
  readonly group = new THREE.Group();
  /** The halo turns round the eye; the station view keeps it at the eye's height. */
  readonly halo = new THREE.Group();

  /** Surface as in our models, so the added parts match the pedestal. */
  private readonly metalMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0 });
  private readonly glowMat = new THREE.MeshStandardMaterial({ color: 0x0a0f14, emissive: new THREE.Color(0.3, 0.9, 1), emissiveIntensity: GLOW });
  private readonly metal = new THREE.Mesh(new THREE.BufferGeometry(), this.metalMat);
  private readonly lamps = new THREE.Mesh(new THREE.BufferGeometry(), this.glowMat);
  /** The stage growing in. */
  private readonly fresh = new THREE.Group();
  private readonly freshMetal = new THREE.Mesh(new THREE.BufferGeometry(), this.metalMat);
  private readonly freshLamps = new THREE.Mesh(new THREE.BufferGeometry(), this.glowMat);
  private readonly motes: THREE.InstancedMesh;
  private readonly stages: StageGeometry[] = [];
  private ready = false;
  private level = 0;
  /** 0..1 while the newest level grows in, 1 when settled. */
  private grow = 1;
  private time = 0;
  private readonly m = new THREE.Matrix4();

  constructor() {
    const pivot = new THREE.Group();
    pivot.position.y = GROW_PIVOT;
    for (const mesh of [this.freshMetal, this.freshLamps]) mesh.position.y = -GROW_PIVOT;
    this.fresh.add(this.freshMetal, this.freshLamps);
    pivot.add(this.fresh);
    this.group.add(this.metal, this.lamps, pivot);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(HALO_RADIUS, 0.03, 8, 80), this.glowMat);
    this.motes = new THREE.InstancedMesh(new THREE.OctahedronGeometry(0.075), this.glowMat, MAX_MOTES);
    this.motes.frustumCulled = false;
    this.halo.add(ring, this.motes);
    for (const o of [this.metal, this.lamps, this.fresh, this.halo]) o.visible = false;
  }

  async load(): Promise<void> {
    const paths = coreModels();
    const models = new Map(await Promise.all(paths.map(async (p) => [p, (await loadModel(p)) ?? placeholderRoot()] as const)));
    for (const parts of CORE_STAGES) this.stages.push(bakeStage(parts, models));
    this.ready = true;
  }

  /** `eyeY`: the bobbing eye's height; `dim`: 0..1 light factor (pause). Returns true when a level starts growing in. */
  update(dt: number, level: number, eyeY: number, dim: number): boolean {
    if (!this.ready) return false;
    this.time += dt;
    let started = false;
    if (level !== this.level) {
      started = this.level > 0 && level === this.level + 1;
      this.level = level;
      this.grow = started ? 0 : 1;
      this.show();
    }
    if (this.grow < 1) {
      this.grow = Math.min(1, this.grow + dt / GROW_SECONDS);
      this.fresh.scale.setScalar(Math.max(0.001, easeOutBack(this.grow)));
      if (this.grow >= 1) this.show();
    }
    // New parts light up white-hot and settle.
    this.glowMat.emissiveIntensity = GLOW * coreGlow(level) * (1 + 1.6 * (1 - this.grow)) * dim;
    if (this.halo.visible) {
      this.halo.position.y = eyeY;
      this.halo.rotation.set(Math.sin(this.time * 0.31) * 0.22, this.time * 0.25, Math.cos(this.time * 0.27) * 0.18);
      this.halo.scale.setScalar(level === HALO_LEVEL && this.grow < 1 ? Math.max(0.001, easeOutBack(this.grow)) : 1);
    }
    return started;
  }

  /** Put the right geometry in the meshes for the level (settled stages merged; a growing one apart). */
  private show(): void {
    const n = coreStages(this.level);
    // Past the last stage a level adds no parts: nothing grows, the lights just flare.
    const growing = this.grow < 1 && n === this.level - 1 ? n - 1 : -1;
    const settled = this.stages.slice(0, growing >= 0 ? growing : n);
    setMerged(this.metal, settled.map((s) => s.metal));
    setMerged(this.lamps, settled.map((s) => s.glow));
    const f = growing >= 0 ? this.stages[growing]! : null;
    this.fresh.visible = f !== null;
    setMerged(this.freshMetal, [f?.metal ?? null]);
    setMerged(this.freshLamps, [f?.glow ?? null]);

    const motes = coreMotes(this.level);
    this.halo.visible = motes > 0;
    this.motes.count = motes;
    for (let i = 0; i < motes; i++) {
      const a = (i / motes) * Math.PI * 2;
      this.motes.setMatrixAt(i, this.m.makeTranslation(Math.cos(a) * HALO_RADIUS, 0, Math.sin(a) * HALO_RADIUS));
    }
    this.motes.instanceMatrix.needsUpdate = true;
  }
}

/** Swap in a merged copy of the geometries (hidden when there are none). */
function setMerged(mesh: THREE.Mesh, list: readonly (THREE.BufferGeometry | null)[]): void {
  const parts = list.filter((g) => g !== null);
  mesh.visible = parts.length > 0;
  mesh.geometry.dispose();
  mesh.geometry = (parts.length > 0 ? mergeGeometries(parts) : null) ?? new THREE.BufferGeometry();
}

/** Bake a stage: metalwork with its colours in the vertices, lamps and strips apart. */
export function bakeStage(parts: readonly CorePart[], models: ReadonlyMap<string, THREE.Object3D>): StageGeometry {
  const metal: THREE.BufferGeometry[] = [];
  const glow: THREE.BufferGeometry[] = [];
  for (const p of parts) {
    const [x, y, z] = p.at;
    switch (p.kind) {
      case 'model': {
        const root = new THREE.Group();
        const clone = normalizedClone(models.get(p.model) ?? placeholderRoot(), { size: p.size, yaw: p.yaw });
        clone.position.set(x, y, z);
        root.add(clone);
        for (const part of bakeParts(root)) {
          const mat = Array.isArray(part.material) ? part.material[0] : part.material;
          metal.push(plain(part.geometry, (mat as THREE.MeshStandardMaterial | undefined)?.color ?? METAL));
        }
        break;
      }
      case 'box':
        (p.glow ? glow : metal).push(plain(new THREE.BoxGeometry(...p.size).rotateY(p.yaw ?? 0).translate(x, y, z), METAL));
        break;
      case 'rod':
        metal.push(plain(new THREE.CylinderGeometry(p.radius * 0.6, p.radius, p.height, 8).translate(x, y + p.height / 2, z), METAL));
        break;
      case 'lamp':
        glow.push(plain(new THREE.SphereGeometry(p.radius, 10, 8).translate(x, y, z), METAL));
        break;
    }
  }
  return { metal: metal.length ? mergeGeometries(metal) : null, glow: glow.length ? mergeGeometries(glow) : null };
}

/** Un-indexed position + normal + colour (the source's vertex colours, if any, times `color`), so any two merge. */
function plain(src: THREE.BufferGeometry, color: THREE.Color): THREE.BufferGeometry {
  const flat = src.index ? src.toNonIndexed() : src;
  if (!flat.getAttribute('normal')) flat.computeVertexNormals();
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', flat.getAttribute('position'));
  g.setAttribute('normal', flat.getAttribute('normal'));
  const n = flat.getAttribute('position').count;
  const c = new Float32Array(n * 3);
  const own = flat.getAttribute('color');
  for (let i = 0; i < n; i++) {
    c[i * 3] = color.r * (own?.getX(i) ?? 1);
    c[i * 3 + 1] = color.g * (own?.getY(i) ?? 1);
    c[i * 3 + 2] = color.b * (own?.getZ(i) ?? 1);
  }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return g;
}
