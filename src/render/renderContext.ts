/**
 * WebGL renderer + postprocessing chain + CSS2D overlay for diegetic labels.
 * Linear HDR scene -> bloom (only emissive values above ~1 glow) -> ACES tone mapping ->
 * light grade (saturation; the pause desaturate rides on the same effect) -> vignette
 * -> SMAA. Output is sRGB.
 *
 * Perf: the pixel ratio is capped (`pixelRatioCap`, set from the player's settings), renderer.info is
 * accumulated over all passes of a frame (`frameInfo`), and PCF shadows come from the sun
 * (fitted to the view by the renderer). The shadow map is not redrawn every frame: the game
 * renderer sets `renderer.shadowMap.needsUpdate` when it should be (T63).
 *
 * CSS2D labels live in their own `labelScene` (T61), so the label renderer walks a handful of
 * objects instead of the whole 3D scene. A label that should follow a 3D object goes under
 * `labelAnchor(obj)`, which copies the object's world matrix and visibility each frame.
 * The 3D scene root doesn't move, so its own matrix isn't recomputed per frame.
 */
import * as THREE from 'three';
// No BrightnessContrastEffect: its (c - 0.5) / (1 - k) + 0.5 pushes near-black space below zero,
// and the sRGB output turns those negatives into NaN, which showed as a white background (B1).
import { CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';
import {
  BloomEffect,
  EffectComposer,
  EffectPass,
  HueSaturationEffect,
  RenderPass,
  SMAAEffect,
  ToneMappingEffect,
  ToneMappingMode,
  VignetteEffect,
} from 'postprocessing';

export class RenderContext {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly composer: EffectComposer;
  readonly labels: CSS2DRenderer;
  readonly bloom: BloomEffect;
  readonly saturation: HueSaturationEffect;
  /** Base saturation of the grade (the pause desaturate is added on top). */
  readonly gradeSaturation = 0.08;
  /** Max device pixel ratio rendered (lower = faster on high-DPI screens). */
  private ratioCap = 1.5;
  /** Bloom on/off (settings). Off skips its blur passes. */
  bloomOn = true;
  private readonly listeners = new AbortController();
  /** Draw calls / triangles of the last frame, summed over every pass. */
  readonly frameInfo = { calls: 0, triangles: 0 };
  /** CSS2D labels only (rendered by `labels`). */
  readonly labelScene = new THREE.Scene();
  private readonly anchors: { root: THREE.Object3D; follow: THREE.Object3D }[] = [];

  constructor(container: HTMLElement, camera: THREE.PerspectiveCamera) {
    this.camera = camera;
    this.renderer = new THREE.WebGLRenderer({
      powerPreference: 'high-performance',
      antialias: false,
      stencil: false,
      depth: false,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.ratioCap));
    this.renderer.info.autoReset = false;
    this.renderer.shadowMap.enabled = true;
    // three r18x dropped PCFSoftShadowMap (it warns and falls back to PCF); soft edges come from
    // the sun's shadow.radius.
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping; // done by ToneMappingEffect
    container.appendChild(this.renderer.domElement);
    this.renderer.domElement.classList.add('game-canvas');

    this.scene.background = new THREE.Color(0x010207);
    // The root never moves: without this its per-frame updateMatrix forces every object's
    // world matrix to be recomputed, moved or not.
    this.scene.matrixAutoUpdate = false;
    this.labelScene.matrixAutoUpdate = false;

    this.labels = new CSS2DRenderer();
    this.labels.domElement.classList.add('label-layer');
    container.appendChild(this.labels.domElement);

    this.composer = new EffectComposer(this.renderer, { frameBufferType: THREE.HalfFloatType });
    this.composer.addPass(new RenderPass(this.scene, camera));
    this.bloom = new BloomEffect({
      intensity: 1.35,
      luminanceThreshold: 1.0,
      luminanceSmoothing: 0.15,
      mipmapBlur: true,
      radius: 0.72,
    });
    const blur = this.bloom.update.bind(this.bloom);
    this.bloom.update = (...args) => {
      if (this.bloomOn) blur(...args);
    };
    this.saturation = new HueSaturationEffect({ saturation: this.gradeSaturation });
    const tone = new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC });
    const vignette = new VignetteEffect({ offset: 0.32, darkness: 0.55 });
    this.composer.addPass(new EffectPass(camera, this.bloom, tone, this.saturation, vignette));
    this.composer.addPass(new EffectPass(camera, new SMAAEffect()));

    this.resize();
    window.addEventListener('resize', () => this.resize(), { signal: this.listeners.signal });
  }

  get pixelRatioCap(): number {
    return this.ratioCap;
  }

  set pixelRatioCap(cap: number) {
    cap = Math.max(0.5, Math.min(3, cap));
    if (cap === this.ratioCap) return;
    this.ratioCap = cap;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.ratioCap));
    this.resize();
  }

  /**
   * A label root that follows `follow` (its world matrix and effective visibility, copied each
   * frame before the labels render). Add CSS2DObjects to it in `follow`'s local space.
   */
  labelAnchor(follow: THREE.Object3D): THREE.Group {
    const root = new THREE.Group();
    root.matrixAutoUpdate = false;
    this.labelScene.add(root);
    this.anchors.push({ root, follow });
    return root;
  }

  /**
   * Pre-compile every material in the scene (async where the driver supports parallel compile),
   * then draw one full frame (shadow map + post-processing passes) so their programs exist before
   * the first real frame. Call after the scene and models are loaded.
   */
  async warmUp(): Promise<void> {
    try {
      await this.renderer.compileAsync(this.scene, this.camera);
    } catch (e) {
      console.warn('shader pre-compile failed', e);
    }
    this.renderer.shadowMap.needsUpdate = true;
    this.render(0);
  }

  get canvas(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  resize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    this.labels.setSize(w, h);
  }

  /** Free the GL context and take the canvas and labels off the page. */
  dispose(): void {
    this.listeners.abort();
    this.composer.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
    this.labels.domElement.remove();
  }

  render(dt: number): void {
    const info = this.renderer.info;
    info.reset();
    if (!this.bloomOn) this.bloom.intensity = 0;
    this.composer.render(dt);
    this.frameInfo.calls = info.render.calls;
    this.frameInfo.triangles = info.render.triangles;
    for (const a of this.anchors) {
      let vis = true;
      for (let o: THREE.Object3D | null = a.follow; o && vis; o = o.parent) vis = o.visible;
      a.root.visible = vis;
      if (!vis) continue;
      a.root.matrix.copy(a.follow.matrixWorld);
      a.root.matrixWorldNeedsUpdate = true;
    }
    this.labels.render(this.labelScene, this.camera);
  }
}
