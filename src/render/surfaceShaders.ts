/**
 * Material tweaks via onBeforeCompile (keeps three's lighting, shadows and instancing).
 *
 * floorPanels: plating drawn over the whole station floor in world space, so it doesn't repeat per
 * tile: brick-laid plates of 2 x 1 tiles, each a little lighter or darker, a hairline on the tile edges
 * between them (to line buildings up with), bolts in the plates' corners, a grip panel on a few
 * plates, and low-frequency grime. World XZ is used directly (tile edges sit on integer coordinates).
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
          // Lines keep their width up close and fade out (instead of shimmering) from far away.
          float px = max(fwidth(p.x), fwidth(p.y));
          float fade = clamp(0.05 / max(px, 1e-4), 0.0, 1.0);
          float hair = (1.0 - smoothstep(0.006, 0.012 + px, min(e.x, e.y))) * fade;
          // Plate: 2 tiles along x, every other row shifted by one.
          vec2 cell = vec2((p.x + mod(floor(p.y), 2.0)) * 0.5, p.y);
          vec2 id = floor(cell);
          vec2 q = (fract(cell) - 0.5) * vec2(2.0, 1.0);
          vec2 d = vec2(1.0, 0.5) - abs(q);
          float seam = (1.0 - smoothstep(0.012, 0.022 + px, min(d.x, d.y))) * fade;
          float bolt = (1.0 - smoothstep(0.016, 0.022 + px, length(d - 0.09))) * fade;
          float tone = fpHash(id);
          // Grip: short slanted strokes in a rounded field.
          float field = step(0.82, fpHash(id + 17.0)) * step(0.16, d.x) * step(0.14, d.y);
          float grip = field * step(0.72, fract((q.x + q.y) * 7.0)) * clamp(0.03 / max(px, 1e-4), 0.0, 1.0);
          float grime = fpNoise(p * 0.35) * 0.55 + fpNoise(p * 2.3) * 0.3 + fpNoise(p * 9.0) * 0.15;
          diffuseColor.rgb *= (1.0 - 0.5 * seam) * (1.0 - 0.1 * hair) * (1.0 - 0.3 * bolt) * (1.0 - 0.16 * grip) * (0.86 + 0.16 * grime + 0.1 * tone);
        }`,
      );
  };
  mat.customProgramCacheKey = () => 'floorPanels';
  return mat;
}
