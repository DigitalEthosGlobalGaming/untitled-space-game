/**
 * WebGL renderer + postprocessing chain + CSS2D overlay for diegetic labels.
 * Linear HDR scene -> bloom (only emissive values above ~1 glow) -> ACES tone mapping ->
 * saturation (pause desaturate) -> vignette -> SMAA. Output is sRGB.
 */
import * as THREE from 'three';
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

  constructor(container: HTMLElement, camera: THREE.PerspectiveCamera) {
    this.camera = camera;
    this.renderer = new THREE.WebGLRenderer({
      powerPreference: 'high-performance',
      antialias: false,
      stencil: false,
      depth: false,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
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
    this.saturation = new HueSaturationEffect({ saturation: 0 });
    const tone = new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC });
    const vignette = new VignetteEffect({ offset: 0.32, darkness: 0.55 });
    this.composer.addPass(new EffectPass(camera, this.bloom, tone, this.saturation, vignette));
    this.composer.addPass(new EffectPass(camera, new SMAAEffect()));

    this.resize();
    window.addEventListener('resize', () => this.resize());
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
    this.composer.render(dt);
    this.labels.render(this.scene, this.camera);
  }
}
