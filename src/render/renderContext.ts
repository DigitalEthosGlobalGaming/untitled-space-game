/**
 * WebGL renderer + postprocessing chain + CSS2D overlay for diegetic labels.
 * Linear HDR scene -> bloom (only emissive values above ~1 glow) -> ACES tone mapping ->
 * light grade (saturation; the pause desaturate rides on the same effect) -> vignette
 * -> SMAA. Output is sRGB.
 *
 * Perf: the pixel ratio is capped (`pixelRatioCap`, default 1.5; perf HUD), renderer.info is
 * accumulated over all passes of a frame (`frameInfo`), and PCF soft shadows come from the sun
 * (fitted to the view by the renderer).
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
  private ratioCap = Number(localStorage.getItem('jev.pixelRatioCap') ?? 1.5) || 1.5;
  /** Draw calls / triangles of the last frame, summed over every pass. */
  readonly frameInfo = { calls: 0, triangles: 0 };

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
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping; // done by ToneMappingEffect
    container.appendChild(this.renderer.domElement);
    this.renderer.domElement.classList.add('game-canvas');

    this.scene.background = new THREE.Color(0x010207);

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
    this.saturation = new HueSaturationEffect({ saturation: this.gradeSaturation });
    const tone = new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC });
    const vignette = new VignetteEffect({ offset: 0.32, darkness: 0.55 });
    this.composer.addPass(new EffectPass(camera, this.bloom, tone, this.saturation, vignette));
    this.composer.addPass(new EffectPass(camera, new SMAAEffect()));

    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  get pixelRatioCap(): number {
    return this.ratioCap;
  }

  set pixelRatioCap(cap: number) {
    this.ratioCap = Math.max(0.5, Math.min(3, cap));
    localStorage.setItem('jev.pixelRatioCap', String(this.ratioCap));
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.ratioCap));
    this.resize();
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

  render(dt: number): void {
    const info = this.renderer.info;
    info.reset();
    this.composer.render(dt);
    this.frameInfo.calls = info.render.calls;
    this.frameInfo.triangles = info.render.triangles;
    this.labels.render(this.scene, this.camera);
  }
}
