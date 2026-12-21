/**
 * Turns input actions into commands (the only way player intent reaches the sim) and
 * drives local-only UI state (hover, build tools, menus, camera).
 *
 * Left click: hold to pull the debris under the cursor, tap to yank it once toward the Core; otherwise select the building / blueprint / pile /
 * drone there (opens its menu). Hovering one (no tool active) outlines it in the world and shows
 * a tiny name + status tag. C opens the build palette (1-9 pick), X the deconstruct tool, Delete
 * destroys the selected drone (press twice),
 * V / O toggle the power / atmosphere overlay (placing a power building shows the power overlay
 * until placement ends). The toolbars tap the same actions.
 * G / L toggle the production and station log panels.
 * Right-click / Esc: cancel the drag, then the tool, then the menu, then the palette, then the
 * statistics panel, then the overlay. Ctrl+Z (no button) undoes the last deconstruct-mark / blueprint-placing action (local stack; the
 * undo itself is a 'build.undo' command naming exactly what that action added).
 *
 * Hover, click and the deconstruct hover pick with a camera ray against per-object pick boxes
 * (`picking.ts`), so the visible top of a tall building picks it; placement uses the ground tile.
 * Camera: Q / E rotate 90°, Shift + middle-drag rotates freely (snaps to 45° on release), F / Home
 * resets; middle-drag, WASD and edge scroll pan relative to the view direction.
 */
import * as THREE from 'three';
import type { Game } from '../game/game';
import { makeCommand, type Command, type CommandPayloads, type CommandType } from '../net/commands';
import type { BoxSpec } from '../render/effects/highlightBoxes';
import { footprintBox } from '../render/footprints';
import type { GameRenderer } from '../render/gameRenderer';
import type { OverlayKind } from '../render/views/overlayView';
import { isPowerBuilding, type BuildEntry } from './build/catalog';
import type { PlacementMode } from './build/placementMode';
import { SLOT_ACTIONS, type ActionState } from './input/actions';
import type { BuildPalette } from './menus/buildPalette';
import { pickFootprint, pickValid, type Pick } from './menus/inspect';
import { pickRay, rayHit } from './picking';
import type { HoverPanel, SelectionMenu } from './menus/menus';
import type { Toolbar } from './menus/toolbar';
import type { ResourceBar } from './menus/resourceBar';
import type { StatsUi } from './stats/statsUi';
import { TapTug } from './tapTug';
import type { ResearchScreen } from './research/researchScreen';

/** Extra pick radius around debris (tiles): generous so grabbing feels easy. */
const PICK_SLOP = 0.9;
const PAN_SPEED = 0.9; // fraction of zoom distance per second
const HOVER_COLOR = new THREE.Color(0.45, 1.1, 1.4);
const SELECT_COLOR = new THREE.Color(0.7, 1.5, 1.8);
/** Undo levels kept (oldest dropped). */
const UNDO_LIMIT = 20;
/** Free camera rotation per pixel of Shift + middle-drag (radians). */
const ROTATE_PER_PX = 0.006;

/** A tap during the tug cooldown still counts if the beam is ready again within this long (s). */
const TUG_BUFFER = 0.35;

/** One undoable action: what it newly marked / placed (payload of 'build.undo'). */
type UndoEntry = CommandPayloads['build.undo'];

export interface PlayerUi {
  placement: PlacementMode;
  palette: BuildPalette;
  hover: HoverPanel;
  menu: SelectionMenu;
  toolbar: Toolbar;
  research: ResearchScreen;
  resources: ResourceBar;
  /** Production and log panels, and the log feed. */
  stats: StatsUi;
}

export class PlayerController {
  readonly playerId: string;
  private readonly game: Game;
  private readonly view: GameRenderer;
  private readonly ui: PlayerUi;
  private readonly ground = new THREE.Vector3();
  /** Where this player points in the world, or null (shown to the others in co-op). */
  cursor: { x: number; z: number } | null = null;
  private readonly offCaught: () => void;
  private gentleSent = false;
  private readonly tap = new TapTug();
  /** A tug waiting for the cooldown. */
  private tugNext: { id: number; left: number } | null = null;
  /** Tick the last tug was sent on: the cooldown counts from here, however late the sim applies it. */
  private tugSentTick = -Infinity;
  /** The first-catch hint (T100) is done: the Core beam has caught something. */
  private caughtOnce = false;
  /** Active data overlay (local view state). */
  overlay: OverlayKind = 'none';
  /**
   * While a power building is being placed the power overlay shows automatically; this is the
   * overlay to restore when that placement ends (null = not auto-showing).
   */
  private overlayBeforePlacement: OverlayKind | null = null;
  private focusKey = '';
  private readonly undoStack: UndoEntry[] = [];
  onToggleDebug: (() => void) | null = null;
  onWipeSave: (() => void) | null = null;
  /** Esc with nothing left to cancel, or gamepad Start: open the pause menu. */
  onMenu: (() => void) | null = null;
  /** Camera pan speed multiplier (settings). */
  panScale = 1;
  /** Where this player's commands go (default: straight into the sim; co-op replaces it). */
  dispatch: (cmd: Command) => void;

  constructor(game: Game, view: GameRenderer, ui: PlayerUi, playerId = 'local') {
    this.game = game;
    this.view = view;
    this.ui = ui;
    this.playerId = playerId;
    this.dispatch = (cmd) => game.sim.enqueue(cmd);
    // Players who already caught something (e.g. a loaded save) don't need the hint.
    this.caughtOnce = game.sim.research.discoveredItems.size > 0;
    this.offCaught = game.sim.events.on('salvage.captured', (e) => {
      if (!e.byCollector) this.caughtOnce = true;
    });
    ui.palette.onPick = (e) => this.selectEntry(e);
    ui.stats.onGoTo = (x, z) => view.rig.moveTo(x, z);
  }

  dispose(): void {
    this.offCaught();
  }

  /** Bound send, for menus. Deconstruct marks and blueprint placement are recorded for undo. */
  readonly send = <K extends CommandType>(type: K, data: CommandPayloads[K]): void => {
    this.recordUndo(type, data);
    this.dispatch(makeCommand(type, data, this.playerId, this.game.sim.tick) as Command);
  };

  /** Undo steps available. */
  get undoDepth(): number {
    return this.undoStack.length;
  }

  /**
   * Remember what an action will newly add, predicted from current state just before it is sent
   * (it applies at the start of the next tick): marks from the same read-only preview the
   * deconstruct tool draws; blueprints from the placement tiles.
   */
  private recordUndo<K extends CommandType>(type: K, data: CommandPayloads[K]): void {
    const g = this.game;
    let entry: UndoEntry | null = null;
    if (type === 'build.deconstruct') {
      const r = data as CommandPayloads['build.deconstruct'];
      const hits = g.construction.previewArea(r.x0, r.y0, r.x1, r.y1, false);
      entry = {
        buildings: hits.filter((t) => t.kind === 'building').map((t) => ({ eid: t.eid, x: t.x, y: t.y })),
        tiles: hits.filter((t) => t.kind === 'tile').map((t) => [t.x, t.y] as [number, number]),
        sites: [],
      };
    } else if (type === 'build.placeMany') {
      const d = data as CommandPayloads['build.placeMany'];
      entry = { buildings: [], tiles: [], sites: d.tiles.map(([x, y]) => ({ x, y, building: d.building })) };
    } else if (type === 'build.place') {
      const d = data as CommandPayloads['build.place'];
      entry = { buildings: [], tiles: [], sites: [{ x: d.x, y: d.y, building: d.building }] };
    }
    if (!entry || entry.buildings.length + entry.tiles.length + entry.sites.length === 0) return;
    this.undoStack.push(entry);
    if (this.undoStack.length > UNDO_LIMIT) this.undoStack.shift();
  }

  private undo(): void {
    const e = this.undoStack.pop();
    if (e) this.dispatch(makeCommand('build.undo', e, this.playerId, this.game.sim.tick) as Command);
  }

  private selectEntry(entry: BuildEntry): void {
    const { placement, palette } = this.ui;
    const t = placement.tool;
    if (t?.kind === 'place' && t.entry.key === entry.key) {
      placement.setTool(null);
      palette.setSelected('');
      return;
    }
    placement.setTool({ kind: 'place', entry });
    palette.setSelected(entry.key);
    this.ui.menu.close();
  }

  private toggleDeconstruct(): void {
    const { placement, palette } = this.ui;
    if (placement.tool?.kind === 'deconstruct') {
      placement.setTool(null);
      palette.setSelected('');
    } else {
      placement.setTool({ kind: 'deconstruct' });
      palette.setSelected('');
      this.ui.menu.close();
    }
  }

  update(input: ActionState, dt: number): void {
    const g = this.game;
    const rig = this.view.rig;
    const w = window.innerWidth;
    const h = window.innerHeight;
    const { placement, palette, hover, menu } = this.ui;

    if (input.pressed('debug')) this.onToggleDebug?.();
    if (input.pressed('wipeSave')) this.onWipeSave?.();
    if (input.pressed('pause')) this.send(g.sim.paused ? 'game.resume' : 'game.pause', {});
    this.ui.resources.update(dt);
    this.ui.stats.update(dt);

    this.cursor = null;
    // Research screen (full-screen; the world keeps running underneath but takes no input).
    const research = this.ui.research;
    if (input.pressed('research')) {
      research.toggle();
      if (research.isOpen) {
        this.ui.toolbar.closeOverlayMenu();
        palette.setOpen(false);
        if (placement.tool) placement.setTool(null);
        palette.setSelected('');
        menu.close();
        this.ui.stats.close();
      }
    }
    if (research.isOpen) {
      this.tap.cancel();
      // A beam held from before still lets go.
      if (input.released('beamGrab')) this.send('beam.release', {});
      if (input.pressed('buildMenu')) research.toggleCodex();
      if (input.pressed('cancel')) {
        if (!research.back()) research.setOpen(false);
      } else if (input.pressed('menu')) this.onMenu?.();
      research.update(dt);
      this.view.hoverId = null;
      hover.update(null, 0, 0, dt);
      this.updateFocus(null);
      this.syncPlacementOverlay();
      this.ui.toolbar.update({ paletteOpen: false, deconstruct: false, overlay: this.overlay, researchOpen: research.isOpen });
      this.updateDroneHighlight();
      return;
    }

    // Camera.
    const pan = PAN_SPEED * this.panScale * rig.zoomDistance * dt;
    const px = THREE.MathUtils.clamp(input.axis('panX'), -1, 1);
    const py = THREE.MathUtils.clamp(input.axis('panY'), -1, 1);
    if (px || py) rig.panView(px * pan, py * pan);
    if (input.dragPx.x || input.dragPx.y) {
      const k = rig.worldPerPixel(h);
      rig.panView(-input.dragPx.x * k, -input.dragPx.y * k / Math.sin(rig.pitch));
    }
    const zoom = input.axis('zoom');
    if (zoom) rig.zoomBy(zoom);
    const rot = input.axis('rotate');
    if (rot) rig.rotateBy(-rot * ROTATE_PER_PX);
    if (input.pressed('rotateSnap')) rig.snapRotation(Math.PI / 4);
    if (input.pressed('rotateLeft')) rig.rotateStep(1);
    if (input.pressed('rotateRight')) rig.rotateStep(-1);
    if (input.pressed('rotateReset')) rig.resetRotation();

    const hasGround = input.cursor.active && rig.screenToGround(input.cursor.x, input.cursor.y, w, h, this.ground);
    if (hasGround) this.cursor = { x: this.ground.x, z: this.ground.z };
    const ray = hasGround ? rig.screenRay(input.cursor.x, input.cursor.y, w, h) : null;
    if (input.pressed('undo')) this.undo();
    this.updateDroneHighlight();

    // Tools and menus. Popups opened from a keyboard-focused toolbar button take focus.
    const toolbarFocused = this.ui.toolbar.contains(document.activeElement);
    if (input.pressed('overlayMenu')) {
      palette.setOpen(false);
      this.ui.toolbar.toggleOverlayMenu(toolbarFocused);
    }
    if (input.pressed('buildMenu')) {
      this.ui.toolbar.closeOverlayMenu();
      palette.setOpen(!palette.open, toolbarFocused);
      if (!palette.open && placement.tool?.kind === 'place') {
        placement.setTool(null);
        palette.setSelected('');
      }
    }
    if (input.pressed('production')) this.ui.stats.toggle('production');
    if (input.pressed('log')) this.ui.stats.toggle('log');
    if (input.pressed('deconstruct')) this.toggleDeconstruct();
    // Delete: destroy the selected drone (first press arms, second confirms). Buildings: nothing.
    if (input.pressed('destroy') && !placement.active) menu.pressDelete();
    if (input.pressed('overlayPower')) this.setOverlay(this.overlay === 'power' ? 'none' : 'power', true);
    if (input.pressed('overlayAtmos')) this.setOverlay(this.overlay === 'atmosphere' ? 'none' : 'atmosphere', true);
    if (input.pressed('overlayRooms')) this.setOverlay(this.overlay === 'rooms' ? 'none' : 'rooms', true);
    if (input.pressed('overlayCollectors')) this.setOverlay(this.overlay === 'collectors' ? 'none' : 'collectors', true);
    if (palette.open)
      SLOT_ACTIONS.forEach((a, i) => {
        if (!input.pressed(a)) return;
        const e = palette.pressSlot(i);
        if (e) this.selectEntry(e);
      });
    if (input.pressed('cancel')) {
      if (this.ui.toolbar.overlayMenuOpen) this.ui.toolbar.closeOverlayMenu();
      else if (placement.active) {
        if (placement.cancel()) palette.setSelected('');
      } else if (menu.isOpen) menu.close();
      else if (palette.open) {
        if (!palette.back()) palette.setOpen(false);
      } else if (this.ui.stats.open) this.ui.stats.close();
      else if (this.overlay !== 'none') this.setOverlay('none', true);
      else if (input.pressed('menu')) this.onMenu?.();
    } else if (input.pressed('menu')) this.onMenu?.();
    palette.update(dt);
    menu.update(dt);
    this.syncPlacementOverlay();
    this.ui.toolbar.update({ paletteOpen: palette.open, deconstruct: placement.tool?.kind === 'deconstruct', overlay: this.overlay, researchOpen: false, statsPanel: this.ui.stats.open });

    if (placement.active) {
      this.tap.cancel();
      // A beam held from before still lets go.
      if (input.released('beamGrab')) this.send('beam.release', {});
      this.view.hoverId = null;
      hover.update(null, 0, 0, dt);
      this.updateFocus(null);
      const shift = input.isDown('pullGentle');
      // Deconstruct hover and drag follow what the cursor points at (the top of a tall building or
      // wall picks it), so a click on a wall marks that wall, not the floor tile behind it.
      let at: [number, number] | null = null;
      if (ray && placement.tool?.kind === 'deconstruct') {
        const hit = rayHit(g, ray, this.view.drones.poses, { wallsOcclude: true });
        if (hit && hit.pick?.kind !== 'drone') at = [hit.tile.x, hit.tile.y];
      }
      placement.update(hasGround ? this.ground : null, dt, shift, at);
      if (input.pressed('place')) placement.press();
      if (input.released('place')) {
        const r = placement.release(shift);
        if (r?.rect) this.send(r.cmd as 'build.deconstruct', r.rect);
        else if (r?.cmd === 'build.place') this.send('build.place', { building: r.defId!, x: r.tiles![0]![0], y: r.tiles![0]![1], rotation: 0 });
        else if (r?.cmd === 'build.placeMany') this.send('build.placeMany', { building: r.defId!, tiles: r.tiles! });
      }
      this.updateHint();
      return;
    }

    // Beam.
    const hoverDebris = hasGround ? this.pick(this.ground.x, this.ground.z) : null;
    this.view.hoverId = hoverDebris;
    const hoverPick: Pick | null = ray && hoverDebris === null ? pickRay(g, ray, this.ground, this.view.drones.poses) : null;
    // Bare platforms get an outline but no hover tag (they are under the cursor most of the time).
    hover.update(hoverPick?.kind === 'platform' ? null : hoverPick, input.cursor.x, input.cursor.y, dt);
    this.updateFocus(hoverPick);
    const gentle = input.isDown('pullGentle');
    if (input.pressed('beamGrab') && hoverDebris !== null) {
      // Between beam and tug range a tap still works, so the grab (which will be refused) waits.
      const d = this.coreDistance(hoverDebris);
      const tapOnly = d > (g.coreEmitter()?.range ?? 0) && d <= g.tugRange();
      if (this.tap.down(hoverDebris, !tapOnly)) this.grab(hoverDebris, gentle);
    } else if (input.pressed('place') && hasGround) {
      // Click a building / blueprint / pile / drone / platform to open its menu; empty space closes it.
      if (hoverPick) menu.open(hoverPick);
      else menu.close();
    } else if (gentle !== this.gentleSent) {
      this.send('beam.pull', { gentle });
      this.gentleSent = gentle;
    }
    // Hold to pull: letting go of grab (or pressing release) drops the target, which keeps
    // whatever velocity the beam gave it.
    const letGo = input.released('beamGrab');
    if (input.pressed('beamRelease') || letGo) {
      const tapped = this.tap.up(dt);
      this.send('beam.release', {});
      if (letGo && tapped !== null) this.tugNext = { id: tapped, left: TUG_BUFFER };
    } else if (!input.pressed('beamGrab')) {
      const id = this.tap.hold(dt);
      if (id !== null && g.salvage.field.get(id)) this.grab(id, gentle);
    }
    this.updateTug(dt);
    this.updateHint();
  }

  /** Let go of the beam and the gentle pull (a menu took over the input). */
  releaseHeld(): void {
    this.tap.cancel();
    this.tugNext = null;
    this.send('beam.release', {});
    if (this.gentleSent) this.send('beam.pull', { gentle: false });
    this.gentleSent = false;
  }

  private grab(id: number, gentle: boolean): void {
    this.send('beam.aim', { target: { x: this.ground.x, y: this.ground.z }, entity: id, gentle });
    this.gentleSent = gentle;
  }

  private coreDistance(id: number): number {
    const g = this.game;
    return Math.hypot(g.physics.x(id) - g.coreX, g.physics.z(id) - g.coreZ);
  }

  /** Send the waiting tug once the beam has recharged (mashing then runs at the full rate). */
  private updateTug(dt: number): void {
    const g = this.game;
    this.view.catches.cooldown = g.tugCooldown(this.playerId);
    const n = this.tugNext;
    if (!n) return;
    if (g.sim.paused || !g.salvage.field.get(n.id) || this.coreDistance(n.id) > g.tugRange()) {
      this.tugNext = null;
      return;
    }
    if (g.tugCooldown(this.playerId) === 0 && g.sim.tick - this.tugSentTick >= g.config.tugCooldownTicks) {
      this.send('beam.tug', { entity: n.id });
      this.tugSentTick = g.sim.tick;
      this.tugNext = null;
      return;
    }
    n.left -= dt;
    if (n.left <= 0) this.tugNext = null;
  }

  /** Hovering the drone counter rings every drone on the map. */
  private updateDroneHighlight(): void {
    this.view.drones.highlightAll = this.ui.resources.dronesHovered;
  }

  /**
   * Placing a power building shows the power overlay; when placement ends or the tool changes,
   * the previous overlay comes back. Picking an overlay by hand meanwhile keeps the player's choice.
   */
  private syncPlacementOverlay(): void {
    const t = this.ui.placement.tool;
    const power = t?.kind === 'place' && isPowerBuilding(t.entry.def);
    if (power && this.overlayBeforePlacement === null) {
      const prev = this.overlay;
      if (prev !== 'power') this.setOverlay('power');
      this.overlayBeforePlacement = prev;
    } else if (!power && this.overlayBeforePlacement !== null) {
      const prev = this.overlayBeforePlacement;
      this.overlayBeforePlacement = null;
      if (this.overlay !== prev) this.setOverlay(prev);
    }
  }

  private setOverlay(kind: OverlayKind, manual = false): void {
    // A hand-picked overlay during power placement sticks after placement ends.
    if (manual) this.overlayBeforePlacement = this.overlayBeforePlacement === null ? null : kind;
    this.ui.toolbar.closeOverlayMenu();
    this.overlay = kind;
    this.view.overlay.setKind(kind);
  }

  /** World outline for the hovered and the selected thing (rebuilt only when either changes). */
  private updateFocus(hoverPick: Pick | null): void {
    const g = this.game;
    const sel = this.ui.menu.selected;
    const h = hoverPick && pickValid(g, hoverPick) ? hoverPick : null;
    this.view.hoverDrone = h?.kind === 'drone' ? h.eid : null;
    this.view.selectedDrone = sel?.kind === 'drone' ? sel.eid : null;
    this.view.hoverBuilding = h?.kind === 'building' ? h.eid : null;
    this.view.selectedBuilding = sel?.kind === 'building' ? sel.eid : null;
    const key = `${h?.kind}:${h?.eid}|${sel?.kind}:${sel?.eid}|${g.station.grid.version}`;
    if (key === this.focusKey) return;
    this.focusKey = key;
    const boxes: BoxSpec[] = [];
    const add = (p: Pick, color: THREE.Color) => {
      const fp = pickFootprint(g, p);
      const sized = p.kind === 'site' ? g.construction.siteDef(p.eid) : p.kind === 'core' || p.kind === 'building' ? p.eid : -1;
      if (fp) boxes.push(footprintBox(g, fp, color, sized, 0.1));
    };
    if (sel) add(sel, SELECT_COLOR);
    if (h && !(sel && sel.kind === h.kind && sel.eid === h.eid)) add(h, HOVER_COLOR);
    this.view.focusBoxes.set(boxes);
  }

  /** Nearest debris to a world point within its radius + slop, in beam range. */
  private pick(x: number, z: number): number | null {
    let best: number | null = null;
    let bestD = Infinity;
    for (const d of this.game.salvage.field.list) {
      const p = this.view.debris.poses.get(d.id);
      if (!p) continue;
      const s = d.def.shape;
      const r = (s.kind === 'ball' ? s.radius : Math.hypot(s.halfX, s.halfZ)) + PICK_SLOP;
      const dist = Math.hypot(p.x - x, p.z - z);
      if (dist > r || dist - r >= bestD) continue;
      bestD = dist - r;
      best = d.id;
    }
    return best;
  }

  /**
   * Until the first catch (T100), a soft pulsing ring on the first catchable piece that comes
   * within the Core beam's reach. It stays on that piece while it is in reach (no hopping to
   * whichever is nearest), then moves to the next one.
   */
  private updateHint(): void {
    if (this.caughtOnce) {
      this.view.hintId = null;
      return;
    }
    const em = this.game.coreEmitter();
    if (!em) return;
    const reach = em.range * 0.85;
    const cur = this.view.hintId;
    const cp = cur === null ? undefined : this.view.debris.poses.get(cur);
    if (cp && this.game.salvage.field.get(cur!) && Math.hypot(cp.x - em.x, cp.z - em.z) < reach) return;
    let best: number | null = null;
    let bestD = reach;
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
