/**
 * A cheap hash of everything that matters in a game, to detect co-op peers drifting apart. Covers
 * the tick, RNG, every saved component and section, and body positions and velocities. Rapier's
 * solver internals are left out (exporting them is slow): a difference there shows up in the
 * bodies soon after.
 *
 * Two games hash the same if they'd save the same JSON, so -0 counts as 0, and NaN and
 * infinities as null.
 */
import type { Game } from '../game/game';
import { STATE_STRIDE } from '../sim/physics/physicsWorld';
import { queryEntities } from '../sim/ecs/world';

const f64 = new Float64Array(1);
const u32 = new Uint32Array(f64.buffer);

class Hasher {
  private h = 0x9747b28c | 0;

  word(v: number): void {
    let k = Math.imul(v, 0xcc9e2d51);
    k = (k << 15) | (k >>> 17);
    let h = this.h ^ Math.imul(k, 0x1b873593);
    h = (h << 13) | (h >>> 19);
    this.h = (Math.imul(h, 5) + 0xe6546b64) | 0;
  }

  num(v: number): void {
    if (!Number.isFinite(v)) return this.word(0x7ff);
    f64[0] = v + 0; // -0 + 0 is 0
    this.word(u32[0]!);
    this.word(u32[1]!);
  }

  str(s: string): void {
    this.word(s.length);
    for (let i = 0; i < s.length; i++) this.word(s.charCodeAt(i));
  }

  value(v: unknown): void {
    if (typeof v === 'number') this.num(v);
    else if (typeof v === 'string') this.str(v);
    else if (typeof v === 'boolean') this.word(v ? 1 : 2);
    else if (v === null || typeof v !== 'object') this.word(0x7ff);
    else if (Array.isArray(v)) {
      this.word(v.length);
      for (const x of v) this.value(x);
    } else {
      for (const k in v) {
        const x = (v as Record<string, unknown>)[k];
        if (x === undefined) continue;
        this.str(k);
        this.value(x);
      }
      this.word(3);
    }
  }

  get result(): number {
    let h = this.h;
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    return (h ^ (h >>> 16)) >>> 0;
  }
}

/** Hash of a game's state between two steps (uint32). */
export function hashGame(game: Game): number {
  const { sim, physics } = game;
  const h = new Hasher();
  h.num(sim.tick);
  h.value(sim.rng.getState());

  for (const [def, fields] of sim.world.stores) {
    if (!def.serialize) continue;
    h.str(def.name);
    const eids = queryEntities(sim.world, [def]);
    for (const eid of eids) h.word(eid);
    for (const k of Object.keys(def.schema)) {
      const arr = fields[k]!;
      if (Array.isArray(arr)) for (const eid of eids) h.value(arr[eid] ?? null);
      else for (const eid of eids) h.num(arr[eid] as number);
    }
  }

  for (const [id, section] of sim.getSections()) {
    if (id === 'physics') continue;
    h.str(id);
    h.value(section.save());
  }
  const n = physics.bodyCount;
  for (let s = 0; s < n; s++) {
    h.word(physics.entityAt(s));
    for (let k = 0; k < STATE_STRIDE; k++) h.num(physics.state[s * STATE_STRIDE + k]!);
  }
  return h.result;
}
