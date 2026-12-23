/**
 * What the cursor points at (picking) and how to describe it: shared by the hover panel and
 * the click menus. Read-only over sim state.
 */
import type { BuildingDef } from '../../content/types';
import type { Game } from '../../game/game';
import { Site } from '../../sim/construction/construction';
import { Drone, type DroneTask } from '../../sim/drones/drone';
import { Battery, Building, Position } from '../../sim/ecs/components';
import { exists, hasComponent, store } from '../../sim/ecs/world';
import { NO_BUILDING, TileKind } from '../../sim/grid/tileGrid';
import { capOf, count, getBox, itemIds, total, type BoxKind, type ItemBox } from '../../sim/inventory/inventory';
import { pileAt } from '../../sim/logistics/piles';
import { POWER_PRIORITY_LABELS, usesPower } from '../../sim/power/powerGrid';
import type { MachineInfo } from '../../sim/production/production';
import { SHORT_NAMES } from './dom';
import { sourceRateRow } from '../stats/statModel';
import { MACHINE_STATUS, statusLabel } from './machineModel';

export type Pick =
  | { kind: 'core'; eid: number }
  | { kind: 'building'; eid: number }
  | { kind: 'site'; eid: number }
  | { kind: 'pile'; eid: number }
  | { kind: 'drone'; eid: number }
  /** A bare platform tile (T111); `eid` is the tile index, not an entity. */
  | { kind: 'platform'; eid: number };

/** Drone within this many tiles of the cursor wins over what's on the tile. */
const DRONE_PICK = 0.45;

export function pickAt(game: Game, x: number, z: number, dronePoses: ReadonlyMap<number, { x: number; z: number }>): Pick | null {
  let best = -1;
  let bestD = DRONE_PICK;
  for (const [eid, p] of dronePoses) {
    const d = Math.hypot(p.x - x, p.z - z);
    if (d < bestD) {
      bestD = d;
      best = eid;
    }
  }
  if (best >= 0) return { kind: 'drone', eid: best };
  const st = game.station;
  const grid = st.grid;
  const tx = st.worldToTileX(x);
  const ty = st.worldToTileY(z);
  if (!grid.inBounds(tx, ty)) return null;
  const i = grid.index(tx, ty);
  const b = grid.buildingAt[i]!;
  if (b !== NO_BUILDING) return b === game.coreEid ? { kind: 'core', eid: b } : { kind: 'building', eid: b };
  const site = game.construction.siteAt(i);
  if (site >= 0) return { kind: 'site', eid: site };
  const pile = pileAt(game.sim, i);
  if (pile >= 0) return { kind: 'pile', eid: pile };
  if (grid.kinds[i] === TileKind.Floor) return { kind: 'platform', eid: i };
  return null;
}

export function pickValid(game: Game, p: Pick | null): boolean {
  if (p?.kind === 'platform') {
    const g = game.station.grid;
    return p.eid >= 0 && p.eid < g.size && g.kinds[p.eid] === TileKind.Floor && g.buildingAt[p.eid] === NO_BUILDING;
  }
  if (!p || !exists(game.sim.world, p.eid)) return false;
  const w = game.sim.world;
  if (p.kind === 'site') return hasComponent(w, p.eid, Site);
  if (p.kind === 'drone') return hasComponent(w, p.eid, Drone);
  if (p.kind === 'building' || p.kind === 'core') return hasComponent(w, p.eid, Building);
  return !!getBox(w, p.eid, 'output');
}

export function itemName(game: Game, item: string): string {
  return SHORT_NAMES[item] ?? game.sim.registry.items.tryGet(item)?.name.toLowerCase() ?? item;
}

export function pickTitle(game: Game, p: Pick): string {
  const w = game.sim.world;
  switch (p.kind) {
    case 'core':
      return 'CORE';
    case 'building':
      return game.sim.registry.buildings.at(store(w, Building).def[p.eid]!).name.toUpperCase();
    case 'site':
      return `BLUEPRINT · ${game.construction.siteDef(p.eid).name.toUpperCase()}`;
    case 'pile':
      return 'ITEM PILE';
    case 'drone':
      return `DRONE ${p.eid}`;
    case 'platform':
      return 'PLATFORM';
  }
}

/** Base-tier items: always listed in stores (even at 0). Anything else only when held or needed. */
export const BASE_ITEMS = ['scrap_plate', 'gear', 'wire', 'circuit', 'data_core'];

export type StatusIconKind = 'powered' | 'unpowered' | 'charging' | 'waiting' | 'building' | 'marked' | 'collecting' | 'idle' | 'ok' | 'battery' | 'paused' | 'fire' | 'air';
export type Tone = 'good' | 'bad' | 'warn' | 'info';

/** The one-icon status shown in the hover label. `item` shows an item icon instead. */
export interface PickStatus {
  icon: StatusIconKind | { item: string };
  tone: Tone;
  label: string;
}

export type DetailRow =
  | { kind: 'text'; label: string; value: string; tone?: Tone }
  /** `box`: the building box the stack sits in, when the player may discard it ('inventory.discard'). */
  | { kind: 'item'; item: string; count: number; cap?: number; box?: BoxKind };

export interface DetailSection {
  title: string;
  rows: DetailRow[];
}

const POWER_TEXT: Record<string, [string, Tone]> = {
  powered: ['powered', 'good'],
  unpowered: ['no power: network overloaded', 'bad'],
  disconnected: ['no power: out of range', 'bad'],
};

/**
 * Buildings that draw power and so can be shed in a brownout: they get the power priority
 * control (T99). Generators and batteries draw nothing.
 */
export function isPowerConsumer(def: BuildingDef): boolean {
  return def.powerUse > 0 || def.tags.includes('charger') || def.behaviours.includes('tractor_beam');
}

/**
 * Why a building has no power, as panel text: a surge-tripped generator, shed by a brownout
 * (with its priority), or the plain status. null when there is nothing to say.
 */
export function powerText(game: Game, eid: number, def: BuildingDef): [string, Tone] | null {
  if (game.power.isOutage(eid)) return ['offline: power surge', 'bad'];
  const st = game.power.status(eid);
  if (st === 'unpowered' && game.power.networkOf(eid)?.brownout && isPowerConsumer(def))
    return [`shed: brownout (${POWER_PRIORITY_LABELS[game.power.priority(eid)]} priority)`, 'bad'];
  return POWER_TEXT[st] ?? null;
}

function buildingDefOf(game: Game, eid: number) {
  return game.sim.registry.buildings.at(store(game.sim.world, Building).def[eid]!);
}

/** Power figure for the panel: whole watts, one decimal below 10 (base draws are fractional). */
function watts(w: number): string {
  return w >= 10 ? Math.round(w).toLocaleString('en-US') : String(Math.round(w * 10) / 10);
}

function batteryPct(game: Game, eid: number): number {
  const bat = store(game.sim.world, Battery);
  const cap = bat.capacity[eid] ?? 0;
  return cap > 0 ? Math.round((100 * bat.charge[eid]!) / cap) : 0;
}

/** A building's condition as a whole percentage; under 100 until it is fully repaired. */
export function conditionPct(game: Game, eid: number): number {
  return Math.floor(game.fire.condition(eid) * 100);
}

function makesO2(def: BuildingDef): boolean {
  return (def.o2Supply ?? 0) > 0;
}

function inSealedRoom(game: Game, eid: number): boolean {
  const fp = game.station.grid.getBuilding(eid);
  const room = fp && game.station.rooms.roomAt(game.station.grid.index(fp.x, fp.y));
  return !!room && !room.exposed;
}

/** Room O₂ as a share of normal air, at most 100. */
function roomO2Pct(game: Game, eid: number): number {
  return Math.min(100, Math.round((game.fire.o2At(eid) / 0.21) * 100));
}

/** Minimal status for the hover label: the single most important thing. */
export function pickStatus(game: Game, p: Pick): PickStatus {
  const w = game.sim.world;
  if (p.kind === 'core' || p.kind === 'building') {
    const def = buildingDefOf(game, p.eid);
    if (game.construction.isBuildingMarked(p.eid)) return { icon: 'marked', tone: 'bad', label: 'marked for deconstruction' };
    const mi = p.kind === 'building' ? game.production.machineInfo(p.eid) : undefined;
    if (game.fire.isBurning(p.eid)) return { icon: 'fire', tone: 'bad', label: `on fire: condition ${conditionPct(game, p.eid)}%` };
    if (game.fire.isDead(p.eid)) return { icon: 'fire', tone: 'bad', label: 'burnt out: needs repair' };
    if (def.placement?.requiresOpenSky && game.power.noSky(p.eid, def)) return { icon: 'unpowered', tone: 'bad', label: 'no sky' };
    const st = usesPower(def) ? game.power.status(p.eid) : 'none';
    if (usesPower(def) && game.power.isOutage(p.eid)) return { icon: 'unpowered', tone: 'bad', label: 'surge: offline' };
    if (st === 'unpowered' || st === 'disconnected') return { icon: 'unpowered', tone: 'bad', label: st === 'unpowered' && game.power.networkOf(p.eid)?.brownout ? 'shed: brownout' : POWER_TEXT[st]![0] };
    if (def.tags.includes('charger')) {
      const u = game.drones.chargerUse(p.eid);
      if (u.charging > 0) return { icon: 'charging', tone: 'good', label: `charging ${u.charging}/${u.slots}` };
    }
    if (mi) return machineStatus(game, mi);
    if (def.behaviours.includes('tractor_beam') && p.kind === 'building')
      return game.collectorPowered(p.eid) ? { icon: 'collecting', tone: 'info', label: 'collecting' } : { icon: 'idle', tone: 'warn', label: 'idle' };
    const storage = getBox(w, p.eid, 'storage');
    if (storage) {
      // What is actually inside (not the filter): the most-held item and the crate's fill.
      const top = storageHeld(storage)[0];
      return top ? { icon: { item: top }, tone: 'info', label: `${total(storage.items)}/${storage.capacity ?? 0}` } : { icon: 'idle', tone: 'info', label: 'empty' };
    }
    if (makesO2(def) && p.kind === 'building') return inSealedRoom(game, p.eid) ? { icon: 'air', tone: 'good', label: `making O₂ · room ${roomO2Pct(game, p.eid)}%` } : { icon: 'air', tone: 'bad', label: 'room is open to space' };
    if (st === 'powered') return { icon: 'powered', tone: 'good', label: 'powered' };
    return { icon: 'ok', tone: 'info', label: '' };
  }
  if (p.kind === 'site')
    return SITE_SUMMARY[game.drones.siteStatus(p.eid)];
  if (p.kind === 'platform') {
    if (game.construction.isTileMarked(p.eid)) return { icon: 'marked', tone: 'bad', label: 'marked for deconstruction' };
    return { icon: 'ok', tone: 'info', label: game.construction.isStartTile(p.eid) ? 'starting station' : '' };
  }
  if (p.kind === 'pile') {
    const out = getBox(w, p.eid, 'output');
    const top = out ? itemIds(out.items).sort((a, b) => count(out, b) - count(out, a))[0] : undefined;
    return top ? { icon: { item: top }, tone: 'info', label: '' } : { icon: 'idle', tone: 'info', label: 'empty' };
  }
  const pct = batteryPct(game, p.eid);
  const m = store(w, Drone).mind[p.eid];
  if (m?.task?.kind === 'recharge' && m.task.phase === 'charge') return { icon: 'charging', tone: 'good', label: `charging ${pct}%` };
  if (pct < 25) return { icon: 'battery', tone: 'bad', label: `battery ${pct}%` };
  if (m?.carry) return { icon: { item: m.carry.item }, tone: 'info', label: `${m.carry.qty}` };
  return m?.task ? { icon: 'building', tone: 'info', label: describeTask(game, m.task) } : { icon: 'idle', tone: 'info', label: 'idle' };
}

/** Hover summary for a machine (T104-T106): its status; while working, what it makes and how far. */
function machineStatus(game: Game, mi: MachineInfo): PickStatus {
  const st = MACHINE_STATUS[mi.status];
  if (mi.status === 'working') {
    if (mi.kind === 'generator') return { icon: 'powered', tone: 'good', label: 'running' };
    const item = mi.kind === 'smelter' || mi.kind === 'recycler' ? mi.current : mi.recipe ? (game.sim.registry.recipes.tryGet(mi.recipe)?.outputs[0]?.item ?? null) : null;
    return { icon: item ? { item } : 'building', tone: 'good', label: `${Math.round(mi.progress * 100)}%` };
  }
  const icon: StatusIconKind = mi.status === 'noAir' ? 'air' : mi.status === 'unpowered' ? 'unpowered' : mi.status === 'off' ? 'idle' : 'waiting';
  return { icon, tone: st.tone, label: statusLabel(game, mi) };
}

/** Hover summary per blueprint status (see DroneSystem.siteStatus). */
const SITE_SUMMARY = {
  building: { icon: 'building', tone: 'info', label: 'building' },
  waitingMaterials: { icon: 'waiting', tone: 'warn', label: 'waiting for materials' },
  waitingConnection: { icon: 'waiting', tone: 'warn', label: 'waiting for a path' },
  unreachable: { icon: 'waiting', tone: 'bad', label: 'unreachable: no drone can get there' },
  paused: { icon: 'paused', tone: 'warn', label: 'paused' },
} as const;

function baseOrder(i: string): number {
  const k = BASE_ITEMS.indexOf(i);
  return k < 0 ? 99 : k;
}

/** Item rows worth listing: base items always (if `withBase`), others when held (or wanted, for inputs). */
function itemRows(game: Game, box: ItemBox, withBase: boolean, capOnly = false, discard?: BoxKind): DetailRow[] {
  const ids = new Set<string>();
  if (withBase) for (const i of BASE_ITEMS) if (game.sim.registry.items.has(i)) ids.add(i);
  for (const i of itemIds(box.items)) if (count(box, i) > 0) ids.add(i);
  if (capOnly && box.caps) for (const [i, c] of Object.entries(box.caps)) if (i !== '*' && c > 0) ids.add(i);
  return [...ids]
    .sort((a, b) => baseOrder(a) - baseOrder(b) || a.localeCompare(b))
    .map((item) => {
      const cap = capOf(box, item);
      const n = count(box, item);
      const row: DetailRow = { kind: 'item', item, count: n, cap: Number.isFinite(cap) ? cap : undefined };
      if (discard && n > 0) row.box = discard;
      return row;
    });
}

/** Storage: the item types actually inside, most-held first (ignores the filter). */
export function storageHeld(box: ItemBox): string[] {
  return itemIds(box.items)
    .filter((i) => count(box, i) > 0)
    .sort((a, b) => count(box, b) - count(box, a) || a.localeCompare(b));
}

/** Detailed, sectioned description for the click panel. Read-only. */
export function pickDetails(game: Game, p: Pick): DetailSection[] {
  const w = game.sim.world;
  const out: DetailSection[] = [];
  const status: DetailRow[] = [];
  if (p.kind === 'core' || p.kind === 'building') {
    const def = buildingDefOf(game, p.eid);
    if (game.construction.isBuildingMarked(p.eid)) status.push({ kind: 'text', label: 'order', value: 'marked for deconstruction', tone: 'bad' });
    if (def.placement?.requiresOpenSky && game.power.noSky(p.eid, def))
      status.push({ kind: 'text', label: 'sky', value: 'walled in: no power until it sees open sky', tone: 'bad' });
    if (usesPower(def)) {
      const pt = powerText(game, p.eid, def);
      if (pt) status.push({ kind: 'text', label: 'power', value: pt[0], tone: pt[1] });
      // Buildings hold no energy (T91): show this building's draw; only the Core / Batteries store.
      const draw = game.power.draw(p.eid);
      if (draw > 0) status.push({ kind: 'text', label: 'draw', value: `${watts(draw)} W` });
      const cap = game.power.batteryCapacity(p.eid);
      if (cap > 0) status.push({ kind: 'text', label: 'stored', value: `${watts(game.power.batteryCharge(p.eid))} / ${watts(cap)} W` });
      const net = game.power.networkOf(p.eid);
      if (net) {
        const stored = net.batteryCapacity > 0 ? ` · ${watts(net.batteryCharge)} W stored` : '';
        status.push({ kind: 'text', label: 'grid', value: `${watts(net.demand)} / ${watts(net.generation)} W used${stored}`, tone: net.brownout ? 'bad' : undefined });
      }
    }
    const condition = conditionPct(game, p.eid);
    if (game.fire.isBurning(p.eid)) status.push({ kind: 'text', label: 'fire', value: 'burning: stopped until it is out', tone: 'bad' });
    else if (game.fire.isDead(p.eid)) status.push({ kind: 'text', label: 'fire', value: 'burnt out: stopped until drones repair it', tone: 'bad' });
    if (condition < 100) status.push({ kind: 'text', label: 'condition', value: `${condition}%`, tone: condition < 50 ? 'bad' : 'warn' });
    if (makesO2(def) && p.kind === 'building') {
      const sealed = inSealedRoom(game, p.eid);
      const on = sealed && game.power.isPowered(p.eid);
      status.push({ kind: 'text', label: 'oxygen', value: on ? 'filling this room' : sealed ? 'stopped: no power' : 'stopped: the room is open to space', tone: on ? 'good' : 'bad' });
      if (sealed) status.push({ kind: 'text', label: 'room O₂', value: `${roomO2Pct(game, p.eid)}%` });
    }
    if (def.tags.includes('charger')) {
      const u = game.drones.chargerUse(p.eid);
      status.push({ kind: 'text', label: 'charging', value: `${u.charging}/${u.slots}${u.queued ? ` (+${u.queued} waiting)` : ''}`, tone: u.charging > 0 ? 'good' : undefined });
    }
    if (def.behaviours.includes('tractor_beam') && p.kind === 'building')
      status.push(game.collectorPowered(p.eid) ? { kind: 'text', label: 'beam', value: 'collecting debris', tone: 'good' } : { kind: 'text', label: 'beam', value: 'idle: no power', tone: 'warn' });
    const rate = sourceRateRow(game, p.eid);
    if (rate) status.push(rate);
    if (status.length) out.push({ title: 'Status', rows: status });

    const output = getBox(w, p.eid, 'output');
    if (output && output.capacity !== undefined && p.kind === 'building') {
      // A collector's hold: a small mixed store, emptied by drones.
      const held = total(output.items);
      const rows = itemRows(game, output, false, false, 'output');
      rows.unshift({ kind: 'text', label: 'holding', value: `${held}/${output.capacity}`, tone: held >= output.capacity ? 'warn' : undefined });
      if (held >= output.capacity) rows.push({ kind: 'text', label: 'full', value: 'stopped pulling until drones empty it', tone: 'warn' });
      out.push({ title: 'Hold', rows });
    } else if (output) out.push({ title: p.kind === 'core' ? 'Stores' : 'Output', rows: itemRows(game, output, p.kind === 'core', false, 'output') });
    const input = getBox(w, p.eid, 'input');
    // The Core's input also carries research deliveries (shown only in the tech tree): list it only
    // for drone orders.
    if (input && (p.kind !== 'core' || game.drones.pendingOrders > 0)) {
      // A building's input can be cleared; the Core's (drone orders) cannot.
      const rows = itemRows(game, input, false, true, p.kind === 'building' ? 'input' : undefined);
      if (p.kind === 'core' && game.drones.pendingOrders > 0)
        rows.unshift({ kind: 'text', label: 'fabricating', value: `${game.drones.pendingOrders} drone${game.drones.pendingOrders > 1 ? 's' : ''} queued` });
      if (rows.length) out.push({ title: 'Input', rows });
    }
    const storage = getBox(w, p.eid, 'storage');
    if (storage) {
      // Contents as they are (each held item against capacity): a crate holding scrap but filtered
      // to circuits shows scrap, not circuits. The filter shows on the filter buttons (T88).
      const cap = storage.capacity ?? 0;
      const held = storageHeld(storage);
      const rows: DetailRow[] = held.length
        ? held.map((item): DetailRow => ({ kind: 'item', item, count: count(storage, item), cap, box: 'storage' }))
        : [{ kind: 'text', label: 'holds', value: `nothing (room for ${cap})` }];
      out.push({ title: 'Storage', rows });
    }
  } else if (p.kind === 'site') {
    const st = game.drones.siteStatus(p.eid);
    const prog = store(w, Site).progress[p.eid]! / game.construction.buildTime(p.eid);
    out.push({
      title: 'Status',
      rows: [
        st === 'building'
          ? { kind: 'text', label: 'progress', value: `${Math.round(prog * 100)}%`, tone: 'good' }
          : { kind: 'text', label: 'state', value: SITE_SUMMARY[st].label, tone: SITE_SUMMARY[st].tone },
      ],
    });
    const input = getBox(w, p.eid, 'input');
    const def = game.construction.siteDef(p.eid);
    if (input) out.push({ title: 'Materials', rows: def.buildCost.map((c) => ({ kind: 'item', item: c.item, count: count(input, c.item), cap: capOf(input, c.item) })) });
  } else if (p.kind === 'pile') {
    const box = getBox(w, p.eid, 'output');
    out.push({ title: 'Contents', rows: box ? itemRows(game, box, false) : [] });
  } else if (p.kind === 'platform') {
    const c = game.construction;
    const rows: DetailRow[] = [];
    if (c.isTileMarked(p.eid)) rows.push({ kind: 'text', label: 'order', value: 'marked for deconstruction', tone: 'bad' });
    const why = c.platformRemovable(p.eid);
    if (why) rows.push({ kind: 'text', label: 'permanent', value: why, tone: 'info' });
    const room = game.station.rooms.roomAt(p.eid);
    rows.push({ kind: 'text', label: 'air', value: !room || room.exposed ? 'open to space' : 'sealed room' });
    out.push({ title: 'Status', rows });
  } else {
    const m = store(w, Drone).mind[p.eid];
    const pct = batteryPct(game, p.eid);
    out.push({
      title: 'Status',
      rows: [
        { kind: 'text', label: 'battery', value: `${pct}%`, tone: pct < 25 ? 'bad' : undefined },
        { kind: 'text', label: 'task', value: describeTask(game, m?.task ?? null) },
      ],
    });
    if (m?.carry) out.push({ title: 'Carrying', rows: [{ kind: 'item', item: m.carry.item, count: m.carry.qty }] });
  }
  return out;
}

function describeTask(game: Game, t: DroneTask | null): string {
  if (!t) return 'idle';
  switch (t.kind) {
    case 'recharge':
      return `recharge (${t.phase})`;
    case 'repair':
      return `repair hull (${t.phase})`;
    case 'mend':
      return `repair ${buildingDefOf(game, t.building).name.toLowerCase()} (${t.phase})`;
    case 'douse':
      return `put out fire (${t.phase})`;
    case 'build':
      return `build ${game.construction.siteDef(t.site).name.toLowerCase()} (${t.phase})`;
    case 'deconstruct':
      return `deconstruct (${t.phase})`;
    case 'haul': {
      const j = game.logistics.get(t.job);
      return j ? `haul ${j.qty} ${itemName(game, j.item)} → ${j.kind} (${j.stage})` : 'haul';
    }
  }
}

/** Tile footprint of a pick (for the hover / selection outline), or null for drones. */
export function pickFootprint(game: Game, p: Pick): { x: number; y: number; w: number; h: number } | null {
  if (p.kind === 'drone') return null;
  if (p.kind === 'platform') {
    const g = game.station.grid;
    return { x: g.xOf(p.eid), y: g.yOf(p.eid), w: 1, h: 1 };
  }
  if (p.kind === 'site') return game.construction.siteFootprint(p.eid);
  if (p.kind === 'pile') {
    const pos = store(game.sim.world, Position);
    return { x: game.station.worldToTileX(pos.x[p.eid]!), y: game.station.worldToTileY(pos.y[p.eid]!), w: 1, h: 1 };
  }
  const fp = game.station.grid.getBuilding(p.eid);
  return fp ? { x: fp.x, y: fp.y, w: fp.w, h: fp.h } : null;
}

export interface DroneBreakdown {
  total: number;
  /** Has a task other than recharging. */
  working: number;
  idle: number;
  /** Heading to / sitting on a charger. */
  charging: number;
  /** Battery under the low threshold (overlaps the others). */
  lowBattery: number;
}

/** Drone counts for the top-bar drone counter. */
export function droneBreakdown(game: Game): DroneBreakdown {
  const w = game.sim.world;
  const dr = store(w, Drone);
  const bat = store(w, Battery);
  const low = game.drones.tuning.lowBattery;
  const out: DroneBreakdown = { total: 0, working: 0, idle: 0, charging: 0, lowBattery: 0 };
  for (const eid of game.drones.drones()) {
    out.total++;
    const task = dr.mind[eid]?.task;
    if (!task) out.idle++;
    else if (task.kind === 'recharge') out.charging++;
    else out.working++;
    const cap = bat.capacity[eid] ?? 0;
    if (cap > 0 && bat.charge[eid]! / cap < low) out.lowBattery++;
  }
  return out;
}
