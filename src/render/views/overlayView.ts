/**
 * In-world data overlays (RimWorld-style), drawn over a slightly dimmed station:
 *
 * - Power (T71): the floor (platform and door tiles) that power reaches, tinted on the floor surface
 *   (walls and buildings hide it) powered (green/cyan, shaded per network) or not (red: no
 *   supply; amber, pulsing: brownout); unreached floor untinted, so it keeps the dark of the
 *   dimmed station the whole time (T92); walls and open space untinted. Reach is the PowerSystem's flood (T72: walls stop it, doors carry it). Node markers,
 *   powered buildings outlined green, unpowered ones red, and a supply/demand readout per network
 *   next to its source (the Core, else a generator, else a node).
 * - Atmosphere: room tiles tinted by O₂ (red vacuum -> amber thin -> green breathable -> cyan
 *   rich), vacuum breaches next to rooms pulsing red. Colours follow the gas live.
 * - Rooms: each sealed room in its own colour (stable per room id); rooms open to space a neutral
 *   grey; vacuum untinted.
 * - Collectors: every collector's beam range and catch zone (CollectorRanges, pooled rings).
 *
 * Each tile layer is one plane with a per-tile DataTexture (TileTint): one draw call each, and
 * a refresh (a few times a second while visible) only rewrites texels. Nothing is rebuilt.
 *
 * Switching: every layer fades in / out over FADE_TIME (switching kinds cross-fades; a layer
 * fading out keeps its last contents). The power layer also reveals as a ripple spreading out
 * from each node / generator along the floor power flows over (path distance, so it rounds
 * walls and passes through doors), with a bright front ring.
 * The power tints are deliberately muted (low opacity, partly desaturated): the overlay should
 * sit under the station, not swamp it.
 */
import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import type { Game } from '../../game/game';
import { Building } from '../../sim/ecs/components';
import { exists, hasComponent, store } from '../../sim/ecs/world';
import { HighlightBoxes, type BoxSpec } from '../effects/highlightBoxes';
import { footprintBox } from '../footprints';
import { TileTint } from '../effects/tileTint';
import { TileKind, type TileGrid } from '../../sim/grid/tileGrid';
import type { PowerNodeInfo } from '../../sim/power/powerSystem';
import { CollectorRanges, collectorZones } from './collectorRanges';

export type OverlayKind = 'none' | 'power' | 'atmosphere' | 'rooms' | 'collectors';

/** Network colours (by network order). */
const NET_COLORS = [0x5fe3ff, 0xffd66b, 0xc38bff, 0x6dffa8, 0xff9d5c, 0xff6fb5];
const POWERED = new THREE.Color(0.35, 1.4, 0.6);
const UNPOWERED = new THREE.Color(1.6, 0.2, 0.15);
/** Coverage tile tints (muted: the layer is also partly desaturated in the shader). */
const TILE_POWERED = new THREE.Color(0.22, 0.72, 0.55);
const TILE_NO_SUPPLY = new THREE.Color(0.85, 0.16, 0.12);
const TILE_BROWNOUT = new THREE.Color(0.95, 0.5, 0.12);
/** Power tile layer opacity and colour saturation (T58: toned down from 0.42 / full). */
const POWER_TILE_OPACITY = 0.26;
const POWER_TILE_SATURATION = 0.7;
/** Seconds for a layer to fade fully in or out. */
const FADE_TIME = 0.35;
/** Power ripple: wavefront speed (tiles/s) and how long the front ring takes to die away. */
const RIPPLE_SPEED = 24;
const RIPPLE_RING = 1;
const RIPPLE_RING_FADE = 0.35;
/** Dim plane opacity at full fade. */
const DIM_OPACITY = 0.38;
const BREACH = new THREE.Color(1.8, 0.15, 0.1);
/** Rooms open to space (outside). */
export const ROOM_OPEN = new THREE.Color(0.32, 0.35, 0.4);
/** How far a powered building's tiles lighten toward white. */
const POWERED_BLD_LIGHTEN = 0.4;
/** Standard O₂ partial pressure (air at 1.0). */
const O2_STD = 0.21;
/** O₂ scale stops (fraction of standard -> colour); shared with the legend. */
export const O2_STOPS: readonly [number, string][] = [
  [0, '#ff3b30'],
  [0.4, '#ff9a3c'],
  [0.76, '#ffe066'],
  [1, '#4dffa0'],
  [1.3, '#5fe3ff'],
];
const REFRESH = 0.25;
const ORDER = 20;

const SCRATCH = new THREE.Color();
const WHITE = new THREE.Color(1, 1, 1);

/** Stable, well-spread colour per room id (golden-ratio hue steps). */
export function roomColor(id: number, out: THREE.Color): THREE.Color {
  const hue = (id * 0.6180339887) % 1;
  return out.setHSL(hue, 0.75, 0.55);
}

function o2Color(frac: number, out: THREE.Color): THREE.Color {
  const s = O2_STOPS;
  if (frac <= s[0]![0]) return out.set(s[0]![1]);
  for (let i = 1; i < s.length; i++) {
    const [b, cb] = s[i]!;
    const [a, ca] = s[i - 1]!;
    if (frac <= b) return out.set(ca).lerp(SCRATCH.set(cb), (frac - a) / (b - a));
  }
  return out.set(s[s.length - 1]![1]);
}

const flat = (g: THREE.BufferGeometry) => g.rotateX(-Math.PI / 2);

function flatMat(opacity: number): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({ transparent: true, opacity, depthTest: false, depthWrite: false });
}

function instanced(geo: THREE.BufferGeometry, mat: THREE.Material, n: number, order: number): THREE.InstancedMesh {
  const m = new THREE.InstancedMesh(geo, mat, n);
  m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
  m.count = 0;
  m.frustumCulled = false;
  m.renderOrder = order;
  return m;
}

type LayerKind = Exclude<OverlayKind, 'none'>;
const LAYERS: readonly LayerKind[] = ['power', 'atmosphere', 'rooms', 'collectors'];

const smooth = (k: number) => k * k * (3 - 2 * k);

export class OverlayView {
  kind: OverlayKind = 'none';
  private readonly game: Game;
  private readonly root = new THREE.Group();
  private readonly dim: THREE.Mesh;
  private time = 0;
  private refreshT = 0;
  /** Per-layer fade 0..1 (raw; eased when applied). */
  private readonly fades: Record<LayerKind, number> = { power: 0, atmosphere: 0, rooms: 0, collectors: 0 };
  /** Seconds since the power layer started its ripple. */
  private rippleT = 0;
  /** Farthest tinted tile from a ripple source (tiles): when the front ring is done. */
  private rippleMax = 0;
  private readonly dotsMat: THREE.MeshBasicMaterial;

  // Power.
  private readonly power = new THREE.Group();
  private readonly dots: THREE.InstancedMesh;
  private readonly powerBoxes: HighlightBoxes;
  private readonly readouts = new Map<number, { obj: CSS2DObject; el: HTMLElement }>();
  /** Label root following the power layer (CSS2D labels render from their own scene). */
  private readonly readoutRoot: THREE.Object3D;
  private powerKey = '';
  /** Power buildings shown, with their footprints (rebuilt with the layout). */
  private powerBlds: { eid: number; fp: { x: number; y: number; w: number; h: number } }[] = [];
  private rippleDist: Float32Array | null = null;

  // Atmosphere.
  private readonly atmos = new THREE.Group();
  /** Tile layers, recreated when the grid is replaced (load). */
  private powerTiles: TileTint | null = null;
  private atmosTiles: TileTint | null = null;
  private roomTiles: TileTint | null = null;

  // Rooms / collectors.
  private readonly roomsGroup = new THREE.Group();
  private readonly collectorsGroup = new THREE.Group();
  private readonly ranges: CollectorRanges;
  private tintGrid: TileGrid | null = null;

  private readonly m = new THREE.Matrix4();
  private readonly c = new THREE.Color();

  constructor(scene: THREE.Scene, game: Game, labelAnchor: (follow: THREE.Object3D) => THREE.Object3D) {
    this.game = game;
    scene.add(this.root);
    this.root.visible = false;

    this.dim = new THREE.Mesh(
      new THREE.PlaneGeometry(4000, 4000).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x000208, transparent: true, opacity: 0.42, depthTest: false, depthWrite: false }),
    );
    this.dim.renderOrder = ORDER;
    this.dim.frustumCulled = false;
    this.root.add(this.dim, this.power, this.atmos, this.roomsGroup, this.collectorsGroup);
    this.ranges = new CollectorRanges(this.collectorsGroup, ORDER + 2);

    this.dotsMat = flatMat(1);
    this.dots = instanced(flat(new THREE.CircleGeometry(0.22, 16)), this.dotsMat, 256, ORDER + 4);
    this.powerBoxes = new HighlightBoxes(this.power, 512, { fill: 0.07, edge: 0.65, renderOrder: ORDER + 5 });
    for (const g of [this.power, this.atmos, this.roomsGroup, this.collectorsGroup]) g.visible = false;
    this.power.add(this.dots);
    this.readoutRoot = labelAnchor(this.power);
  }

  /** (Re)create the tile layers for the current grid. */
  private ensureTints(): void {
    const st = this.game.station;
    if (this.tintGrid === st.grid) return;
    this.tintGrid = st.grid;
    this.powerTiles?.dispose();
    this.atmosTiles?.dispose();
    this.roomTiles?.dispose();
    const g = st.grid;
    this.powerTiles = new TileTint(this.power, g.width, g.height, st.originX, st.originZ, {
      y: 0.03,
      depthTest: true,
      swell: false,
      opacity: POWER_TILE_OPACITY,
      saturation: POWER_TILE_SATURATION,
      renderOrder: ORDER + 1,
    });
    this.powerKey = ''; // new layer: recompute ripple distances
    this.atmosTiles = new TileTint(this.atmos, g.width, g.height, st.originX, st.originZ, { y: 0.05, opacity: 0.5, renderOrder: ORDER + 1 });
    this.roomTiles = new TileTint(this.roomsGroup, g.width, g.height, st.originX, st.originZ, { y: 0.05, opacity: 0.5, renderOrder: ORDER + 1 });
  }

  setKind(kind: OverlayKind): void {
    if (kind === this.kind) return;
    this.kind = kind;
    // Restart the ripple unless the power layer is still mostly showing (e.g. a quick toggle).
    if (kind === 'power' && this.fades.power < 0.5) this.rippleT = 0;
    this.refreshT = 0;
  }

  /** The group drawing a layer. */
  private groupOf(k: LayerKind): THREE.Group {
    return k === 'power' ? this.power : k === 'atmosphere' ? this.atmos : k === 'rooms' ? this.roomsGroup : this.collectorsGroup;
  }

  update(dt: number): void {
    // Fades: the active layer toward 1, every other toward 0.
    let any = 0;
    const step = dt / FADE_TIME;
    for (const k of LAYERS) {
      const want = this.kind === k ? 1 : 0;
      const f = this.fades[k];
      const nf = want > f ? Math.min(want, f + step) : Math.max(want, f - step);
      this.fades[k] = nf;
      this.groupOf(k).visible = nf > 0;
      any = Math.max(any, nf);
    }
    this.root.visible = any > 0;
    if (any <= 0) return;
    this.time += dt;
    (this.dim.material as THREE.MeshBasicMaterial).opacity = DIM_OPACITY * smooth(any);
    this.refreshT -= dt;
    this.ensureTints();
    const refresh = this.refreshT <= 0;
    if (refresh) this.refreshT = REFRESH;
    // Content refreshes only for the active layer; a layer fading out keeps its last state.
    const fp = smooth(this.fades.power);
    if (fp > 0) this.updatePower(refresh && this.kind === 'power', dt, fp);
    const fa = smooth(this.fades.atmosphere);
    if (fa > 0) this.updateAtmosphere(refresh && this.kind === 'atmosphere', fa);
    const fr = smooth(this.fades.rooms);
    if (fr > 0) this.updateRooms(refresh && this.kind === 'rooms', fr);
    const fc = smooth(this.fades.collectors);
    if (fc > 0) this.ranges.draw(collectorZones(this.game), this.time, fc);
  }

  // ------------------------------------------------------------------ power

  private updatePower(refresh: boolean, dt: number, fade: number): void {
    const g = this.game;
    const key = `${g.power.layoutVersion}|${g.station.grid.version}`;
    if (key !== this.powerKey && (refresh || this.kind === 'power')) {
      this.powerKey = key;
      this.rebuildPower();
      refresh = true;
    }
    const tiles = this.powerTiles!;
    this.powerBoxes.opacity = fade;
    this.powerBoxes.update(dt);
    this.dotsMat.opacity = fade;
    for (const r of this.readouts.values()) r.el.style.opacity = fade < 1 ? fade.toFixed(2) : '';
    tiles.pulse = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(this.time * 6));
    tiles.fade = fade;
    // Ripple: the front runs out from every source; its ring dies away once past the last tile.
    this.rippleT += dt;
    const front = this.rippleT * RIPPLE_SPEED;
    tiles.reveal = front;
    const over = (front - this.rippleMax - 2) / RIPPLE_SPEED;
    tiles.ring = RIPPLE_RING * (over <= 0 ? 1 : Math.max(0, 1 - over / RIPPLE_RING_FADE));
    // Unreached tiles (distance rippleMax + 1) are never drawn: they stay the dimmed floor's dark
    // throughout. (They used to fade in a faint neutral once the wave was done, which read as the
    // dark floor lightening when the ripple finished: T92.) Late = hidden, as a safety net.
    tiles.setLate(this.rippleMax + 0.5, 0);
    if (!refresh) return;
    this.refreshPowerTiles();
    const boxes: BoxSpec[] = [];
    for (const b of this.powerBlds) {
      const st = g.power.status(b.eid);
      if (st === 'none') continue;
      boxes.push(footprintBox(g, b.fp, st === 'powered' ? POWERED : UNPOWERED, b.eid, 0.1));
    }
    this.powerBoxes.set(boxes);
    this.refreshReadouts();
  }

  private netColor(netId: number, order: Map<number, number>): THREE.Color {
    const i = order.get(netId);
    return this.c.set(i === undefined ? 0x7d8a96 : NET_COLORS[i % NET_COLORS.length]!);
  }

  private netOrder(): Map<number, number> {
    const order = new Map<number, number>();
    [...this.game.power.system.getNetworks()].sort((a, b) => a.id - b.id).forEach((n, i) => order.set(n.id, i));
    return order;
  }

  private rebuildPower(): void {
    const g = this.game;
    const st = g.station;
    const nodes = g.power.nodes();
    const order = this.netOrder();
    const nd = Math.min(nodes.length, 256);
    for (let i = 0; i < nd; i++) {
      const n = nodes[i]!;
      this.m.makeTranslation(st.originX + n.cx, 0.06, st.originZ + n.cy);
      this.dots.setMatrixAt(i, this.m);
      this.dots.setColorAt(i, this.netColor(n.network, order));
    }
    this.dots.count = nd;
    this.dots.instanceMatrix.needsUpdate = true;
    this.dots.instanceColor!.needsUpdate = true;

    this.powerBlds = [];
    for (const eid of g.power.buildings()) {
      const fp = st.grid.getBuilding(eid);
      if (fp) this.powerBlds.push({ eid, fp: { x: fp.x, y: fp.y, w: fp.w, h: fp.h } });
    }
    this.rebuildRippleDistances(nodes);
  }

  /**
   * Per-tile path distance (tiles, 4-connected) from the nearest node or generator over the tiles
   * power reaches, for the ripple reveal: the front flows round walls and out through doors, as
   * power does. One BFS over the coverage map; runs only when the power layout changes.
   */
  private rebuildRippleDistances(nodes: readonly PowerNodeInfo[]): void {
    const g = this.game;
    const grid = g.station.grid;
    const W = grid.width;
    const N = grid.size;
    const cover = g.power.coverage();
    if (this.rippleDist?.length !== N) this.rippleDist = new Float32Array(N);
    const d = this.rippleDist;
    d.fill(-1);
    const q = new Int32Array(N);
    let tail = 0;
    const seed = (fp: { x: number; y: number; w: number; h: number }) => {
      for (let y = fp.y; y < fp.y + fp.h; y++)
        for (let x = fp.x; x < fp.x + fp.w; x++) {
          if (!grid.inBounds(x, y)) continue;
          const i = grid.index(x, y);
          if (cover[i]! < 0 || d[i]! >= 0) continue;
          d[i] = 0;
          q[tail++] = i;
        }
    };
    // The wave starts only at things that make, store or hand out power: the Core, generators,
    // batteries and chargers (not plain relay nodes).
    const w = g.sim.world;
    for (const b of this.powerBlds) {
      if (!exists(w, b.eid) || !hasComponent(w, b.eid, Building)) continue;
      const def = g.sim.registry.buildings.at(store(w, Building).def[b.eid]!);
      const bh = def.behaviours;
      if ((def.powerSupply ?? 0) > 0 || bh.includes('power_producer') || bh.includes('power_storage') || bh.includes('charger')) seed(b.fp);
    }
    if (tail === 0)
      for (const n of nodes) {
        const fp = grid.getBuilding(n.id);
        if (fp) seed(fp);
      }
    let head = 0;
    let max = 0;
    while (head < tail) {
      const i = q[head++]!;
      const v = d[i]! + 1;
      const x = i % W;
      for (const n of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W]) {
        if (n < 0 || n >= N || d[n]! >= 0 || cover[n]! < 0) continue;
        d[n] = v;
        if (v > max) max = v;
        q[tail++] = n;
      }
    }
    // Tiles the wave never reaches (unpowered floor) sit past the last ring, so the front never
    // runs over them (at distance 0 the wave looked like it came in from the edges, T85). They
    // are untinted and "late" (setLate, k = 0): they stay dark (T92).
    for (let i = 0; i < N; i++) if (d[i]! < 0) d[i] = max + 1;
    this.rippleMax = max;
    this.powerTiles?.setDistances(d);
  }

  /** Tint floor by its network's state, unreached floor left dark (cheap: texel writes only). */
  private refreshPowerTiles(): void {
    const g = this.game;
    const grid = g.station.grid;
    const tint = this.powerTiles!;
    const cover = g.power.coverage();
    const order = this.netOrder();
    const state = new Map<number, { c: THREE.Color; mode: 1 | 2 }>();
    for (const net of g.power.system.getNetworks()) {
      let c: THREE.Color;
      let mode: 1 | 2 = 1;
      if (net.brownout) {
        c = TILE_BROWNOUT.clone();
        mode = 2;
      } else if (net.generation <= 0 && net.batteryCharge <= 0) c = TILE_NO_SUPPLY.clone();
      else c = TILE_POWERED.clone().lerp(this.netColor(net.id, order), 0.3);
      state.set(net.id, { c, mode });
    }
    tint.clear();
    const kinds = grid.kinds;
    for (let i = 0; i < cover.length && i < grid.size; i++) {
      const id = cover[i]!;
      // Only floor (platform, door, airlock) is tinted: not open space in reach, never walls.
      const k = kinds[i];
      if (k === TileKind.Vacuum || k === TileKind.Wall) continue;
      // Unreached floor stays untinted: the dimmed station's dark (T92).
      const s = id >= 0 ? state.get(id) : undefined;
      if (s) tint.set(i, s.c, s.mode);
    }
    // Powered buildings: their tiles a lighter shade of their network's tint, so they stand out.
    for (const b of this.powerBlds) {
      if (g.power.status(b.eid) !== 'powered') continue;
      const s = state.get(g.power.system.getBuildingNetwork(b.eid));
      if (!s) continue;
      this.c.copy(s.c).lerp(WHITE, POWERED_BLD_LIGHTEN).multiplyScalar(1.15);
      for (let y = b.fp.y; y < b.fp.y + b.fp.h; y++)
        for (let x = b.fp.x; x < b.fp.x + b.fp.w; x++) if (grid.inBounds(x, y)) tint.set(grid.index(x, y), this.c, 1);
    }
    tint.commit();
  }

  /** Per-network supply / demand label at its source. */
  private refreshReadouts(): void {
    const g = this.game;
    const st = g.station;
    const w = g.sim.world;
    const nets = g.power.system.getNetworks();
    const order = this.netOrder();
    const seen = new Set<number>();
    for (const net of nets) {
      // Anchor: the Core, else the strongest generator, else the first node.
      let anchor = net.buildingIds.includes(g.coreEid) ? g.coreEid : -1;
      if (anchor < 0) {
        let best = 0;
        for (const id of net.buildingIds) {
          if (!exists(w, id) || !hasComponent(w, id, Building)) continue;
          const def = g.sim.registry.buildings.at(store(w, Building).def[id]!);
          if ((def.powerSupply ?? 0) > best) {
            best = def.powerSupply ?? 0;
            anchor = id;
          }
        }
      }
      if (anchor < 0) anchor = net.nodeIds[0] ?? -1;
      const fp = anchor >= 0 ? st.grid.getBuilding(anchor) : undefined;
      if (!fp) continue;
      seen.add(net.id);
      let r = this.readouts.get(net.id);
      if (!r) {
        const el = document.createElement('div');
        el.className = 'overlay-readout';
        const obj = new CSS2DObject(el);
        obj.center.set(0.5, 1);
        this.readoutRoot.add(obj);
        r = { obj, el };
        this.readouts.set(net.id, r);
      }
      r.obj.position.set(st.originX + fp.x + fp.w / 2, 2.6, st.originZ + fp.y + fp.h / 2);
      r.el.style.borderColor = `#${this.netColor(net.id, order).getHexString()}`;
      const bat = net.batteryCapacity > 0 ? ` · ▮ ${Math.round(net.batteryCharge).toLocaleString('en-US')} / ${Math.round(net.batteryCapacity).toLocaleString('en-US')} W` : '';
      const text = `${net.demand.toFixed(0)} / ${net.generation.toFixed(0)} W${bat}`;
      r.el.classList.toggle('bad', net.brownout);
      if (r.el.textContent !== text) r.el.textContent = text;
    }
    for (const [id, r] of this.readouts) {
      if (seen.has(id)) continue;
      this.readoutRoot.remove(r.obj);
      r.el.remove();
      this.readouts.delete(id);
    }
  }

  // ------------------------------------------------------------------ atmosphere

  private updateAtmosphere(refresh: boolean, fade: number): void {
    const tint = this.atmosTiles!;
    tint.fade = fade;
    tint.pulse = 0.55 + 0.45 * Math.sin(this.time * 6);
    if (!refresh) return;
    const st = this.game.station;
    const atmo = st.atmosphere;
    tint.clear();
    for (const room of st.rooms.allRooms()) {
      o2Color(atmo.getO2Pressure(room.id) / O2_STD, this.c);
      const tiles = room.tiles;
      for (let k = 0; k < tiles.length; k++) tint.set(tiles[k]!, this.c, 1);
    }
    for (const room of st.rooms.allRooms()) {
      const holes = room.holes;
      for (let k = 0; k < holes.length; k++) tint.set(holes[k]!, BREACH, 2);
    }
    tint.commit();
  }

  // ------------------------------------------------------------------ rooms

  private updateRooms(refresh: boolean, fade: number): void {
    const tint = this.roomTiles!;
    tint.fade = fade;
    if (!refresh) return;
    tint.clear();
    for (const room of this.game.station.rooms.allRooms()) {
      const c = room.exposed ? ROOM_OPEN : roomColor(room.id, this.c);
      const tiles = room.tiles;
      for (let k = 0; k < tiles.length; k++) tint.set(tiles[k]!, c, 1);
    }
    tint.commit();
  }
}
