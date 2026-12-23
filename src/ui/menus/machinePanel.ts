/**
 * Machine block of the selection menu (T104-T106): smelters, fabricators and combustion
 * generators. Status (coloured), a progress bar, what goes in and comes out, what is missing,
 * and the machine's one setting:
 *
 * - Smelter: input selector (none / any smeltable / one item; 'smelter.setInput') with the
 *   selected item's yields ("scrap → iron 1–2 · copper 15%").
 * - Fabricator: recipe picker ('crafter.setRecipe'), inputs → outputs as icons, locked recipes
 *   greyed; missing inputs for the next craft.
 * - Generator: fuel selector ('generator.setFuel'), burn time left, room O₂.
 * - Recycler: item selector (none / one found item; 'recycler.setItem') with its scrap chance,
 *   and a 0-10 request priority ('recycler.setPriority').
 *
 * Every control sends a command; the block re-reads `machineInfo` each frame (cheap DOM writes
 * only when a value changes).
 */
import type { Game } from '../../game/game';
import type { CommandPayloads, CommandType } from '../../net/commands';
import { MAX_STORAGE_PRIORITY, MIN_STORAGE_PRIORITY, STORAGE_FILTER_NONE } from '../../sim/inventory/inventory';
import type { MachineInfo } from '../../sim/production/production';
import { button, h, icon, svgIcon } from './dom';
import { conditionPct, itemName } from './inspect';
import { fuelChoices, MACHINE_STATUS, recipeRows, recycleLine, recyclerChoices, seconds, statusLabel, smeltLine, smelterChoices } from './machineModel';

type Send = <K extends CommandType>(type: K, data: CommandPayloads[K]) => void;

const TITLES = { smelter: 'Smelter', crafter: 'Fabricator', generator: 'Generator', recycler: 'Recycler' } as const;

/** Icon chips for a list of items with quantities ("2×[iron]"), optional chance. */
function chips(game: Game, list: readonly { item: string; qty: number; chance?: number }[], cls = 'machine-chip'): HTMLElement[] {
  return list.map((i) => {
    const c = h('span', cls);
    c.append(icon(i.item), h('b', undefined, i.chance !== undefined && i.chance < 1 ? `${i.qty} · ${Math.round(i.chance * 100)}%` : String(i.qty)));
    c.setAttribute('aria-label', `${i.qty} ${itemName(game, i.item)}`);
    return c;
  });
}

/** One choice button: none / any / an item icon. */
function choiceButton(game: Game, item: string | null, onPick: () => void, extra?: string): HTMLButtonElement {
  if (item === STORAGE_FILTER_NONE) {
    const b = button('none', onPick, 'holo-btn small');
    b.title = 'Off: take nothing';
    return b;
  }
  if (item === null) {
    const b = button('any', onPick, 'holo-btn small');
    return b;
  }
  const b = button('', onPick, 'holo-btn small icon');
  b.append(icon(item));
  if (extra) b.append(h('span', 'machine-choice-note', extra));
  b.setAttribute('aria-label', itemName(game, item));
  return b;
}

export interface MachineBlock {
  el: HTMLElement;
  refresh: () => void;
}

/** The machine block for building `eid`, or null if it isn't a machine. */
export function machineBlock(game: Game, eid: number, send: Send): MachineBlock | null {
  const first = game.production.machineInfo(eid);
  if (!first) return null;
  const kind = first.kind;
  const el = h('div', 'menu-section machine-block');
  el.append(h('div', 'menu-heading', TITLES[kind]));
  const body = h('div', 'menu-rows');
  el.append(body);

  // Status pill + progress bar.
  const status = h('div', 'machine-status');
  let statusIcon = svgIcon('ok', 'status-icon');
  const statusText = h('span', 'machine-status-text');
  status.append(statusIcon, statusText);
  const bar = h('div', 'machine-bar');
  const fill = h('div', 'machine-bar-fill');
  const barText = h('span', 'machine-bar-text');
  bar.append(fill, barText);
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-valuemin', '0');
  bar.setAttribute('aria-valuemax', '100');
  // In -> out of the current unit / craft (smelter, crafter) or the fuel burning (generator).
  const flow = h('div', 'machine-flow');
  const missing = h('div', 'machine-missing');
  const extra = h('div', 'machine-extra');
  body.append(status, bar, flow, missing, extra);

  const refreshers: (() => void)[] = [];
  let shownStatus = '';
  let shownFlow = '';
  let shownMissing = '';
  let shownExtra = '';

  const setFlow = (key: string, build: () => HTMLElement[]) => {
    if (key === shownFlow) return;
    shownFlow = key;
    flow.replaceChildren(...build());
  };

  refreshers.push(() => {
    const info = game.production.machineInfo(eid);
    if (!info) return;
    const st = MACHINE_STATUS[info.status];
    const fire = info.status === 'onFire' || info.status === 'burnt' ? ` · condition ${conditionPct(game, eid)}%` : '';
    const label = statusLabel(game, info);
    const key = `${label}|${fire}`;
    if (key !== shownStatus) {
      shownStatus = key;
      status.className = `machine-status tone-${st.tone}`;
      const ic = info.status === 'onFire' || info.status === 'burnt' ? 'fire' : info.status === 'noAir' ? 'air' : info.status === 'unpowered' ? 'unpowered' : info.status === 'working' ? 'building' : info.status === 'off' ? 'idle' : 'waiting';
      statusIcon.replaceWith((statusIcon = svgIcon(ic, `status-icon tone-${st.tone}`)));
      statusText.textContent = `${label}${fire}`;
    }
    // Progress: smelt / craft progress, or for a generator the fuel unit burning down.
    const p = Math.max(0, Math.min(1, info.progress));
    fill.style.width = `${(p * 100).toFixed(1)}%`;
    fill.classList.toggle('burn', kind === 'generator');
    fill.classList.toggle('stalled', info.status !== 'working');
    bar.setAttribute('aria-valuenow', String(Math.round(p * 100)));
    barText.textContent =
      kind === 'generator'
        ? info.current
          ? `${seconds(info.burnLeft ?? 0)} left`
          : ''
        : info.current && info.duration > 0
          ? `${seconds(info.duration * (1 - p))}`
          : '';
    updateFlow(info);
    updateMissing(info);
    updateExtra(info);
  });

  const updateFlow = (info: MachineInfo) => {
    if (kind === 'smelter') {
      const item = info.current ?? (info.accept && info.accept !== STORAGE_FILTER_NONE ? info.accept : null);
      setFlow(`s|${item}`, () => {
        if (!item) return [h('span', 'dim', info.accept === STORAGE_FILTER_NONE ? 'input off' : 'any smeltable item')];
        const line = smeltLine(game, item);
        const out = h('span', 'machine-yield', line ?? `${itemName(game, item)}: nothing`);
        return [icon(item), out];
      });
    } else if (kind === 'crafter') {
      const r = info.recipe ? game.sim.registry.recipes.tryGet(info.recipe) : undefined;
      setFlow(`c|${info.recipe}`, () => {
        if (!r) return [h('span', 'dim', 'pick a recipe')];
        return [...chips(game, r.inputs), h('span', 'machine-arrow', '→'), ...chips(game, r.outputs.map((o) => ({ item: o.item, qty: o.qty, chance: o.chance })))];
      });
    } else if (kind === 'recycler') {
      const item = info.current ?? (info.accept && info.accept !== STORAGE_FILTER_NONE ? info.accept : null);
      setFlow(`r|${item}`, () => (item ? [icon(item), h('span', 'machine-yield', recycleLine(game, eid, item))] : [h('span', 'dim', 'pick an item to recycle')]));
    } else {
      setFlow(`g|${info.current}`, () => (info.current ? [icon(info.current), h('span', 'machine-yield', `burning ${itemName(game, info.current)}`)] : [h('span', 'dim', 'nothing burning')]));
    }
  };

  const updateMissing = (info: MachineInfo) => {
    const key = info.missing.map((m) => `${m.item}:${m.qty}`).join(',');
    if (key === shownMissing) return;
    shownMissing = key;
    if (!key) {
      missing.replaceChildren();
      return;
    }
    missing.replaceChildren(h('span', 'menu-k', 'needs'), ...chips(game, info.missing, 'machine-chip short'));
  };

  const updateExtra = (info: MachineInfo) => {
    if (kind !== 'generator') return;
    const o2 = Math.round(((info.o2 ?? 0) / 0.21) * 100);
    const key = `${Math.ceil(info.burnLeft ?? 0)}|${o2}`;
    if (key === shownExtra) return;
    shownExtra = key;
    const air = h('div', `menu-kv${o2 < 50 ? ' tone-bad' : o2 < 80 ? ' tone-warn' : ''}`);
    air.append(h('span', 'menu-k', 'room O₂'), h('span', 'menu-v', `${o2}%`));
    const burn = h('div', 'menu-kv');
    burn.append(h('span', 'menu-k', 'burn left'), h('span', 'menu-v', seconds(info.burnLeft ?? 0)));
    extra.replaceChildren(burn, air);
  };

  // The setting.
  if (kind === 'smelter') {
    const row = h('div', 'menu-row wrap');
    row.append(h('span', 'menu-label', 'input'));
    const btns: { item: string | null; el: HTMLButtonElement }[] = [];
    for (const item of smelterChoices(game)) {
      const b = choiceButton(game, item, () => send('smelter.setInput', { building: eid, item }));
      if (item === null) b.title = 'Any smeltable item';
      btns.push({ item, el: b });
      row.append(b);
    }
    body.append(row);
    refreshers.push(() => {
      const a = game.production.machineInfo(eid)?.accept ?? null;
      for (const b of btns) b.el.classList.toggle('selected', b.item === a);
    });
  } else if (kind === 'generator') {
    const row = h('div', 'menu-row wrap');
    row.append(h('span', 'menu-label', 'fuel'));
    const btns: { item: string | null; el: HTMLButtonElement }[] = [];
    for (const f of fuelChoices(game)) {
      const b = choiceButton(game, f.item, () => send('generator.setFuel', { building: eid, item: f.item }), f.seconds ? `${f.seconds}s` : undefined);
      if (f.item === null) b.title = 'Any fuel';
      btns.push({ item: f.item, el: b });
      row.append(b);
    }
    body.append(row);
    refreshers.push(() => {
      const a = game.production.machineInfo(eid)?.accept ?? null;
      for (const b of btns) b.el.classList.toggle('selected', b.item === a);
    });
  } else if (kind === 'recycler') {
    // Request priority, crate style: 0 (default) = after every other request.
    const prow = h('div', 'menu-row');
    const setPriority = (p: number) =>
      send('recycler.setPriority', { building: eid, priority: Math.max(MIN_STORAGE_PRIORITY, Math.min(MAX_STORAGE_PRIORITY, Math.round(p))) });
    const cur = () => game.production.machineInfo(eid)?.priority ?? 0;
    const minus = button('−', () => setPriority(cur() - 1), 'holo-btn small');
    const range = h('input', 'holo-range');
    range.type = 'range';
    range.min = String(MIN_STORAGE_PRIORITY);
    range.max = String(MAX_STORAGE_PRIORITY);
    range.step = '1';
    range.addEventListener('change', () => setPriority(Number(range.value)));
    const val = h('b', 'menu-value');
    const plus = button('+', () => setPriority(cur() + 1), 'holo-btn small');
    prow.append(h('span', 'menu-label', 'priority'), minus, range, plus, val);
    prow.title = 'Request priority: higher is served first';
    // Item: none, then every item the station has found (the list grows as items are discovered).
    const row = h('div', 'menu-row wrap');
    const btns: { item: string; el: HTMLButtonElement }[] = [];
    let key = '';
    const rebuild = () => {
      const choices = recyclerChoices(game);
      const k = choices.join(',');
      if (k === key) return;
      key = k;
      btns.length = 0;
      row.replaceChildren(h('span', 'menu-label', 'item'));
      for (const item of choices) {
        const b = choiceButton(game, item, () => send('recycler.setItem', { building: eid, item }));
        if (item !== STORAGE_FILTER_NONE) b.title = itemName(game, item);
        btns.push({ item, el: b });
        row.append(b);
      }
    };
    body.append(row, prow);
    let t = 0;
    refreshers.push(() => {
      if (--t <= 0) {
        t = 15;
        rebuild();
      }
      const info = game.production.machineInfo(eid);
      const a = info?.accept ?? STORAGE_FILTER_NONE;
      for (const b of btns) b.el.classList.toggle('selected', b.item === a);
      const pr = info?.priority ?? 0;
      if (document.activeElement !== range) range.value = String(pr);
      val.textContent = String(pr);
      minus.disabled = pr <= MIN_STORAGE_PRIORITY;
      plus.disabled = pr >= MAX_STORAGE_PRIORITY;
    });
  } else {
    const list = h('div', 'recipe-list');
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Recipes');
    const none = button('no recipe', () => send('crafter.setRecipe', { building: eid, recipe: null }), 'holo-btn small recipe-none');
    let key = '';
    const rebuild = () => {
      const rows = recipeRows(game, eid);
      const k = rows.map((r) => `${r.id}:${r.unlocked ? 1 : 0}`).join(',');
      if (k !== key) {
        key = k;
        list.replaceChildren(
          ...rows.map((r) => {
            const b = button('', () => send('crafter.setRecipe', { building: eid, recipe: r.id }), 'holo-btn recipe-row');
            b.dataset.recipe = r.id;
            b.disabled = !r.unlocked;
            b.setAttribute('role', 'option');
            const io = h('span', 'recipe-io');
            io.append(...chips(game, r.inputs), h('span', 'machine-arrow', '→'), ...chips(game, r.outputs));
            b.append(h('span', 'recipe-name', r.name), io, h('span', 'recipe-time', seconds(r.time)));
            b.title = r.unlocked ? `${r.name}: ${seconds(r.time)} per craft` : `${r.name}: locked (research)`;
            return b;
          }),
        );
      }
      const cur = game.production.machineInfo(eid)?.recipe ?? null;
      for (const b of list.children) {
        const sel = (b as HTMLElement).dataset.recipe === cur;
        b.classList.toggle('selected', sel);
        b.setAttribute('aria-selected', String(sel));
      }
      none.classList.toggle('selected', cur === null);
    };
    body.append(list, none);
    let t = 0;
    refreshers.push(() => {
      // Unlocks change rarely: re-read the list a few times a second, the selection every frame.
      if (--t <= 0) {
        t = 15;
        rebuild();
      } else {
        const cur = game.production.machineInfo(eid)?.recipe ?? null;
        for (const b of list.children) b.classList.toggle('selected', (b as HTMLElement).dataset.recipe === cur);
        none.classList.toggle('selected', cur === null);
      }
    });
  }

  const refresh = () => {
    for (const r of refreshers) r();
  };
  refresh();
  return { el, refresh };
}
