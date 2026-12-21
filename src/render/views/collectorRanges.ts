/**
 * Collector reach, drawn on the play plane: a dashed ring at each collector's beam range (faint
 * fill inside) and a solid ring + fill for its catch zone. Used by the Collectors overlay (all
 * collectors) and by the renderer for the hovered / selected collector. Rings are pooled.
 *
 * Zones come from `Game.collectorZones()` (read-only).
 */
import * as THREE from 'three';
import type { CollectorZone, Game } from '../../game/game';
import { RingPool } from '../effects/rings';

export type { CollectorZone };

/** Every collector's zones (the Core's own beam excluded: it has its catch halo). */
export function collectorZones(game: Game): readonly CollectorZone[] {
  return game.collectorZones();
}

const RANGE_ON = new THREE.Color(0x5fe3ff);
const RANGE_OFF = new THREE.Color(0xff6a4a);
const CATCH = new THREE.Color(0xffd66b);

export class CollectorRanges {
  private readonly range: RingPool;
  private readonly catchZone: RingPool;

  constructor(parent: THREE.Object3D, renderOrder = 2) {
    this.range = new RingPool(parent, 64, 0.012, { fill: 0.035, renderOrder });
    this.catchZone = new RingPool(parent, 0, 0.05, { fill: 0.1, renderOrder: renderOrder + 1 });
  }

  /** Draw `zones` this frame (hides any pooled ring left over). */
  draw(zones: readonly CollectorZone[], time: number, intensity = 1): void {
    this.range.begin();
    this.catchZone.begin();
    for (const z of zones) {
      if (z.range > 0) this.range.draw(z.x, z.z, z.range, z.powered ? RANGE_ON : RANGE_OFF, (z.powered ? 1.3 : 0.9) * intensity, time, 0.045);
      if (z.catchRadius > 0) this.catchZone.draw(z.x, z.z, z.catchRadius, CATCH, 1.5 * intensity, 0, 0.05);
    }
    this.range.end();
    this.catchZone.end();
  }

  clear(): void {
    this.draw([], 0);
  }
}
