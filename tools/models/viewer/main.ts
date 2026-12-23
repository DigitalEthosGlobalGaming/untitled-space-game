/**
 * Model viewer: our models beside the starter station, drawn by the game's own renderer (same
 * lights, camera, bloom and tone mapping), so they look as they will in play. The sim never steps.
 */
import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import '../../../src/style.css';
import { GAME_CONFIG } from '../../../src/game/config';
import { floorRect, makeTestGame } from '../../../src/game/testing';
import { loadModel, normalizedClone } from '../../../src/render/assets';
import { GameRenderer } from '../../../src/render/gameRenderer';
import { levelsOf, type Level } from '../../../src/render/modelLevels';
import { initRapier } from '../../../src/sim/physics/rapier';
import { CATALOG, modelPath, type CatalogEntry } from '../catalog';
import './viewer.css';

/** The overviews: what each shows, and whether that stands on a floor or drifts in space. */
const OVERVIEWS = {
  station: { title: 'Station, machines and items', on: (e: CatalogEntry) => e.folder !== 'salvage', place: 'platform' },
  salvage: { title: 'Salvage', on: (e: CatalogEntry) => e.folder === 'salvage', place: 'space' },
} as const;
type Overview = keyof typeof OVERVIEWS;
const isOverview = (name: string): name is Overview => name in OVERVIEWS;
/** World position of a single model: in open space west of the station, or on the pad to its east. */
const SPOT = { space: [-6.5, 0], platform: [7.5, 0] } as const;
type Place = keyof typeof SPOT;
/** Pad size in tiles. */
const PAD = 7;
/** The overviews: a grid of models, on a floor south of the station or in space north of it. */
const GRID = { columns: 10, step: 3, z: { platform: 9, space: -9 } };
/** Closer than the game's own zoom limit, to look at details. */
const MIN_DISTANCE = 5;
const DRIFT_SPEED = 0.35;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = className;
  e.textContent = text;
  return e;
}

/** A labelled select box. */
function choice(parent: HTMLElement, label: string, options: [value: string, text: string][], onChange: () => void): HTMLSelectElement {
  const row = el('label', '', label);
  const select = el('select');
  for (const [value, text] of options) select.append(new Option(text, value));
  select.addEventListener('change', onChange);
  row.append(select);
  parent.append(row);
  return select;
}

async function start(app: HTMLElement): Promise<void> {
  await initRapier();
  const half = GAME_CONFIG.gridSize / 2;
  // No debris, and its spawn line far away: the camera may then look anywhere.
  const game = makeTestGame({ stream: { spawnRate: 0, spawnLine: { ax: -500, az: -10, bx: -500, bz: 10 } } });
  const padX = half + Math.floor(SPOT.platform[0] - PAD / 2);
  const padY = half - Math.floor(PAD / 2);
  floorRect(game, padX, padY, padX + PAD - 1, padY + PAD - 1);

  const rowsOf = (o: Overview): number => Math.ceil(CATALOG.filter(OVERVIEWS[o].on).length / GRID.columns);
  const [floorW, floorD] = [Math.ceil(GRID.columns * GRID.step), Math.ceil(rowsOf('station') * GRID.step)];
  const [floorX, floorY] = [Math.floor(half - floorW / 2), Math.floor(half + GRID.z.platform - GRID.step / 2)];
  floorRect(game, floorX, floorY, floorX + floorW - 1, floorY + floorD - 1);

  const view = new GameRenderer(app, game);
  const { rig, ctx } = view;
  rig.minDistance = MIN_DISTANCE;
  const shown = new THREE.Group();
  ctx.scene.add(shown);
  const labels = new THREE.Group();
  ctx.labelScene.add(labels);

  // ---- panel
  const panel = el('div', 'panel');
  const options = el('div', 'options');
  const list = el('div', 'list');
  const info = el('div', 'info');
  panel.append(options, list);
  app.append(panel, info);

  /** Triangles of what is shown, per level of detail; the level on screen is marked. */
  const counts = el('div', 'levels');
  let totals: number[] = [];
  let shownLevel = -1;
  let current = '';
  let request = 0;
  const debris = game.sim.registry.debris.all();
  const refresh = (): void => void show(current, false);
  const size = choice(options, 'Size', [['', 'As built'], ...debris.map((d): [string, string] => [d.id, `As ${d.name}`])], refresh);
  const place = choice(options, 'Place', [['space', 'In space'], ['platform', 'On a platform']], refresh);
  const detail = choice(options, 'Detail', [['', 'Auto'], ['0', '0 (finest)'], ['1', '1'], ['2', '2']], () => {
    view.detail.fixed = detail.value ? (Number(detail.value) as Level) : null;
  });
  const motion = choice(options, 'Motion', [['still', 'Still'], ['drift', 'Drifting']], refresh);

  const buttons = new Map<string, HTMLButtonElement>();
  const addButton = (name: string, text: string): void => {
    const b = el('button', '', text);
    b.addEventListener('click', () => void show(name, true));
    buttons.set(name, b);
    list.append(b);
  };
  for (const [name, o] of Object.entries(OVERVIEWS)) addButton(name, `All: ${o.title}`);
  for (const group of new Set(CATALOG.map((e) => e.group))) {
    list.append(el('h2', '', group));
    for (const e of CATALOG) if (e.group === group) addButton(e.name, e.name);
  }

  /** The model at the chosen size; as debris it is fitted the way DebrisView does it. */
  async function prepare(entry: CatalogEntry, onPlatform: boolean): Promise<{ object: THREE.Group; size: THREE.Vector3; triangles: number[] } | null> {
    const src = await loadModel(modelPath(entry));
    if (!src) return null;
    const own = new THREE.Box3().setFromObject(src).getSize(new THREE.Vector3());
    const def = debris.find((d) => d.id === size.value);
    const box = def?.shape?.kind === 'box' ? def.shape : null;
    const extent = box ? 2 * Math.max(box.halfX, box.halfZ) : def ? 2 * def.radius * 1.05 : Math.max(own.x, own.z);
    const object = normalizedClone(src, {
      size: extent,
      anchor: onPlatform ? 'base' : 'middle',
      yaw: box && own.z > own.x ? Math.PI / 2 : 0,
    });
    const triangles = [0, 0, 0];
    object.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      // Debris in space casts no shadow in the game; something standing on a platform does.
      o.castShadow = o.receiveShadow = onPlatform;
      const levels = levelsOf(o.geometry);
      triangles.forEach((_, i) => (triangles[i] += ((levels[i] ?? levels[0]!).index?.count ?? 0) / 3));
    });
    return { object, size: own.multiplyScalar(extent / Math.max(own.x, own.z)), triangles };
  }

  async function show(name: string, moveCamera: boolean): Promise<void> {
    const id = ++request;
    current = name;
    history.replaceState(null, '', `#${name}`);
    for (const [n, b] of buttons) b.classList.toggle('on', n === name);
    buttons.get(name)?.scrollIntoView({ block: 'nearest' });
    const all = isOverview(name) ? OVERVIEWS[name] : null;
    place.disabled = all !== null;
    const spot = all ? all.place : (place.value as Place);
    const entries = CATALOG.filter(all ? all.on : (e) => e.name === name);
    const models = await Promise.all(entries.map((e) => prepare(e, spot === 'platform')));
    if (id !== request) return; // another model was picked meanwhile

    shown.clear();
    labels.clear();
    const missing: string[] = [];
    models.forEach((m, i) => {
      if (!m) {
        missing.push(entries[i].name);
        return;
      }
      const column = i % GRID.columns;
      const row = Math.floor(i / GRID.columns) * (spot === 'space' ? -1 : 1);
      const x = all ? (column - (GRID.columns - 1) / 2) * GRID.step : SPOT[spot][0];
      const z = all ? GRID.z[spot] + row * GRID.step : SPOT[spot][1];
      m.object.position.set(x, 0, z);
      shown.add(m.object);
      if (!all) return;
      const tag = new CSS2DObject(el('div', 'tag', entries[i].name));
      tag.position.set(x, 0, z + GRID.step * 0.45);
      labels.add(tag);
    });

    totals = [0, 1, 2].map((i) => models.reduce((sum, m) => sum + (m?.triangles[i] ?? 0), 0));
    const only = all ? null : models[0];
    info.replaceChildren(el('b', '', all ? `${entries.length} models` : name));
    const dims = only ? `${only.size.x.toFixed(2)} × ${only.size.z.toFixed(2)} tiles, ${only.size.y.toFixed(2)} high, ` : '';
    info.append(el('div', '', `${dims}triangles:`), counts);
    view.detail.show(view.detail.level);
    shownLevel = -1;
    if (missing.length > 0) info.append(el('div', 'error', `Not built: ${missing.join(', ')}. Run “bun run models”.`));
    info.append(el('div', '', 'Drag to move, right-drag or Q/E to rotate, wheel to zoom, up/down for the next model'));

    if (!moveCamera) return;
    const reach = ((Math.ceil(entries.length / GRID.columns) - 1) * GRID.step) / 2;
    if (all) rig.moveTo(-2, GRID.z[spot] + (spot === 'space' ? -reach : reach));
    else rig.moveTo(SPOT[spot][0], SPOT[spot][1]);
    rig.zoomBy(Math.log((all ? 46 : 12) / rig.pose.distance) / Math.log(1.12));
  }

  // ---- input
  const { canvas } = ctx;
  let drag: { x: number; y: number; rotate: boolean } | null = null;
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, y: e.clientY, rotate: e.button !== 0 };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const [dx, dy] = [e.clientX - drag.x, e.clientY - drag.y];
    [drag.x, drag.y] = [e.clientX, e.clientY];
    if (drag.rotate) rig.rotateBy(-dx * 0.006);
    else {
      const k = rig.worldPerPixel(innerHeight);
      rig.panView(-dx * k, (-dy * k) / Math.sin(rig.pitch));
    }
  });
  const release = (): void => void (drag = null);
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    rig.zoomBy(Math.sign(e.deltaY));
  }, { passive: false });
  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLSelectElement || e.ctrlKey || e.metaKey || e.altKey) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step) {
      e.preventDefault();
      const names = [...buttons.keys()];
      void show(names[(names.indexOf(current) + step + names.length) % names.length], true);
    } else if (e.key === 'q' || e.key === 'e') rig.rotateStep(e.key === 'q' ? 1 : -1);
  });
  place.addEventListener('change', () => {
    const [x, z] = SPOT[place.value as Place];
    rig.moveTo(x, z);
  });

  // ---- run
  await view.load();
  const asked = location.hash.slice(1);
  await show(buttons.has(asked) ? asked : 'station', true);
  const heading = rig.pose;
  rig.pose = heading; // jump there instead of gliding
  await view.warmUp();
  let last = performance.now();
  let angle = 0;
  const frame = (now: number): void => {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    const drifting = motion.value === 'drift';
    angle = drifting ? angle + dt * DRIFT_SPEED : 0;
    for (const o of shown.children) o.rotation.set(drifting ? 0.2 : 0, angle, drifting ? -0.15 : 0, 'YXZ');
    view.update(1, dt, false);
    const { level } = view.detail;
    if (level !== shownLevel) {
      shownLevel = level;
      counts.replaceChildren(...totals.map((n, i) => el('span', i === level ? 'on' : '', `Detail ${i}: ${n.toLocaleString()}`)));
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

const app = document.getElementById('app')!;
start(app).catch((e: unknown) => {
  console.error(e);
  const box = el('div', 'info');
  box.append(el('div', 'error', `The viewer could not start: ${e instanceof Error ? e.message : String(e)}`));
  app.append(box);
});
