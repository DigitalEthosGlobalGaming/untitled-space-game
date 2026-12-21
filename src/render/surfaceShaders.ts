/**
 * Material tweaks via onBeforeCompile (keeps three's lighting, shadows and instancing).
 *
 * floorPanels: world-space plating detail on station floors: dark seams on tile edges, faint
 * half-tile sub-panel lines and low-frequency grime, so large floors don't read as one flat
 * colour. World XZ is used directly (tile edges sit on integer coordinates).
 */
import * as THREE from 'three';

const NOISE = /* glsl */ `
float fpHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float fpNoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(fpHash(i), fpHash(i + vec2(1.0, 0.0)), u.x), mix(fpHash(i + vec2(0.0, 1.0)), fpHash(i + vec2(1.0, 1.0)), u.x), u.y);
}`;

export function floorPanelMaterial(src: THREE.Material): THREE.Material {
  const mat = src.clone();
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vPanelXZ;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          vec4 pw = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            pw = instanceMatrix * pw;
          #endif
          vPanelXZ = (modelMatrix * pw).xz;
        }`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec2 vPanelXZ;\n${NOISE}`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          vec2 p = vPanelXZ;
          vec2 f = fract(p); vec2 e = min(f, 1.0 - f);
          float aa = fwidth(p.x) * 1.5;
          float seam = 1.0 - smoothstep(0.02, 0.05 + aa, min(e.x, e.y));
          vec2 h = fract(p * 2.0); vec2 eh = min(h, 1.0 - h);
          float sub = 1.0 - smoothstep(0.0, 0.025 + aa, min(eh.x, eh.y));
          float grime = fpNoise(p * 0.35) * 0.55 + fpNoise(p * 2.3) * 0.3 + fpNoise(p * 9.0) * 0.15;
          float tileVar = fpHash(floor(p)) * 0.12;
          diffuseColor.rgb *= (1.0 - 0.55 * seam) * (1.0 - 0.14 * sub) * (0.82 + 0.3 * grime + tileVar);
        }`,
      );
  };
  mat.customProgramCacheKey = () => 'floorPanels';
  return mat;
}
