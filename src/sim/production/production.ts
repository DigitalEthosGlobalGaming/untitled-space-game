/**
 * Production machines (T104–T106): smelters, fabricators (crafters) and combustion generators.
 * Each is a building with a behaviour module ('smelter', 'crafter', 'combustion_generator') that
 * attaches a `Machine` component (its state, saved with the ECS) and two inventory boxes:
 *
 * - **input**: a logistics request. Its caps are refreshed every tick from the machine's setting
 *   (smelter: the accepted item, or every smeltable item; crafter: the recipe inputs × batches;
 *   generator: fuel). Drones deliver into it.
 * - **output**: offered to logistics (crates, else the Core) with a total `capacity`; a full
 *   output stops the machine.
 *
 * Smelter: works one unit at a time, `smeltTime / speed` seconds, while powered and the output has
 * room; the unit leaves the input when it finishes and rolls its item's `smeltsInto` yields with
 * the sim RNG. Crafter: runs its recipe while every input is present, powered and with room;
 * inputs are consumed when the craft completes (so deconstructing loses nothing). Both burn room
 * O₂ at the def's `o2Use` while working (through the atmosphere).
 *
 * Combustion generator: burns one fuel unit at a time (`fuel` seconds of full output), slower at
 * part load (`idleBurn` floor). It needs room O₂ (`minO2`) and burns it (`o2Use` × load). Without
 * fuel or air its supply is capped at 0. Run overloaded or low on O₂, it may catch fire (seeded
 * RNG, `fireChancePerMin`): no output for `fireSeconds`, the fuel burning is lost, the fire burns
 * room O₂.
 *
 * Recycler (T109): the player picks one item; its input requests it from logistics at its own
 * priority (default 0, the lowest request, so it pulls from every output and crate). Each unit is
 * consumed over `processTime / speed` seconds while powered and yields `scrapQty` of the tuning's
 * `recyclerOutput` at `scrapChance` (sim RNG). The scrap goes to its output for drones to haul.
 *
 * Commands: 'smelter.setInput', 'crafter.setRecipe', 'generator.setFuel', 'recycler.setItem',
 * 'recycler.setPriority'. UI reads
 * `machineInfo`, `smeltInfo`, `recipesFor`, `fuelItems`.
 */
import { pow } from '../../core/dmath';
import type { BehaviourRegistry } from '../../content/behaviours';
import { isSmeltable, rollRecipeOutputs, rollSmelt } from '../../content/loot';
import type { ContentRegistry } from '../../content/registry';
import type { BuildingDef, ChanceYield, ItemQty, RecipeDef } from '../../content/types';
import { defineComponent, field } from '../ecs/component';
import { Building, Position } from '../ecs/components';
import { SystemOrder, type SimContext } from '../ecs/system';
import { addComponent, exists, hasComponent, queryEntities, store } from '../ecs/world';
import { NO_ROOM } from '../grid/rooms';
import {
  bump,
  getBox,
  itemIds,
  makeBox,
  MAX_STORAGE_PRIORITY,
  MIN_STORAGE_PRIORITY,
  OUTPUT_PRIORITY,
  setBox,
  STORAGE_FILTER_NONE,
  total,
  type ItemBox,
  type ItemCounts,
} from '../inventory/inventory';
import type { Logistics } from '../logistics/logistics';
import type { PowerGrid } from '../power/powerGrid';
import type { Station } from '../station/station';
import type { Sim } from '../world';

declare module '../../core/events' {
  interface SimEventMap {
    /** A smelter finished one unit of `item`; `outputs` = what the chances gave (may be empty). */
    'smelter.smelted': { eid: number; item: string; outputs: ItemQty[]; x: number; z: number };
    /** A fabricator finished one craft of `recipe`. */
    'crafter.crafted': { eid: number; recipe: string; outputs: ItemQty[]; x: number; z: number };
    /** A combustion generator caught fire (`cause`: run overloaded, or starved of O₂). */
    'generator.fire': { eid: number; x: number; z: number; cause: 'overload' | 'lowO2'; seconds: number };
    /** A combustion generator took one unit of fuel `item` from its input to burn. */
    'generator.burned': { eid: number; item: string };
    /** The fire went out; the generator can run again. */
    'generator.fireOut': { eid: number; x: number; z: number };
    /** A recycler consumed one `item`; `outputs` = the scrap it gave (may be empty). */
    'recycler.recycled': { eid: number; item: string; outputs: ItemQty[]; x: number; z: number };
    /** A machine's status changed (see MachineStatus). */
    'machine.status': { eid: number; status: MachineStatus; prev: MachineStatus };
  }
}

declare module '../../net/commands' {
  interface CommandPayloads {
    /** Which item a smelter takes: an item id, null = any smeltable item, 'none' = nothing. */
    'smelter.setInput': { building: number; item: string | null };
    /** A fabricator's recipe (null = none). Inputs already delivered move to its output. */
    'crafter.setRecipe': { building: number; recipe: string | null };
    /** Which fuel a combustion generator takes: an item id, null = any fuel, 'none' = nothing. */
    'generator.setFuel': { building: number; item: string | null };
    /** Which item a recycler consumes: an item id, or 'none' = nothing. Delivered items of another type move to its output. */
    'recycler.setItem': { building: number; item: string };
    /** A recycler's request priority (0..10, higher wins). */
    'recycler.setPriority': { building: number; priority: number };
  }
}

export type MachineKind = 'smelter' | 'crafter' | 'generator' | 'recycler';

/**
 * - `working`: running this tick.
 * - `noInput`: nothing (smelter) / not every recipe input (crafter) in the input box.
 * - `noRecipe`: a fabricator with no recipe set.
 * - `noFuel`: a generator with nothing to burn.
 * - `noAir`: a generator in a room without enough O₂ (or outside).
 * - `onFire`: a generator burning; no output until it goes out.
 * - `unpowered`: its network didn't serve its draw last tick.
 * - `outputFull`: the output box is at capacity (drones haul it away).
 * - `off`: input set to 'none'.
 */
export type MachineStatus = 'working' | 'noInput' | 'noRecipe' | 'noFuel' | 'noAir' | 'onFire' | 'unpowered' | 'outputFull' | 'off';

export interface MachineState {
  kind: MachineKind;
  /** Smelter: accepted input; generator: accepted fuel; recycler: its item. Item id, null = any, 'none' = nothing. */
  accept: string | null;
  /** Crafter: recipe id (null = none). */
  recipe: string | null;
  /** Smelter / recycler: item being worked; crafter: recipe being crafted; generator: fuel burning. */
  current: string | null;
  /** Seconds of work done on `current` (smelter, crafter). */
  progress: number;
  /** Generator: seconds of full-load burn left. */
  burn: number;
  /** Generator: tick the fire goes out (-1 = not burning). */
  fireUntil: number;
  status: MachineStatus;
}

export const Machine = defineComponent('Machine', { state: field.object<MachineState>() });

export interface ProductionTuning {
  /** Logistics priority of machine input requests (0..10). */
  inputPriority: number;
  /** Input a new smelter accepts (item id, null = any smeltable, 'none'). */
  defaultSmelterInput: string | null;
  /** Fuel a new combustion generator accepts (item id, null = any fuel, 'none'). */
  defaultGeneratorFuel: string | null;
  /** Item a new recycler consumes (item id or 'none'). */
  defaultRecyclerItem: string;
  /** Request priority (0..10) of a new recycler's input. */
  recyclerPriority: number;
  /** Item a recycler yields (can't be picked as its input). */
  recyclerOutput: string;
  /** Stock (Core, crates, outputs) that smelters and fabricators leave alone, so building never starves. */
  stockReserve: Readonly<Record<string, number>>;
}

export interface ProductionOptions {
  sim: Sim;
  station: () => Station;
  power: PowerGrid;
  logistics: Logistics;
  tuning: ProductionTuning;
}

/** What smelting one unit of an item gives (UI: shown when an item is inspected). */
export interface SmeltInfo {
  item: string;
  smeltable: boolean;
  /** Seconds per unit at speed 1. */
  time: number;
  /** Each yield rolls independently: `chance`, then a quantity in [min, max]. */
  yields: ChanceYield[];
  /** Expected units of each output per unit smelted (chance × mean quantity). */
  expected: ItemQty[];
}

export interface MachineInfo {
  eid: number;
  kind: MachineKind;
  status: MachineStatus;
  /** Smelter / crafter: its draw was served last tick. Generator: producing power this tick. */
  powered: boolean;
  /** Smelter input / generator fuel / recycler item setting (item id, null = any, 'none'). */
  accept: string | null;
  /** Recycler: its input request priority (0..10). */
  priority?: number;
  /** Crafter recipe (null = none). */
  recipe: string | null;
  /** Item being smelted, recipe being crafted, or fuel burning (null = none). */
  current: string | null;
  /** 0..1 through the current unit / craft (generator: burn left of the current fuel unit, 1 = fresh). */
  progress: number;
  /** Seconds the current unit / craft takes at the machine's speed (generator: full-load seconds per fuel unit; 0 if none). */
  duration: number;
  /** Crafter: recipe inputs still short for the next craft. Empty otherwise. */
  missing: ItemQty[];
  input: ItemCounts;
  output: ItemCounts;
  /** Output box capacity. */
  outputCapacity: number;
  /** Generator: seconds of full-load burn left; fire; room O₂ pressure at the generator. */
  burnLeft?: number;
  onFire?: boolean;
  fireSecondsLeft?: number;
  o2?: number;
}

const KIND_BY_BEHAVIOUR: Record<string, MachineKind> = { smelter: 'smelter', crafter: 'crafter', combustion_generator: 'generator', recycler: 'recycler' };

/** Smelt data for an item (from its `smeltsInto` / `smeltTime`), or undefined if unknown. */
export function smeltInfo(registry: ContentRegistry, item: string): SmeltInfo | undefined {
  const def = registry.items.tryGet(item);
  if (!def) return undefined;
  const yields = (def.smeltsInto ?? []).map((y) => ({ ...y }));
  const expected = new Map<string, number>();
  for (const y of yields) expected.set(y.item, (expected.get(y.item) ?? 0) + y.chance * ((y.min + y.max) / 2));
  return {
    item,
    smeltable: isSmeltable(def),
    time: def.smeltTime ?? 2,
    yields,
    expected: [...expected].map(([i, qty]) => ({ item: i, qty })),
  };
}

export class Production {
  readonly tuning: ProductionTuning;
  private readonly sim: Sim;
  private readonly station: () => Station;
  private readonly power: PowerGrid;
  private readonly logistics: Logistics;
  /** Atmosphere emitter ids this module set last tick (eids), to clear stale ones. */
  private emitters = new Set<number>();

  constructor(o: ProductionOptions) {
    this.sim = o.sim;
    this.station = o.station;
    this.power = o.power;
    this.logistics = o.logistics;
    this.tuning = o.tuning;
  }

  /** Swap the placeholder 'smelter', 'crafter', 'combustion_generator' and 'recycler' behaviours for real ones. */
  static defineBehaviours(reg: BehaviourRegistry, get: () => Production): void {
    for (const [id, kind] of Object.entries(KIND_BY_BEHAVIOUR)) {
      reg.define(id, () => ({ id, components: [Machine], attach: (_ctx, eid) => get().attach(eid, kind) }), { replace: true });
    }
  }

  /** Install the system and commands. */
  register(): void {
    this.sim.systems.add({ id: 'production', order: SystemOrder.production + 10, update: (ctx) => this.update(ctx) });
    const c = this.sim.commands;
    c.register('smelter.setInput', (d) => this.setAccept(d.building, 'smelter', d.item));
    c.register('generator.setFuel', (d) => this.setAccept(d.building, 'generator', d.item));
    c.register('crafter.setRecipe', (d) => this.setRecipe(d.building, d.recipe));
    c.register('recycler.setItem', (d) => this.setRecyclerItem(d.building, d.item));
    c.register('recycler.setPriority', (d) => this.setRecyclerPriority(d.building, d.priority));
  }

  /** Behaviour attach: Machine state + input/output boxes. */
  attach(eid: number, kind: MachineKind): void {
    const w = this.sim.world;
    const accept =
      kind === 'smelter'
        ? this.tuning.defaultSmelterInput
        : kind === 'generator'
          ? this.tuning.defaultGeneratorFuel
          : kind === 'recycler'
            ? this.tuning.defaultRecyclerItem
            : null;
    addComponent(w, eid, Machine, {
      state: { kind, accept, recipe: null, current: null, progress: 0, burn: 0, fireUntil: -1, status: kind === 'crafter' ? 'noRecipe' : 'noInput' },
    });
    const priority = kind === 'recycler' ? this.clampPriority(this.tuning.recyclerPriority) : this.tuning.inputPriority;
    setBox(w, eid, 'input', makeBox({ caps: {}, priority }));
    if (kind !== 'generator') {
      const def = this.sim.defOf(eid) as BuildingDef;
      setBox(w, eid, 'output', makeBox({ capacity: this.outputCapacity(def), priority: OUTPUT_PRIORITY }));
    }
  }

  // ------------------------------------------------------------------ queries

  /** Machine entities (sorted). */
  machines(): Uint32Array {
    return queryEntities(this.sim.world, [Machine, Building]);
  }

  state(eid: number): MachineState | undefined {
    if (!exists(this.sim.world, eid) || !hasComponent(this.sim.world, eid, Machine)) return undefined;
    return store(this.sim.world, Machine).state[eid];
  }

  smeltInfo(item: string): SmeltInfo | undefined {
    return smeltInfo(this.sim.registry, item);
  }

  /** Every smeltable item id (sorted). */
  smeltableItems(): string[] {
    return this.sim.registry.items
      .all()
      .filter(isSmeltable)
      .map((d) => d.id)
      .sort();
  }

  /** Items a recycler can be set to: every item but its output (sorted by id). */
  recyclableItems(): string[] {
    return this.sim.registry.items
      .all()
      .map((d) => d.id)
      .filter((i) => i !== this.tuning.recyclerOutput)
      .sort();
  }

  /** Fuel items and their burn seconds (sorted by id). */
  fuelItems(): { item: string; seconds: number }[] {
    return this.sim.registry.items
      .all()
      .filter((d) => (d.fuel ?? 0) > 0)
      .map((d) => ({ item: d.id, seconds: d.fuel! }))
      .sort((a, b) => (a.item < b.item ? -1 : 1));
  }

  /** Recipes a crafter building can run, with whether research has unlocked each. */
  recipesFor(eid: number): { recipe: RecipeDef; unlocked: boolean }[] {
    const def = this.buildingDef(eid);
    if (!def) return [];
    return this.sim.registry.recipesFor(def.id).map((recipe) => ({ recipe, unlocked: this.sim.isRecipeUnlocked(recipe.id) }));
  }

  /** Recipe inputs a crafter still lacks for its next craft (empty with no recipe). */
  missingInputs(eid: number): ItemQty[] {
    const st = this.state(eid);
    const recipe = st?.recipe ? this.sim.registry.recipes.tryGet(st.recipe) : undefined;
    const input = getBox(this.sim.world, eid, 'input');
    if (!recipe || !input) return [];
    const out: ItemQty[] = [];
    for (const i of recipe.inputs) {
      const short = i.qty - (input.items[i.item] ?? 0);
      if (short > 0) out.push({ item: i.item, qty: short });
    }
    return out;
  }

  /** Everything the UI shows for a machine, or undefined if `eid` isn't one. */
  machineInfo(eid: number): MachineInfo | undefined {
    const st = this.state(eid);
    const def = this.buildingDef(eid);
    if (!st || !def) return undefined;
    const w = this.sim.world;
    const input = getBox(w, eid, 'input');
    const output = getBox(w, eid, 'output');
    const base = this.baseTime(st, def);
    const speed = Math.max(1e-6, this.sim.modifiers.getStat(def.id, 'speed'));
    const info: MachineInfo = {
      eid,
      kind: st.kind,
      status: st.status,
      powered: st.kind === 'generator' ? st.status === 'working' : this.power.isPowered(eid),
      accept: st.accept,
      recipe: st.recipe,
      current: st.current,
      progress: base > 0 ? Math.min(1, st.progress / base) : 0,
      duration: base / speed,
      missing: st.kind === 'crafter' ? this.missingInputs(eid) : [],
      input: { ...input?.items },
      output: { ...output?.items },
      outputCapacity: output?.capacity ?? 0,
    };
    if (st.kind === 'recycler') info.priority = input?.priority ?? 0;
    if (st.kind === 'generator') {
      const fuel = st.current ? (this.sim.registry.items.tryGet(st.current)?.fuel ?? 0) : 0;
      info.progress = fuel > 0 ? Math.min(1, st.burn / fuel) : 0;
      info.duration = fuel;
      info.burnLeft = st.burn;
      info.onFire = st.fireUntil >= 0;
      info.fireSecondsLeft = st.fireUntil >= 0 ? Math.max(0, (st.fireUntil - this.sim.tick) * this.dt) : 0;
      info.o2 = this.o2At(eid);
    }
    return info;
  }

  // ------------------------------------------------------------------ commands

  /** Set a smelter's input / a generator's fuel. Returns an error string, or undefined. */
  setAccept(eid: number, kind: 'smelter' | 'generator', item: string | null): string | undefined {
    const st = this.state(eid);
    if (!st || st.kind !== kind) return kind === 'smelter' ? 'not a smelter' : 'not a combustion generator';
    if (item !== null && item !== STORAGE_FILTER_NONE) {
      const def = this.sim.registry.items.tryGet(item);
      if (!def) return `unknown item '${item}'`;
      if (kind === 'smelter' && !isSmeltable(def)) return `'${item}' can't be smelted`;
      if (kind === 'generator' && !((def.fuel ?? 0) > 0)) return `'${item}' is not a fuel`;
    }
    st.accept = item;
    return undefined;
  }

  /**
   * Set a recycler's item ('none' = off). Deliveries of the old item stop; what was delivered of
   * it moves to the output to be hauled away. Returns an error string, or undefined.
   */
  setRecyclerItem(eid: number, item: string): string | undefined {
    const st = this.state(eid);
    if (!st || st.kind !== 'recycler') return 'not a recycler';
    if (item !== STORAGE_FILTER_NONE) {
      if (!this.sim.registry.items.has(item)) return `unknown item '${item}'`;
      if (item === this.tuning.recyclerOutput) return `'${item}' can't be recycled`;
    }
    if (st.accept === item) return undefined;
    st.accept = item;
    st.current = null;
    st.progress = 0;
    const w = this.sim.world;
    const input = getBox(w, eid, 'input');
    const output = getBox(w, eid, 'output');
    if (input) {
      for (const job of this.logistics.list()) if (job.to === eid && job.toBox === 'input' && job.item !== item) this.logistics.cancel(job.id);
      input.caps = {};
      if (output)
        for (const i of itemIds(input.items)) {
          if (i === item) continue;
          bump(output.items, i, input.items[i]!);
          delete input.items[i];
        }
    }
    return undefined;
  }

  /** Units of `item` this machine must leave in stock (0: none, and always 0 for generators and recyclers). */
  reserveFor(eid: number, item: string): number {
    const kind = this.state(eid)?.kind;
    return kind === 'crafter' || kind === 'smelter' ? (this.tuning.stockReserve[item] ?? 0) : 0;
  }

  /** Set a recycler's request priority (clamped to 0..10). */
  setRecyclerPriority(eid: number, priority: number): string | undefined {
    const st = this.state(eid);
    const input = getBox(this.sim.world, eid, 'input');
    if (!st || st.kind !== 'recycler' || !input) return 'not a recycler';
    if (!Number.isFinite(priority)) return 'bad priority';
    input.priority = this.clampPriority(priority);
    return undefined;
  }

  /** Set a crafter's recipe (null = none). Returns an error string, or undefined. */
  setRecipe(eid: number, recipe: string | null): string | undefined {
    const st = this.state(eid);
    const def = this.buildingDef(eid);
    if (!st || !def || st.kind !== 'crafter') return 'not a fabricator';
    if (recipe !== null) {
      const r = this.sim.registry.recipes.tryGet(recipe);
      if (!r) return `unknown recipe '${recipe}'`;
      if (!this.sim.registry.recipesFor(def.id).includes(r)) return `'${recipe}' isn't made here`;
      if (!this.sim.isRecipeUnlocked(recipe)) return 'locked';
    }
    if (st.recipe === recipe) return undefined;
    st.recipe = recipe;
    st.current = null;
    st.progress = 0;
    // Deliveries for the old recipe stop; what was delivered moves to the output to be hauled away.
    const w = this.sim.world;
    const input = getBox(w, eid, 'input');
    const output = getBox(w, eid, 'output');
    if (input) {
      for (const job of this.logistics.list()) if (job.to === eid && job.toBox === 'input') this.logistics.cancel(job.id);
      input.caps = recipe ? this.crafterCaps(def, this.sim.registry.recipes.get(recipe)) : {};
      if (output)
        for (const item of itemIds(input.items)) {
          if ((input.caps[item] ?? 0) > 0) continue;
          bump(output.items, item, input.items[item]!);
          delete input.items[item];
        }
    }
    return undefined;
  }

  // ------------------------------------------------------------------ per tick

  private get dt(): number {
    return this.sim.context().dt;
  }

  update(ctx: SimContext): void {
    const w = ctx.world;
    const ms = store(w, Machine);
    const seen = new Set<number>();
    for (const eid of this.machines()) {
      const st = ms.state[eid];
      const def = this.buildingDef(eid);
      if (!st || !def || !this.station().grid.getBuilding(eid)) continue;
      const prev = st.status;
      let o2Rate = 0;
      if (st.kind === 'smelter') o2Rate = this.runSmelter(ctx, eid, st, def);
      else if (st.kind === 'crafter') o2Rate = this.runCrafter(ctx, eid, st, def);
      else if (st.kind === 'recycler') o2Rate = this.runRecycler(ctx, eid, st, def);
      else o2Rate = this.runGenerator(ctx, eid, st, def);
      if (st.status !== prev) ctx.events.emit('machine.status', { eid, status: st.status, prev });
      const tile = this.tileOf(eid);
      if (tile >= 0) {
        this.station().atmosphere.setEmitter(eid, tile, -o2Rate);
        seen.add(eid);
      }
    }
    for (const id of this.emitters) if (!seen.has(id)) this.station().atmosphere.removeEmitter(id);
    this.emitters = seen;
  }

  /** Returns the O₂ it burns this tick (units/s). */
  private runSmelter(ctx: SimContext, eid: number, st: MachineState, def: BuildingDef): number {
    const w = ctx.world;
    const input = getBox(w, eid, 'input');
    const output = getBox(w, eid, 'output');
    if (!input || !output) return 0;
    const reg = this.sim.registry;
    const mods = this.sim.modifiers;
    const buffer = Math.max(1, Math.floor(mods.getStat(def.id, 'inputBuffer')));
    input.caps = this.acceptCaps(input, st.accept, buffer, this.smeltableItems());
    input.priority = this.tuning.inputPriority;
    output.capacity = this.outputCapacity(def);

    if (st.current && (input.items[st.current] ?? 0) <= 0) {
      st.current = null;
      st.progress = 0;
    }
    if (!st.current) st.current = this.pick(input, st.accept, (i) => isSmeltable(reg.items.get(i)));
    if (!st.current) {
      st.status = st.accept === STORAGE_FILTER_NONE ? 'off' : 'noInput';
      return 0;
    }
    if (!this.power.isPowered(eid)) {
      st.status = 'unpowered';
      return 0;
    }
    if (total(output.items) >= (output.capacity ?? Infinity)) {
      st.status = 'outputFull';
      return 0;
    }
    st.status = 'working';
    st.progress += ctx.dt * Math.max(0, mods.getStat(def.id, 'speed'));
    const item = reg.items.get(st.current);
    if (st.progress >= (item.smeltTime ?? 2)) {
      bump(input.items, item.id, -1);
      const outputs = rollSmelt(item, ctx.rng);
      for (const o of outputs) {
        bump(output.items, o.item, o.qty);
        this.sim.discoverItem(o.item);
      }
      const [x, z] = this.posOf(eid);
      ctx.events.emit('smelter.smelted', { eid, item: item.id, outputs, x, z });
      st.current = null;
      st.progress = 0;
    }
    return mods.getStat(def.id, 'o2Use');
  }

  private runCrafter(ctx: SimContext, eid: number, st: MachineState, def: BuildingDef): number {
    const w = ctx.world;
    const input = getBox(w, eid, 'input');
    const output = getBox(w, eid, 'output');
    if (!input || !output) return 0;
    const mods = this.sim.modifiers;
    const recipe = st.recipe ? this.sim.registry.recipes.tryGet(st.recipe) : undefined;
    input.priority = this.tuning.inputPriority;
    output.capacity = this.outputCapacity(def);
    if (!recipe) {
      input.caps = {};
      st.current = null;
      st.progress = 0;
      st.status = 'noRecipe';
      return 0;
    }
    input.caps = this.crafterCaps(def, recipe);
    if (!recipe.inputs.every((i) => (input.items[i.item] ?? 0) >= i.qty)) {
      st.current = null;
      st.progress = 0;
      st.status = 'noInput';
      return 0;
    }
    st.current = recipe.id;
    if (!this.power.isPowered(eid)) {
      st.status = 'unpowered';
      return 0;
    }
    if (total(output.items) >= (output.capacity ?? Infinity)) {
      st.status = 'outputFull';
      return 0;
    }
    st.status = 'working';
    st.progress += ctx.dt * Math.max(0, mods.getStat(def.id, 'speed'));
    if (st.progress >= recipe.time) {
      for (const i of recipe.inputs) bump(input.items, i.item, -i.qty);
      const outputs = rollRecipeOutputs(recipe, ctx.rng);
      for (const o of outputs) {
        bump(output.items, o.item, o.qty);
        this.sim.discoverItem(o.item);
      }
      const [x, z] = this.posOf(eid);
      ctx.events.emit('crafter.crafted', { eid, recipe: recipe.id, outputs, x, z });
      st.current = null;
      st.progress = 0;
    }
    return mods.getStat(def.id, 'o2Use');
  }

  /** Recycler: one unit of its item at a time; each may yield scrap. Its input priority is the player's. */
  private runRecycler(ctx: SimContext, eid: number, st: MachineState, def: BuildingDef): number {
    const w = ctx.world;
    const input = getBox(w, eid, 'input');
    const output = getBox(w, eid, 'output');
    if (!input || !output) return 0;
    const stat = (s: string) => this.sim.modifiers.getStat(def.id, s);
    const off = st.accept === null || st.accept === STORAGE_FILTER_NONE;
    input.caps = off ? {} : { [st.accept!]: Math.max(1, Math.floor(stat('inputBuffer'))) };
    output.capacity = this.outputCapacity(def);

    if (st.current && (input.items[st.current] ?? 0) <= 0) {
      st.current = null;
      st.progress = 0;
    }
    if (!st.current) st.current = this.pick(input, st.accept, () => true);
    if (!st.current) {
      st.status = off ? 'off' : 'noInput';
      return 0;
    }
    if (!this.power.isPowered(eid)) {
      st.status = 'unpowered';
      return 0;
    }
    if (total(output.items) >= (output.capacity ?? Infinity)) {
      st.status = 'outputFull';
      return 0;
    }
    st.status = 'working';
    st.progress += ctx.dt * Math.max(0, stat('speed'));
    if (st.progress >= this.recycleTime(def)) {
      const item = st.current;
      bump(input.items, item, -1);
      const outputs: ItemQty[] = [];
      const chance = Math.min(1, Math.max(0, stat('scrapChance')));
      const qty = Math.max(0, Math.floor(stat('scrapQty')));
      if (qty > 0 && chance > 0 && ctx.rng.chance(chance)) {
        const out = this.tuning.recyclerOutput;
        outputs.push({ item: out, qty });
        bump(output.items, out, qty);
        this.sim.discoverItem(out);
      }
      const [x, z] = this.posOf(eid);
      ctx.events.emit('recycler.recycled', { eid, item, outputs, x, z });
      st.current = null;
      st.progress = 0;
    }
    return stat('o2Use');
  }

  private runGenerator(ctx: SimContext, eid: number, st: MachineState, def: BuildingDef): number {
    const w = ctx.world;
    const input = getBox(w, eid, 'input');
    if (!input) return 0;
    const reg = this.sim.registry;
    const stat = (s: string) => this.sim.modifiers.getStat(def.id, s);
    const buffer = Math.max(1, Math.floor(stat('fuelBuffer')));
    input.caps = this.acceptCaps(input, st.accept, buffer, this.fuelItems().map((f) => f.item));
    input.priority = this.tuning.inputPriority;
    const [x, z] = this.posOf(eid);

    // On fire: no output until it goes out; the fire burns room O₂.
    if (st.fireUntil >= 0) {
      if (ctx.tick < st.fireUntil) {
        this.power.limitSupply(eid, 0);
        st.status = 'onFire';
        return this.o2At(eid) > 0 ? stat('fireO2Use') : 0;
      }
      st.fireUntil = -1;
      ctx.events.emit('generator.fireOut', { eid, x, z });
    }

    const o2 = this.o2At(eid);
    if (o2 < stat('minO2')) {
      this.power.limitSupply(eid, 0);
      st.status = 'noAir';
      return 0;
    }
    if (st.burn <= 0) {
      st.burn = 0;
      const fuel = this.pick(input, st.accept, (i) => (reg.items.get(i).fuel ?? 0) > 0);
      if (fuel) {
        bump(input.items, fuel, -1);
        st.current = fuel;
        st.burn = reg.items.get(fuel).fuel!;
        ctx.events.emit('generator.burned', { eid, item: fuel });
      } else st.current = null;
    }
    if (st.burn <= 0) {
      this.power.limitSupply(eid, 0);
      st.status = st.accept === STORAGE_FILTER_NONE ? 'off' : 'noFuel';
      return 0;
    }
    // Running: burn scales with last tick's load (never below the idle floor).
    const load = this.power.system.getGeneratorLoad(eid);
    const rate = Math.max(Math.min(1, stat('idleBurn')), load);
    st.burn = Math.max(0, st.burn - ctx.dt * rate);
    st.status = 'working';
    const overloaded = load >= stat('overloadLoad');
    const lowO2 = o2 < stat('lowO2');
    if (overloaded || lowO2) {
      const perMin = Math.min(1, Math.max(0, stat('fireChancePerMin')));
      const p = 1 - pow(1 - perMin, ctx.dt / 60);
      if (p > 0 && ctx.rng.chance(p)) {
        this.ignite(eid, st, stat('fireSeconds'), overloaded ? 'overload' : 'lowO2');
        return stat('fireO2Use');
      }
    }
    return stat('o2Use') * rate;
  }

  private ignite(eid: number, st: MachineState, fireSeconds: number, cause: 'overload' | 'lowO2'): void {
    const seconds = Math.max(0, fireSeconds);
    const [x, z] = this.posOf(eid);
    st.fireUntil = this.sim.tick + Math.max(1, Math.round(seconds / this.dt));
    st.burn = 0;
    st.current = null;
    st.status = 'onFire';
    this.power.limitSupply(eid, 0);
    this.sim.events.emit('generator.fire', { eid, x, z, cause, seconds });
  }

  /** Debug ('debug.startFire'): set a generator alight, a running one if there is one. False if there is none to burn. */
  startFire(): boolean {
    const all = this.machines().filter((eid) => {
      const st = this.state(eid);
      return st?.kind === 'generator' && st.fireUntil < 0;
    });
    const eid = all.find((e) => this.state(e)!.status === 'working') ?? all[0];
    const def = eid === undefined ? undefined : this.buildingDef(eid);
    if (eid === undefined || !def) return false;
    this.ignite(eid, this.state(eid)!, this.sim.modifiers.getStat(def.id, 'fireSeconds'), 'overload');
    return true;
  }

  // ------------------------------------------------------------------ helpers

  private buildingDef(eid: number): BuildingDef | undefined {
    const w = this.sim.world;
    if (!exists(w, eid) || !hasComponent(w, eid, Building)) return undefined;
    return this.sim.registry.buildings.at(store(w, Building).def[eid]!);
  }

  private outputCapacity(def: BuildingDef): number {
    return Math.max(1, Math.floor(this.sim.modifiers.getStat(def.id, 'outputCapacity') || 10));
  }

  /** Seconds (at speed 1) a recycler spends on one unit. */
  private recycleTime(def: BuildingDef): number {
    return Math.max(0.05, this.sim.modifiers.getStat(def.id, 'processTime') || 2);
  }

  private clampPriority(p: number): number {
    return Math.max(MIN_STORAGE_PRIORITY, Math.min(MAX_STORAGE_PRIORITY, Math.round(p)));
  }

  private crafterCaps(def: BuildingDef, recipe: RecipeDef): ItemCounts {
    const batches = Math.max(1, Math.floor(this.sim.modifiers.getStat(def.id, 'inputBatches')));
    const caps: ItemCounts = {};
    for (const i of recipe.inputs) caps[i.item] = (caps[i.item] ?? 0) + i.qty * batches;
    return caps;
  }

  /**
   * Request caps for a single-item or any-of-a-set input holding up to `buffer` units in all: an
   * item asks for `buffer` of it; any asks every candidate for the room left (so the total stays
   * near `buffer`); 'none' asks nothing.
   */
  private acceptCaps(box: ItemBox, accept: string | null, buffer: number, candidates: readonly string[]): ItemCounts {
    if (accept === STORAGE_FILTER_NONE) return {};
    if (accept !== null) return { [accept]: buffer };
    const room = Math.max(0, buffer - total(box.items) - total(box.in));
    const caps: ItemCounts = {};
    for (const item of candidates) {
      const cap = (box.items[item] ?? 0) + (box.in[item] ?? 0) + room;
      if (cap > 0) caps[item] = cap;
    }
    return caps;
  }

  /** Next unit to work on from the input: the accepted item if present, else any valid one (sorted). */
  private pick(input: ItemBox, accept: string | null, valid: (item: string) => boolean): string | null {
    if (accept && accept !== STORAGE_FILTER_NONE && (input.items[accept] ?? 0) > 0 && valid(accept)) return accept;
    for (const item of itemIds(input.items)) if (valid(item)) return item;
    return null;
  }

  /** Work seconds (at speed 1) the current unit / craft takes; 0 if none. */
  private baseTime(st: MachineState, def: BuildingDef): number {
    if (st.kind === 'recycler' && st.current) return this.recycleTime(def);
    if (st.kind === 'smelter' && st.current) return this.sim.registry.items.tryGet(st.current)?.smeltTime ?? 2;
    if (st.kind === 'crafter' && st.recipe) return this.sim.registry.recipes.tryGet(st.recipe)?.time ?? 0;
    return 0;
  }

  /** Grid tile under the building's footprint origin (-1 if not on the grid). */
  private tileOf(eid: number): number {
    const g = this.station().grid;
    const fp = g.getBuilding(eid);
    return fp ? g.index(fp.x, fp.y) : -1;
  }

  /** Room O₂ partial pressure at the building (0 outside a room). */
  o2At(eid: number): number {
    const tile = this.tileOf(eid);
    const st = this.station();
    if (tile < 0 || st.rooms.roomId[tile] === NO_ROOM) return 0;
    return st.atmosphere.o2PressureAt(tile);
  }

  private posOf(eid: number): [number, number] {
    const pos = store(this.sim.world, Position);
    return [pos.x[eid]!, pos.y[eid]!];
  }
}
