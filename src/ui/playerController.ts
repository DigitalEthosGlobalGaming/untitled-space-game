/**
 * Turns input actions into commands (the only way player intent reaches the sim) and
 * drives local-only UI state (hover, placement mode, camera).
 */
import * as THREE from 'three';
import type { Game } from '../game/game';
import { makeCommand, type Command, type CommandPayloads, type CommandType } from '../net/commands';
import type { GameRenderer } from '../render/gameRenderer';
import type { ActionState } from './input/actions';
import type { PlacementMode } from './placementMode';

/** Extra pick radius around debris (tiles): generous so grabbing feels easy. */
const PICK_SLOP = 0.9;
const PAN_SPEED = 0.9; // fraction of zoom distance per second

export class PlayerController {
  readonly playerId: string;
  private readonly game: Game;
  private readonly view: GameRenderer;
  private readonly placement: PlacementMode;
  private readonly ground = new THREE.Vector3();
  private gentleSent = false;
  private grabbedOnce = false;
  onToggleDebug: (() => void) | null = null;
  onWipeSave: (() => void) | null = null;

  constructor(game: Game, view: GameRenderer, placement: PlacementMode, playerId = 'local') {
    this.game = game;
    this.view = view;
    this.placement = placement;
    this.playerId = playerId;
    // Players who already caught something (e.g. a loaded save) don't need the hint.
    this.grabbedOnce = game.sim.research.discoveredItems.size > 0;
  }

  private send<K extends CommandType>(type: K, data: CommandPayloads[K]): void {
    this.game.sim.enqueue(makeCommand(type, data, this.playerId, this.game.sim.tick) as Command);
  }

  update(input: ActionState, dt: number): void {
    const g = this.game;
    const rig = this.view.rig;
    const w = window.innerWidth;
    const h = window.innerHeight;

    if (input.pressed('debug')) this.onToggleDebug?.();
    if (input.pressed('wipeSave')) this.onWipeSave?.();
    if (input.pressed('pause')) this.send(g.sim.paused ? 'game.resume' : 'game.pause', {});

    // Camera.
    const pan = PAN_SPEED * rig.zoomDistance * dt;
    const px = THREE.MathUtils.clamp(input.axis('panX'), -1, 1);
    const py = THREE.MathUtils.clamp(input.axis('panY'), -1, 1);
    if (px || py) rig.panBy(px * pan, py * pan);
    if (input.dragPx.x || input.dragPx.y) {
      const k = rig.worldPerPixel(h);
      rig.panBy(-input.dragPx.x * k, -input.dragPx.y * k / Math.sin(rig.pitch));
    }
    const zoom = input.axis('zoom');
    if (zoom) rig.zoomBy(zoom);

    const hasGround = input.cursor.active && rig.screenToGround(input.cursor.x, input.cursor.y, w, h, this.ground);

    // Placement mode.
    if (input.pressed('buildArray')) {
      if (this.placement.active) this.placement.exit();
      else this.placement.enter();
    }
    if (this.placement.active) {
      this.view.hoverId = null;
      this.placement.update(hasGround ? this.ground : null, dt);
      if (input.pressed('cancel')) this.placement.exit();
      else if (input.pressed('place') && hasGround) {
        if (this.placement.valid && this.placement.affordable) {
          this.send('build.placeTractorArray', { x: this.placement.tx, y: this.placement.ty });
          if (!input.isDown('pullGentle')) this.placement.exit(); // Shift-click keeps placing
        }
      }
      this.updateHint();
      return;
    }

    // Beam.
    const hover = hasGround ? this.pick(this.ground.x, this.ground.z) : null;
    this.view.hoverId = hover;
    const gentle = input.isDown('pullGentle');
    if (input.pressed('beamGrab') && hover !== null) {
      this.send('beam.aim', { target: { x: this.ground.x, y: this.ground.z }, entity: hover, gentle });
      this.gentleSent = gentle;
      this.grabbedOnce = true;
    } else if (gentle !== this.gentleSent) {
      this.send('beam.pull', { gentle });
      this.gentleSent = gentle;
    }
    // Hold to pull: letting go of grab (or pressing release) drops the target, which keeps
    // whatever velocity the beam gave it.
    if (input.pressed('beamRelease') || input.released('beamGrab')) this.send('beam.release', {});
    this.updateHint();
  }

  /** Nearest debris to a world point within its radius + slop, in beam range. */
  private pick(x: number, z: number): number | null {
    let best: number | null = null;
    let bestD = Infinity;
    const em = this.game.coreEmitter();
    for (const d of this.game.salvage.field.list) {
      const p = this.view.debris.poses.get(d.id);
      if (!p) continue;
      const s = d.def.shape;
      const r = (s.kind === 'ball' ? s.radius : Math.hypot(s.halfX, s.halfZ)) + PICK_SLOP;
      const dist = Math.hypot(p.x - x, p.z - z);
      if (dist > r || dist - r >= bestD) continue;
      if (em && Math.hypot(p.x - em.x, p.z - em.z) > em.range) continue;
      bestD = dist - r;
      best = d.id;
    }
    return best;
  }

  /** Until the first grab, gently pulse the in-range debris nearest the Core. */
  private updateHint(): void {
    if (this.grabbedOnce) {
      this.view.hintId = null;
      return;
    }
    const em = this.game.coreEmitter();
    if (!em) return;
    let best: number | null = null;
    let bestD = em.range * 0.85;
    for (const d of this.game.salvage.field.list) {
      if (d.def.volatile || d.def.wreck) continue;
      const p = this.view.debris.poses.get(d.id);
      if (!p) continue;
      const dist = Math.hypot(p.x - em.x, p.z - em.z);
      if (dist < bestD) {
        bestD = dist;
        best = d.id;
      }
    }
    this.view.hintId = best;
  }
}
