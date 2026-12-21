/**
 * Perf HUD: a "Perf" folder in the debug panel (backquote) with numbers the player can report:
 * FPS, frame ms (avg / worst over the last half second), sim ms per tick and the slowest sim
 * systems, draw calls and triangles summed over every render pass, and live geometries,
 * textures and shader programs. Quality knobs: pixel-ratio cap and sun shadows. Also loads
 * the stress station (`?stress=<size>`).
 */
import type GUI from 'lil-gui';
import type { Game } from '../game/game';
import type { GameRenderer } from '../render/gameRenderer';

/** Reload into a stress station of `size` (or resume the saved one). */
const stress = (size: number | 'saved') => () => {
  const u = new URL(location.href);
  u.searchParams.set('stress', String(size));
  location.href = u.toString();
};

export class PerfHud {
  readonly stats = {
    fps: 0,
    frameMs: 0,
    worstMs: 0,
    simMs: 0,
    simTop: '',
    drawCalls: 0,
    triangles: 0,
    geometries: 0,
    textures: 0,
    programs: 0,
  };
  private readonly view: GameRenderer;
  private readonly game: Game;
  private acc = 0;
  private frames = 0;
  private worst = 0;
  private sim = 0;
  private simTicks = 0;
  private readonly bySystem = new Map<string, number>();

  constructor(folder: GUI, view: GameRenderer, game: Game) {
    this.view = view;
    this.game = game;
    const s = this.stats;
    folder.add(s, 'fps').listen().disable();
    folder.add(s, 'frameMs').name('frame ms (avg)').listen().disable();
    folder.add(s, 'worstMs').name('frame ms (worst)').listen().disable();
    folder.add(s, 'simMs').name('sim ms / tick').listen().disable();
    folder.add(s, 'simTop').name('slowest systems').listen().disable();
    folder.add(s, 'drawCalls').name('draw calls').listen().disable();
    folder.add(s, 'triangles').listen().disable();
    folder.add(s, 'geometries').listen().disable();
    folder.add(s, 'textures').listen().disable();
    folder.add(s, 'programs').name('shader programs').listen().disable();
    const ctx = view.ctx;
    const quality = {
      get pixelRatio(): number {
        return ctx.pixelRatioCap;
      },
      set pixelRatio(v: number) {
        ctx.pixelRatioCap = v;
      },
      get shadows(): boolean {
        return view.shadows;
      },
      set shadows(v: boolean) {
        view.shadows = v;
      },
    };
    folder.add(quality, 'pixelRatio', 0.5, 2, 0.25).name(`pixel ratio cap (device ${devicePixelRatio})`);
    folder.add(quality, 'shadows').name('sun shadows');
    folder.add({ s64: stress(64) }, 's64').name('load stress station (64×64)');
    folder.add({ s96: stress(96) }, 's96').name('load stress station (96×96)');
    folder.add({ saved: stress('saved') }, 'saved').name('resume saved stress station');
    folder.add({ normal: () => (location.href = location.pathname) }, 'normal').name('back to normal game');
  }

  /** Call after each sim step with its duration. */
  simStep(ms: number): void {
    this.sim += ms;
    this.simTicks++;
    for (const [id, t] of this.game.sim.systems.timings) this.bySystem.set(id, (this.bySystem.get(id) ?? 0) + t);
  }

  /** Call once per rendered frame (after rendering). */
  frame(frameDtMs: number): void {
    this.acc += frameDtMs;
    this.frames++;
    this.worst = Math.max(this.worst, frameDtMs);
    if (this.acc < 500) return;
    const s = this.stats;
    s.fps = Math.round((this.frames * 1000) / this.acc);
    s.frameMs = round(this.acc / this.frames);
    s.worstMs = round(this.worst);
    s.simMs = this.simTicks ? round(this.sim / this.simTicks) : 0;
    s.simTop = [...this.bySystem]
      .toSorted((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([id, t]) => `${id} ${(t / Math.max(1, this.simTicks)).toFixed(1)}`)
      .join(', ');
    const info = this.view.ctx.renderer.info;
    s.drawCalls = this.view.ctx.frameInfo.calls;
    s.triangles = this.view.ctx.frameInfo.triangles;
    s.geometries = info.memory.geometries;
    s.textures = info.memory.textures;
    s.programs = info.programs?.length ?? 0;
    this.acc = 0;
    this.frames = 0;
    this.worst = 0;
    this.sim = 0;
    this.simTicks = 0;
    this.bySystem.clear();
  }
}

function round(v: number): number {
  return Math.round(v * 100) / 100;
}
