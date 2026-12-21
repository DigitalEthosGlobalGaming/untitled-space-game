/**
 * Pacing simulation (T118): a scripted "reasonable player" for a new game, to measure when things
 * unlock. It only sends commands a player could send, at a human pace: it catches debris with the
 * Core beam (with reaction time, lapses and imperfect picks), lets go of the beam while it uses
 * menus, follows the parent's current test first and otherwise works down a sensible list.
 * It never cheats: costs, drones, power and logistics are the game's own.
 *
 * Not used by the app. `PACING=1 bun test src/game/pacing.test.ts` prints the full report.
 */
import { makeCommand, type Command, type CommandPayloads, type CommandType } from '../net/commands';
import { Rng } from '../core/rng';
import type { ItemQty } from '../content/types';
import { isResearchAvailable } from '../content/research';
import { TileKind } from '../sim/grid/tileGrid';
import { SIM_HZ } from '../sim/world';
import type { Game } from './game';
import type { UnlockEntry } from './timeline';

interface Slot {
  /** Plan id (unique), so a def can be built several times. */
  id: string;
  building: string;
  x: number;
  y: number;
  /** Platforms the slot needs (walkway included). */
  floor: [number, number][];
  /** Storage filter once built. */
  filter?: string;
  recipe?: string;
}

const col = (x: number, y0: number, y1: number): [number, number][] => Array.from({ length: y1 - y0 + 1 }, (_, i) => [x, y0 + i]);
const pad = (x: number, y: number): [number, number][] => [
  [x, y],
  [x + 1, y],
  [x, y + 1],
  [x + 1, y + 1],
];

/**
 * Where the player builds: one crate inside, the rest on a pier growing south from the starter
 * airlock (23, 26), all within the Core's power reach until the power node extends it.
 */
const SLOTS: readonly Slot[] = [
  { id: 'crate_1', building: 'storage_crate', x: 25, y: 22, floor: [], filter: 'scrap_plate' },
  { id: 'collector_1', building: 'collector', x: 22, y: 27, floor: [[23, 27], [22, 27]] },
  { id: 'fabricator_1', building: 'fabricator', x: 24, y: 27, floor: [[23, 27], ...pad(24, 27)], recipe: 'press_gear' },
  { id: 'crate_2', building: 'storage_crate', x: 22, y: 28, floor: [...col(23, 27, 28), [22, 28]], filter: 'wire' },
  { id: 'solar_1', building: 'solar_panel', x: 24, y: 29, floor: [...col(23, 27, 29), ...pad(24, 29)] },
  { id: 'solar_2', building: 'solar_panel', x: 21, y: 29, floor: [...col(23, 27, 30), ...pad(21, 29)] },
  { id: 'node_1', building: 'power_node', x: 22, y: 31, floor: [...col(23, 27, 31), [22, 31]] },
  { id: 'charger_1', building: 'charger', x: 24, y: 31, floor: [...col(23, 27, 31), [24, 31]] },
  { id: 'collector_2', building: 'collector', x: 22, y: 32, floor: [...col(23, 27, 32), [22, 32]] },
  { id: 'smelter_1', building: 'smelter', x: 24, y: 32, floor: [...col(23, 27, 33), ...pad(24, 32)] },
  { id: 'battery_1', building: 'battery', x: 22, y: 33, floor: [...col(23, 27, 33), [22, 33]] },
  { id: 'crate_large_1', building: 'storage_crate_large', x: 24, y: 34, floor: [...col(23, 27, 34), ...pad(24, 34)], filter: 'scrap_plate' },
];

/** What the player works toward when the parent asks for nothing it can act on, best first. */
const PLAN: readonly string[] = [
  'core_uplink',
  'storage_crates',
  '#crate_1',
  'salvage_collectors',
  '#fabricator_1',
  '#collector_1',
  '+2',
  'power_distribution',
  'core_reach_1',
  'solar_arrays',
  '#solar_1',
  'tractor_tuning',
  '+3',
  '#node_1',
  'servo_tuning',
  '#collector_2',
  'drone_chargers',
  '#charger_1',
  'smelting',
  '#solar_2',
  '#smelter_1',
  'rapid_assembly',
  '#crate_2',
  'efficient_collectors',
  'collector_lenses',
  'bulk_storage',
  '#crate_large_1',
  'battery_banks',
  '#battery_1',
  'cargo_frames',
  'core_reach_2',
  'fabrication',
  'heavy_lift',
  'precision_fabrication',
  'dense_cells',
  'drone_hubs',
];

export interface PacingReport {
  timeline: UnlockEntry[];
  /** Units caught per item, and pieces caught by hand. */
  caught: Record<string, number>;
  pieces: number;
  /** What the player was waiting for at the end. */
  waiting: string;
}

/** The player looks around this long before the first grab (ticks). */
const FIRST_LOOK = 12 * SIM_HZ;
/** Everything takes this many times longer at first, easing to 1 over LEARN_TICKS. */
const NOVICE = 3;
const LEARN_TICKS = 5 * 60 * SIM_HZ;

export class ScriptedPlayer {
  private readonly game: Game;
  private readonly rng: Rng;
  private busyUntil = FIRST_LOOK;
  private nextGrab = FIRST_LOOK;
  private nextPlan = FIRST_LOOK * 2;
  private holding = -1;
  private heldSince = 0;
  readonly caught: Record<string, number> = {};
  pieces = 0;
  waiting = '';

  constructor(game: Game, seed: string) {
    this.game = game;
    this.rng = new Rng(`player-${seed}`);
    game.sim.events.on('salvage.captured', (e) => {
      if (!e.byCollector) this.pieces++;
      for (const l of e.loot) this.caught[l.item] = (this.caught[l.item] ?? 0) + l.qty;
    });
  }

  private send<K extends CommandType>(type: K, data: CommandPayloads[K]): void {
    this.game.sim.enqueue(makeCommand(type, data, 'p1', this.game.sim.tick) as Command);
  }

  /** A delay in ticks: random in the range, longer while the game is new to the player. */
  private delay(lo: number, hi: number): number {
    const k = 1 + (NOVICE - 1) * Math.max(0, 1 - this.game.sim.tick / LEARN_TICKS);
    return Math.round(this.rng.range(lo, hi) * k);
  }

  update(): void {
    const t = this.game.sim.tick;
    if (t < this.busyUntil) return;
    if (t >= this.nextPlan) {
      this.nextPlan = t + this.delay(60, 110);
      if (this.configure() || this.act()) {
        // Menus take the mouse: the beam is off and nothing is caught for a few seconds.
        if (this.holding >= 0) this.send('beam.release', {});
        this.holding = -1;
        this.busyUntil = t + this.delay(60, 120);
        return;
      }
    }
    this.beam(t);
  }

  // ---------------------------------------------------------------- catching

  private beam(t: number): void {
    const g = this.game;
    const em = g.coreEmitter();
    if (!em) return;
    if (this.holding >= 0) {
      if (em.targets.includes(this.holding) && t - this.heldSince < SIM_HZ * 25) return;
      if (em.targets.length > 0) this.send('beam.release', {});
      this.holding = -1;
      // Reaction time; now and then the player just looks around.
      this.nextGrab = t + (this.rng.chance(0.12) ? this.delay(80, 200) : this.delay(15, 40));
    }
    if (t < this.nextGrab) return;
    let best = -1;
    let bestScore = 0;
    let gentle = false;
    for (const d of g.salvage.field.list) {
      const dist = Math.hypot(g.physics.x(d.id) - em.x, g.physics.z(d.id) - em.z);
      // The big hulk needs several beams; ordinary wrecks come in on the Core's alone.
      if (dist > em.range * 0.92 || (d.def.wreck && d.def.mass > 80)) continue;
      const score = ((d.def.value ?? 1) + 1) / (4 + dist) * this.rng.range(0.6, 1.4);
      if (score <= bestScore) continue;
      best = d.id;
      bestScore = score;
      gentle = !!d.def.volatile;
    }
    if (best < 0) {
      this.nextGrab = t + 10;
      return;
    }
    this.holding = best;
    this.heldSince = t;
    this.send('beam.aim', { target: { x: g.physics.x(best), y: g.physics.z(best) }, entity: best, gentle });
  }

  // ---------------------------------------------------------------- planning

  /** Set up finished buildings (crate filters, recipes). */
  private configure(): boolean {
    const g = this.game;
    for (const s of SLOTS) {
      const eid = this.built(s);
      if (eid < 0) continue;
      if (s.recipe && g.production.machineInfo(eid)?.recipe !== s.recipe) {
        this.send('crafter.setRecipe', { building: eid, recipe: s.recipe });
        return true;
      }
      if (s.filter && !this.filtered.has(eid)) {
        this.filtered.add(eid);
        this.send('storage.configure', { entity: eid, filter: s.filter });
        return true;
      }
    }
    // The smelter runs on scrap for iron, or on wire while copper is short.
    const short = g.stockCount('copper') < 6 && g.stockCount('iron') >= 8;
    const want = short ? 'wire' : 'scrap_plate';
    for (const s of SLOTS) {
      const eid = s.building === 'smelter' ? this.built(s) : -1;
      if (eid < 0 || g.production.machineInfo(eid)?.accept === want) continue;
      this.send('smelter.setInput', { building: eid, item: want });
      return true;
    }
    return false;
  }
  private readonly filtered = new Set<number>();

  private built(s: Slot): number {
    const g = this.game.station.grid;
    const eid = g.buildingAt[g.index(s.x, s.y)]!;
    return eid >= 0 && this.game.sim.defOf(eid)?.id === s.building ? eid : -1;
  }

  /** The wants for the parent's current test, then the plan. */
  private wants(): string[] {
    const reg = this.game.sim.registry;
    const out: string[] = [];
    const wantBuilding = (id: string) => {
      if (!this.game.sim.isBuildingUnlocked(id)) {
        const n = reg.research.all().find((r) => r.unlocks.buildings?.includes(id));
        if (n) wantNode(n.id);
        return;
      }
      const s = SLOTS.find((x) => x.building === id && this.built(x) < 0);
      if (s) out.push(`#${s.id}`);
    };
    const wantNode = (id: string) => {
      const d = reg.research.get(id);
      const missing = d.prerequisites.find((p) => !this.game.sim.research.isUnlocked(p));
      if (missing) wantNode(missing);
      else out.push(id);
    };
    const a = this.game.parent.active();
    const c = a && reg.tests.get(a.id).condition;
    if (c?.kind === 'build') wantBuilding(c.building);
    else if (c?.kind === 'research') wantNode(c.node);
    else if (c?.kind === 'drones') out.push(`+${c.count}`);
    for (const p of PLAN) if (!out.includes(p)) out.push(p);
    return out;
  }

  /** Do the first thing on the list that is affordable; the top want's items are kept for it. */
  private act(): boolean {
    const g = this.game;
    const sim = g.sim;
    const free: Record<string, number> = {};
    for (const i of sim.registry.items.ids()) free[i] = g.stockCount(i);
    for (const [i, n] of Object.entries(g.research.remaining())) free[i] = (free[i] ?? 0) - n;
    const sites = g.construction.sites();
    for (const s of sites) for (const c of g.construction.siteDef(s).buildCost) free[c.item] = (free[c.item] ?? 0) - c.qty;
    let looked = 0;
    this.waiting = '';
    for (const want of this.wants()) {
      const w = this.resolve(want);
      if (!w) continue;
      if (w.cost.every((c) => (free[c.item] ?? 0) >= c.qty)) {
        w.run();
        return true;
      }
      if (!this.waiting) this.waiting = `${want} (${w.cost.map((c) => `${free[c.item] ?? 0}/${c.qty} ${c.item}`).join(', ')})`;
      // Keep what the better want still needs, then look a little further down.
      if (++looked <= 1) for (const c of w.cost) free[c.item] = (free[c.item] ?? 0) - c.qty;
      if (looked >= 6) return false;
    }
    return false;
  }

  /** Cost and action of a want, or null if it is done, under way or not possible yet. */
  private resolve(want: string): { cost: ItemQty[]; run: () => void } | null {
    const g = this.game;
    const sim = g.sim;
    if (want.startsWith('+')) {
      const n = Number(want.slice(1));
      if (g.drones.droneCount + g.drones.pendingOrders >= n) return null;
      return { cost: [...sim.registry.robots.get('drone').buildCost], run: () => this.send('core.buildDrone', {}) };
    }
    if (want.startsWith('#')) {
      const s = SLOTS.find((x) => x.id === want.slice(1))!;
      if (this.built(s) >= 0 || !sim.isBuildingUnlocked(s.building)) return null;
      const grid = g.station.grid;
      if (g.construction.siteAt(grid.index(s.x, s.y)) >= 0) return null;
      const def = g.buildingDef(s.building);
      const missing = s.floor.filter(([x, y]) => grid.kinds[grid.index(x, y)] === TileKind.Vacuum);
      const open = missing.filter(([x, y]) => g.construction.siteAt(grid.index(x, y)) < 0);
      if (open.length > 0) {
        const cost = new Map(def.buildCost.map((c) => [c.item, c.qty]));
        cost.set('scrap_plate', (cost.get('scrap_plate') ?? 0) + open.length * 2);
        return { cost: [...cost].map(([item, qty]) => ({ item, qty })), run: () => this.send('build.placeMany', { building: 'platform', tiles: open }) };
      }
      if (missing.length > 0) return null;
      return { cost: [...def.buildCost], run: () => this.send('build.place', { building: s.building, x: s.x, y: s.y, rotation: 0 }) };
    }
    const r = sim.research;
    if (r.active !== null || !isResearchAvailable(sim.registry.research.get(want), r)) return null;
    return { cost: [...sim.registry.research.get(want).cost], run: () => this.send('research.start', { node: want }) };
  }
}

/** Play a new game for `minutes`. The caller creates it (`newGame()` done) and disposes it. */
export function playPacing(game: Game, seed: string, minutes: number): PacingReport {
  const player = new ScriptedPlayer(game, seed);
  const end = Math.round(minutes * 60 * SIM_HZ);
  while (game.sim.tick < end) {
    player.update();
    game.sim.step();
  }
  return { timeline: [...game.progress.timeline.entries()], caught: player.caught, pieces: player.pieces, waiting: player.waiting };
}

export interface GapReport {
  /** Longest stretch without anything new (seconds) and when it began. */
  longest: number;
  longestFrom: number;
  /** Gaps over two minutes: [from, to] in seconds. */
  over: [number, number][];
  count: number;
}

/** Stretches without anything new in the first `minutes`. */
export function pacingGaps(timeline: readonly UnlockEntry[], minutes: number): GapReport {
  const end = minutes * 60;
  const times = [0, ...timeline.map((e) => e.tick / SIM_HZ).filter((t) => t < end), end];
  const r: GapReport = { longest: 0, longestFrom: 0, over: [], count: times.length - 2 };
  for (let i = 1; i < times.length; i++) {
    const gap = times[i]! - times[i - 1]!;
    if (gap > r.longest) {
      r.longest = gap;
      r.longestFrom = times[i - 1]!;
    }
    if (gap > 120) r.over.push([times[i - 1]!, times[i]!]);
  }
  return r;
}
