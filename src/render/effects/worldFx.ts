/** The shaped effects shared by the views (fire, machines, surges, catches), owned and drawn by the renderer. */
import type * as THREE from 'three';
import { Arcs } from './arcs';
import { Flames } from './flames';
import { FloorLight } from './floorLight';
import { Scraps } from './scraps';
import { Smoke } from './smoke';
import { Sparks } from './sparks';

export class WorldFx {
  readonly sparks: Sparks;
  readonly arcs: Arcs;
  readonly flames: Flames;
  readonly smoke: Smoke;
  readonly scraps: Scraps;
  readonly light: FloorLight;

  constructor(scene: THREE.Scene) {
    this.sparks = new Sparks(scene);
    this.arcs = new Arcs(scene);
    this.flames = new Flames(scene);
    this.smoke = new Smoke(scene);
    this.scraps = new Scraps(scene);
    this.light = new FloorLight(scene);
  }

  /** Before the views add this frame's flames and floor light. */
  begin(): void {
    this.flames.begin();
    this.light.begin();
  }

  /** After them. `dt` is 0 while paused: everything holds still. */
  end(dt: number, reduceFlash: boolean): void {
    this.arcs.calm = reduceFlash;
    this.flames.end(dt);
    this.light.end();
    this.sparks.update(dt);
    this.arcs.update(dt);
    this.smoke.update(dt);
    this.scraps.update(dt);
  }

  dispose(): void {
    for (const e of [this.sparks, this.arcs, this.flames, this.smoke, this.scraps, this.light]) e.dispose();
  }
}
