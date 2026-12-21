/**
 * Whole-sim snapshot: ECS + RNG + tick + content version + state sections.
 * Used for save files and (later) the co-op join snapshot.
 */
import type { RngState } from '../core/rng';
import type { Sim } from '../sim/world';
import { restoreEcs, snapshotEcs, type EcsSnapshot } from './ecsSnapshot';

export const SAVE_FORMAT = 1;

export interface SaveSnapshot {
  format: number;
  contentVersion: string;
  tick: number;
  rng: RngState;
  ecs: EcsSnapshot;
  sections: Record<string, unknown>;
}

export function snapshotSim(sim: Sim): SaveSnapshot {
  const sections: Record<string, unknown> = {};
  for (const [id, s] of sim.getSections()) sections[id] = s.save();
  return {
    format: SAVE_FORMAT,
    contentVersion: sim.registry.version,
    tick: sim.tick,
    rng: sim.rng.getState(),
    ecs: snapshotEcs(sim.world),
    sections,
  };
}

export interface LoadOptions {
  /** Load even if the content version differs (default true; warnings are returned). */
  allowVersionMismatch?: boolean;
}

/**
 * Restore a snapshot into an existing Sim built with the same content and
 * behaviours (systems/handlers are code, not state). Returns warnings.
 */
export function loadSnapshot(sim: Sim, snap: SaveSnapshot, opts: LoadOptions = {}): string[] {
  const warnings: string[] = [];
  if (snap.format !== SAVE_FORMAT) throw new Error(`Unsupported save format ${snap.format}`);
  if (snap.contentVersion !== sim.registry.version) {
    const msg = `content version ${snap.contentVersion} != ${sim.registry.version}`;
    if (opts.allowVersionMismatch === false) throw new Error(msg);
    warnings.push(msg);
  }
  const { world, warnings: w } = restoreEcs(snap.ecs, {
    components: sim.components,
    registry: sim.registry,
    capacity: sim.world.capacity,
  });
  warnings.push(...w);
  sim.replaceWorld(world, snap.tick, snap.rng);
  for (const [id, section] of sim.getSections()) {
    if (id in snap.sections) section.load(structuredClone(snap.sections[id]));
    else warnings.push(`section '${id}' missing from save`);
  }
  for (const id of Object.keys(snap.sections)) if (!sim.getSections().has(id)) warnings.push(`unknown section '${id}' skipped`);
  return warnings;
}

export function serializeSnapshot(snap: SaveSnapshot): string {
  return JSON.stringify(snap);
}

export function parseSnapshot(json: string): SaveSnapshot {
  const v = JSON.parse(json) as SaveSnapshot;
  if (typeof v !== 'object' || v === null || typeof v.format !== 'number' || !v.ecs) throw new Error('Not a save snapshot');
  return v;
}
