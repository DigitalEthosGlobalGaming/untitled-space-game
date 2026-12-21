/**
 * Story HUD (T95-T98, T100). Reads sim state and events; never sends commands.
 *
 * - Parent holo, floating above the Core: the parent's lines typing out (colour per mood) and
 *   the active test as a one-line directive ("Build a collector 0/1" + progress pips that pop as
 *   they light). A pass flashes a check, the reward (item icons, research names) and lights the
 *   revealed research. When the Core is off screen the holo docks under the Research button.
 * - Quota (T119): one slim line under the test: item icon, rate / target, a bar that fills while the
 *   rate is met and drains (amber) while it is short. Meeting it flashes the new level and reward.
 * - Storm: a soft red glow pulsing on the screen edge the storm comes from (any camera rotation),
 *   with a countdown while warned.
 * - Derelict: a chip at the predicted entry point with the ETA; once it arrives the chip rides
 *   the hulk: time left, "needs more beams" while the beam strains, OVERLOAD as it is about to
 *   break; "secured" / "signal lost" at the end.
 * - Discoveries (T126): a new item turns above the Core with its name and use (discoveryReveal.ts).
 * - Research hints: a new item (or a test's revealed nodes) pulses the Research button and the
 *   matching nodes glow when the tree opens.
 */
import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import type { ParentMood } from '../../content/types';
import type { Game } from '../../game/game';
import type { GameRenderer } from '../../render/gameRenderer';
import { num } from '../../sim/storyteller/storyteller';
import { h, icon } from '../menus/dom';
import { itemName } from '../menus/inspect';
import { DiscoveryReveal } from './discoveryReveal';
import { closestOnSegment, edgeHit, etaText, goalCount, progressPips, quotaReadout, researchHintsForItem } from './storyLogic';
import { VoiceQueue } from './voiceLine';

/** Seconds the pass flourish (check + reward) stays up. */
const PASS_HOLD = 4.5;
/** NDC margin: the Core counts as off screen (holo docks) beyond this. */
const DOCK_NDC = 0.8;

/** Where research hints go (the research screen and the toolbar button). */
export interface ResearchHintSink {
  glow(nodes: readonly string[]): void;
  /** The screen is up and covers the world (discovery reveals wait). */
  readonly isOpen?: boolean;
}

// ------------------------------------------------------------------ parent holo

class Directive {
  readonly el: HTMLElement;
  private readonly goal: HTMLElement;
  private readonly count: HTMLElement;
  private readonly pips: HTMLElement;
  private readonly reward: HTMLElement;
  private readonly game: Game;
  private test = '';
  private progress = -1;
  private target = 0;
  private pass: { left: number } | null = null;

  constructor(game: Game) {
    this.game = game;
    this.el = h('div', 'directive');
    const row = h('div', 'dir-row');
    this.goal = h('span', 'dir-goal');
    this.count = h('span', 'dir-count');
    row.append(h('span', 'dir-mark'), this.goal, this.count);
    this.pips = h('div', 'dir-pips');
    this.reward = h('div', 'dir-reward');
    this.el.append(row, this.pips, this.reward);
    this.el.style.display = 'none';
  }

  /** The active test passed: check, reward readout, then the next test takes over. */
  passed(e: { goal: string; reward: { items?: { item: string; qty: number }[]; research?: string[] }; revealed: string[] }): void {
    this.pass = { left: PASS_HOLD };
    this.el.style.display = '';
    this.el.classList.remove('enter');
    this.el.classList.add('passed');
    restart(this.el, 'flourish');
    this.goal.textContent = e.goal;
    this.count.textContent = '✓';
    this.setPips(1, 1, true);
    this.reward.replaceChildren();
    for (const r of e.reward.items ?? []) {
      const chip = h('span', 'dir-item');
      chip.title = itemName(this.game, r.item);
      chip.append(h('b', undefined, `+${r.qty}`), icon(r.item, ''));
      this.reward.append(chip);
    }
    const reg = this.game.sim.registry.research;
    for (const id of [...(e.reward.research ?? []), ...e.revealed]) {
      const name = reg.tryGet(id)?.name;
      if (name) this.reward.append(h('span', 'dir-research', name));
    }
  }

  update(dt: number): void {
    if (this.pass) {
      this.pass.left -= dt;
      if (this.pass.left > 0) return;
      this.pass = null;
      this.el.classList.remove('passed', 'flourish');
      this.reward.replaceChildren();
      this.test = '';
    }
    const a = this.game.parent.active();
    if (!a) {
      this.el.style.display = 'none';
      this.test = '';
      return;
    }
    this.el.style.display = '';
    if (a.id !== this.test) {
      this.test = a.id;
      this.progress = a.progress;
      this.target = a.target;
      this.goal.textContent = a.goal;
      this.count.textContent = goalCount(a.progress, a.target);
      this.setPips(a.progress, a.target, false);
      this.el.title = `Test ${a.index + 1} of ${a.total}`;
      restart(this.el, 'enter');
      return;
    }
    if (a.progress !== this.progress || a.target !== this.target) {
      const up = a.progress > this.progress;
      this.progress = a.progress;
      this.target = a.target;
      this.count.textContent = goalCount(a.progress, a.target);
      this.setPips(a.progress, a.target, up);
      if (up) restart(this.count, 'tick');
    }
  }

  private setPips(progress: number, target: number, animate: boolean): void {
    const { total, lit } = progressPips(progress, target);
    while (this.pips.childElementCount > total) this.pips.lastElementChild!.remove();
    while (this.pips.childElementCount < total) this.pips.append(h('i'));
    [...this.pips.children].forEach((p, i) => {
      const on = i < lit;
      const was = p.classList.contains('on');
      p.classList.toggle('on', on);
      if (on && !was && animate) restart(p as HTMLElement, 'pop');
    });
  }
}

// ------------------------------------------------------------------ parent quota

/** The parent's quota as one slim line, so it can stand under a test without competing with it. */
class QuotaLine {
  readonly el: HTMLElement;
  private readonly iconEl: HTMLElement;
  private readonly rate: HTMLElement;
  private readonly fill: HTMLElement;
  private readonly reward: HTMLElement;
  private readonly game: Game;
  private shown = '';
  private key = '';
  private done = 0;

  constructor(game: Game) {
    this.game = game;
    this.el = h('div', 'quota-line');
    const row = h('div', 'ql-row');
    this.iconEl = h('span', 'ql-icon');
    this.rate = h('span', 'ql-rate');
    row.append(this.iconEl, this.rate);
    const bar = h('div', 'ql-bar');
    this.fill = h('i');
    bar.append(this.fill);
    this.reward = h('div', 'ql-reward');
    this.el.append(row, bar, this.reward);
    this.el.style.display = 'none';
  }

  /** The active quota was met: level and reward stay up for a moment. */
  completed(e: { id: string; item: string }): void {
    this.done = PASS_HOLD;
    this.shown = this.key = '';
    this.el.style.display = '';
    this.el.className = 'quota-line done';
    restart(this.el, 'flourish');
    this.iconEl.replaceChildren(icon(e.item, ''));
    this.rate.textContent = `LEVEL ${this.game.progress.level}`;
    this.fill.style.width = '100%';
    const def = this.game.sim.registry.quotas.tryGet(e.id);
    this.reward.replaceChildren(
      ...(def?.reward.items ?? []).map((r) => {
        const chip = h('span', 'dir-item');
        chip.append(h('b', undefined, `+${r.qty}`), icon(r.item, ''));
        return chip;
      }),
    );
  }

  update(dt: number): void {
    if (this.done > 0) {
      this.done -= dt;
      if (this.done > 0) return;
      this.reward.replaceChildren();
    }
    const q = this.game.progress.quota();
    if (!q) {
      if (this.el.style.display !== 'none') this.el.style.display = 'none';
      this.shown = this.key = '';
      return;
    }
    if (q.id !== this.shown) {
      this.shown = q.id;
      this.key = '';
      this.el.style.display = '';
      this.el.className = 'quota-line';
      this.el.title = itemName(this.game, q.item);
      this.iconEl.replaceChildren(icon(q.item, ''));
      restart(this.el, 'enter');
    }
    const r = quotaReadout(q);
    const key = `${r.text}|${r.percent}|${r.state}`;
    if (key === this.key) return;
    this.key = key;
    this.rate.textContent = r.text;
    this.fill.style.width = `${r.percent}%`;
    this.el.dataset.state = r.state;
  }
}

class ParentHolo {
  readonly object: CSS2DObject;
  readonly el: HTMLElement;
  private readonly wrap: HTMLElement;
  private readonly dock: HTMLElement;
  private readonly voiceEl: HTMLElement;
  private readonly voiceText: HTMLElement;
  readonly directive: Directive;
  readonly quota: QuotaLine;
  readonly voice = new VoiceQueue();
  private docked = false;
  private mood: ParentMood | null = null;
  private shown = '';
  private readonly v = new THREE.Vector3();

  constructor(game: Game, anchor: THREE.Object3D, uiLayer: HTMLElement) {
    this.el = h('div', 'parent-holo');
    this.voiceEl = h('div', 'parent-voice');
    this.voiceText = h('span', 'pv-text');
    this.voiceEl.append(h('span', 'pv-mark'), this.voiceText, h('span', 'pv-caret'));
    this.voiceEl.style.display = 'none';
    this.directive = new Directive(game);
    this.quota = new QuotaLine(game);
    this.el.append(this.voiceEl, this.directive.el, this.quota.el);
    this.wrap = h('div', 'holo-anchor parent-anchor');
    this.wrap.append(this.el);
    this.object = new CSS2DObject(this.wrap);
    this.object.position.set(0, 3.6, 0);
    this.object.center.set(0.5, 1);
    anchor.add(this.object);
    this.dock = h('div', 'story-dock');
    uiLayer.append(this.dock);
  }

  update(dt: number, camera: THREE.Camera, coreX: number, coreZ: number): void {
    // Voice.
    const f = this.voice.update(dt);
    const line = this.voice.current;
    if (!f || !line) this.voiceEl.style.display = 'none';
    else {
      this.voiceEl.style.display = '';
      if (line.mood !== this.mood) {
        if (this.mood) this.voiceEl.classList.remove(`mood-${this.mood}`);
        this.mood = line.mood;
        this.voiceEl.classList.add(`mood-${line.mood}`);
      }
      const text = line.text.slice(0, f.shown);
      if (text !== this.shown) this.voiceText.textContent = this.shown = text;
      this.voiceEl.classList.toggle('typing', f.phase === 'typing');
      this.voiceEl.style.opacity = f.alpha.toFixed(3);
    }
    this.directive.update(dt);
    this.quota.update(dt);

    // Dock when the Core is off screen.
    this.v.set(coreX, 0, coreZ).project(camera);
    const off = Math.abs(this.v.x) > DOCK_NDC || Math.abs(this.v.y) > DOCK_NDC || this.v.z > 1;
    if (off !== this.docked) {
      this.docked = off;
      (off ? this.dock : this.wrap).append(this.el);
      this.object.visible = !off;
    }
  }
}

// ------------------------------------------------------------------ storm edge

class StormEdge {
  private readonly el: HTMLElement;
  private readonly glow: HTMLElement;
  private readonly label: HTMLElement;
  private state = '';
  private readonly a = new THREE.Vector3();
  private readonly b = new THREE.Vector3();

  constructor(uiLayer: HTMLElement) {
    this.el = h('div', 'storm-edge');
    this.glow = h('div', 'storm-glow');
    this.label = h('div', 'storm-label');
    this.el.append(this.glow, this.label);
    this.el.style.display = 'none';
    uiLayer.append(this.el);
  }

  update(game: Game, camera: THREE.Camera): void {
    const inst = game.storyteller.running('debris_storm')[0];
    const state = inst ? inst.phase : '';
    if (state !== this.state) {
      this.state = state;
      this.el.style.display = inst ? '' : 'none';
      this.el.classList.toggle('warn', state === 'warning');
      this.el.classList.toggle('active', state === 'active');
    }
    if (!inst) return;
    const w = window.innerWidth;
    const hgt = window.innerHeight;
    // Screen direction toward the storm's source: project the Core and a point upstream.
    this.a.set(game.coreX, 0, game.coreZ).project(camera);
    this.b.set(game.coreX - num(inst.data.dirX, 1) * 12, 0, game.coreZ - num(inst.data.dirZ, 0) * 12).project(camera);
    const dx = (this.b.x - this.a.x) * w;
    const dy = -(this.b.y - this.a.y) * hgt;
    const hit = edgeHit(dx, dy, w, hgt);
    this.glow.style.left = `${hit.x.toFixed(0)}px`;
    this.glow.style.top = `${hit.y.toFixed(0)}px`;
    this.el.dataset.side = hit.side;
    const inset = 46;
    const lx = Math.max(inset, Math.min(w - inset, hit.x));
    const ly = Math.max(inset, Math.min(hgt - inset, hit.y));
    this.label.style.transform = `translate(${lx.toFixed(0)}px, ${ly.toFixed(0)}px) translate(-50%, -50%)`;
    const secs = (inst.startTick - game.sim.tick) * game.physics.dt;
    this.label.textContent = state === 'warning' ? etaText(secs) : '';
  }
}

// ------------------------------------------------------------------ derelict chip

class DerelictChip {
  private readonly obj: CSS2DObject;
  private readonly el: HTMLElement;
  private readonly title: HTMLElement;
  private readonly time: HTMLElement;
  private readonly cue: HTMLElement;
  /** End-of-event text shown for a moment at the last position. */
  private outro: { text: string; cls: string; left: number } | null = null;
  private key = '';

  constructor(labelScene: THREE.Object3D) {
    this.el = h('div', 'derelict-chip');
    this.title = h('span', 'dc-title');
    this.time = h('span', 'dc-time');
    this.cue = h('span', 'dc-cue');
    this.el.append(h('span', 'dc-ping'), this.title, this.time, this.cue);
    this.obj = new CSS2DObject(this.el);
    this.obj.center.set(0.5, 1.6);
    this.obj.visible = false;
    labelScene.add(this.obj);
  }

  end(text: string, cls: string): void {
    this.outro = { text, cls, left: 2.8 };
  }

  update(dt: number, game: Game, view: GameRenderer): void {
    if (this.outro) {
      this.outro.left -= dt;
      if (this.outro.left <= 0) this.outro = null;
      else {
        this.set(`outro|${this.outro.text}`, this.outro.cls, this.outro.text, '', '');
        this.el.style.opacity = Math.min(1, this.outro.left).toFixed(2);
        return;
      }
    }
    this.el.style.opacity = '';
    const inst = game.storyteller.running('derelict_signal')[0];
    if (!inst || inst.data.caught) {
      this.obj.visible = false;
      return;
    }
    const d = inst.data;
    const dt0 = game.physics.dt;
    if (inst.phase === 'warning') {
      // The entry is off screen (upstream of the view): mark where it will pass closest to the Core.
      const c = closestOnSegment(num(d.entryX, 0), num(d.entryZ, 0), num(d.exitX, 0), num(d.exitZ, 0), game.coreX, game.coreZ);
      this.obj.position.set(c.x, 0.5, c.z);
      this.obj.visible = true;
      this.set('warn', 'due', 'SIGNAL', etaText((inst.startTick - game.sim.tick) * dt0), '');
      return;
    }
    const eid = num(d.eid, -1);
    const p = view.debris.poses.get(eid);
    if (!p) {
      this.obj.visible = false;
      return;
    }
    this.obj.position.set(p.x, 1.4, p.z);
    this.obj.visible = true;
    const lock = game.salvage.tractor.locks.get(eid);
    // Time until it drifts out or its lifetime ends (a held hulk doesn't expire).
    const lifeEnd = inst.startTick + num(d.lifetimeTicks, Infinity);
    const travel = num(d.travelTicks, -1);
    const leave = travel >= 0 ? inst.startTick + travel : Infinity;
    const endTick = Math.min(lifeEnd, leave);
    const time = lock || !Number.isFinite(endTick) ? '' : etaText((endTick - game.sim.tick) * dt0);
    let cue = '';
    let cls = 'adrift';
    if (lock) {
      const over = lock.overload / Math.max(0.01, game.salvage.tuning.beamBreakTime);
      const beams = lock.emitterIds.length;
      if (over > 0.02) {
        cue = beams > 1 ? `OVERLOAD · ${beams} beams` : 'OVERLOAD';
        cls = 'overload';
      } else if (lock.strain > 1) {
        cue = 'needs more beams';
        cls = 'strain';
      } else {
        cue = `holding · ${beams} beam${beams === 1 ? '' : 's'}`;
        cls = 'held';
      }
    }
    this.set(`a|${time}|${cue}`, cls, 'DERELICT', time, cue);
  }

  private set(key: string, cls: string, title: string, time: string, cue: string): void {
    if (key === this.key) return;
    this.key = key;
    this.el.className = `derelict-chip ${cls}`;
    this.title.textContent = title;
    this.time.textContent = time;
    this.cue.textContent = cue;
  }

  /** Park the chip at a world point (end-of-event text). */
  at(x: number, z: number): void {
    this.obj.position.set(x, 1.4, z);
    this.obj.visible = true;
  }
}

// ------------------------------------------------------------------ HUD

export class StoryHud {
  private readonly game: Game;
  private readonly view: GameRenderer;
  private readonly holo: ParentHolo;
  private readonly storm: StormEdge;
  private readonly derelict: DerelictChip;
  private readonly discovery: DiscoveryReveal;
  private readonly offs: (() => void)[] = [];
  private readonly hints: ResearchHintSink;

  constructor(game: Game, view: GameRenderer, uiLayer: HTMLElement, hints: ResearchHintSink) {
    this.game = game;
    this.view = view;
    this.hints = hints;
    this.holo = new ParentHolo(game, view.ctx.labelAnchor(view.station.core), uiLayer);
    this.discovery = new DiscoveryReveal(game);
    this.holo.el.prepend(this.discovery.el);
    this.storm = new StormEdge(uiLayer);
    this.derelict = new DerelictChip(view.ctx.labelScene);
    const ev = game.sim.events;
    this.offs.push(
      ev.on('parent.says', (e) => this.holo.voice.push({ text: e.text, mood: e.mood ?? 'dry' })),
      ev.on('parent.testPassed', (e) => {
        this.holo.directive.passed(e);
        const nodes = [...e.revealed, ...(e.reward.research ?? [])];
        if (nodes.length) this.hints.glow(nodes);
      }),
      ev.on('quota.completed', (e) => this.holo.quota.completed(e)),
      ev.on('item.discovered', (e) => {
        const nodes = researchHintsForItem(game.sim.registry, game.sim.research, e.item);
        if (nodes.length) this.hints.glow(nodes);
      }),
      ev.on('derelict.caught', (e) => {
        this.derelict.end('secured', 'caught');
        this.derelict.at(e.x, e.z);
      }),
      ev.on('derelict.left', (e) => {
        const p = view.debris.poses.get(e.eid);
        this.derelict.end(e.reason === 'destroyed' ? 'broke up' : 'signal lost', 'lost');
        if (p) this.derelict.at(p.x, p.z);
      }),
    );
  }

  update(dt: number): void {
    const cam = this.view.rig.camera;
    this.holo.update(dt, cam, this.game.coreX, this.game.coreZ);
    this.discovery.update(dt, this.hints.isOpen ?? false);
    this.storm.update(this.game, cam);
    this.derelict.update(dt, this.game, this.view);
  }

  dispose(): void {
    for (const off of this.offs) off();
    this.discovery.dispose();
  }
}

/** Restart a one-shot CSS animation class. */
function restart(el: HTMLElement, cls: string): void {
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
}
