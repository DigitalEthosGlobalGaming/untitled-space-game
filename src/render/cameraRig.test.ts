import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { CameraRig } from './cameraRig';

/** Leftmost / rightmost world x the screen shows on the ground (its four corners). */
function viewX(rig: CameraRig, w: number, h: number): { min: number; max: number } {
  const p = new THREE.Vector3();
  let min = Infinity;
  let max = -Infinity;
  for (const [x, y] of [
    [0, 0],
    [w, 0],
    [0, h],
    [w, h],
  ] as const) {
    expect(rig.screenToGround(x, y, w, h, p)).toBe(true);
    min = Math.min(min, p.x);
    max = Math.max(max, p.x);
  }
  return { min, max };
}

function settle(rig: CameraRig): void {
  for (let i = 0; i < 400; i++) rig.update(1 / 60);
}

describe('CameraRig keep-out (T89)', () => {
  const W = 1600;
  const H = 900;

  it('never shows left of keepOut.minX, at any zoom and rotation', () => {
    for (const yawSteps of [0, 1, 2, 3, 0.5, 1.5]) {
      for (const zoom of [-20, 0, 20]) {
        const rig = new CameraRig();
        rig.camera.aspect = W / H;
        rig.camera.updateProjectionMatrix();
        rig.bounds = { minX: -40, maxX: 40, minZ: -40, maxZ: 40 };
        rig.keepOut.minX = -38.5;
        rig.rotateBy((yawSteps * Math.PI) / 2);
        rig.zoomBy(zoom);
        rig.panBy(-200, 0);
        settle(rig);
        rig.panBy(-200, 0);
        settle(rig);
        expect(viewX(rig, W, H).min).toBeGreaterThanOrEqual(-38.5 - 0.05);
      }
    }
  });

  it('zooming in near the edge lets the view reach the station edge; zooming out eases it inward', () => {
    const rig = new CameraRig();
    rig.camera.aspect = W / H;
    rig.camera.updateProjectionMatrix();
    rig.keepOut.minX = -38.5;
    rig.zoomBy(-30); // closest
    rig.panBy(-200, 0);
    settle(rig);
    // The station's left edge (x = -24) is on screen.
    expect(viewX(rig, W, H).min).toBeLessThan(-24);
    rig.zoomBy(30); // widest
    settle(rig);
    expect(viewX(rig, W, H).min).toBeGreaterThanOrEqual(-38.5 - 0.05);
  });
});
