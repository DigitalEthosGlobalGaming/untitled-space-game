/**
 * ECS snapshot: entity index + per-component SoA data as JSON-able arrays.
 * Def-ref fields are written as string ids, so saves survive content
 * reordering; object fields are deep-copied.
 */
import type { ComponentDef } from '../sim/ecs/component';
import {
  addComponent,
  createEcsWorld,
  despawn,
  hasComponent,
  registerComponent,
  spawn,
  type EcsWorld,
} from '../sim/ecs/world';
import type { ContentRegistry } from '../content/registry';

export type JsonValue = null | boolean | number | string | JsonValue[] | { [k: string]: JsonValue };

export interface ComponentSnapshot {
  eids: number[];
  /** field name -> value per eid (same order as eids). */
  fields: Record<string, unknown[]>;
}

export interface EcsSnapshot {
  /** bitECS entity index: dense order (alive first, then recycle order). */
  dense: number[];
  aliveCount: number;
  maxId: number;
  components: Record<string, ComponentSnapshot>;
}

export function snapshotEcs(world: EcsWorld): EcsSnapshot {
  const idx = world.entityIndex;
  const alive = idx.dense.slice(0, idx.aliveCount);
  const components: Record<string, ComponentSnapshot> = {};
  for (const [def, s] of world.stores) {
    if (!def.serialize) continue;
    const eids = alive.filter((e) => hasComponent(world, e, def)).sort((a, b) => a - b);
    const fields: Record<string, unknown[]> = {};
    for (const [k, spec] of Object.entries(def.schema)) {
      const arr = s[k]!;
      if (typeof spec === 'string') {
        fields[k] = eids.map((e) => (arr as Float64Array)[e]!);
      } else if (spec.kind === 'def') {
        const table = world.registry?.table(spec.of);
        fields[k] = eids.map((e) => {
          const i = (arr as Int32Array)[e]!;
          if (i < 0) return null;
          if (!table) throw new Error('snapshotEcs: world has no registry for def-ref fields');
          return table.at(i).id;
        });
      } else {
        fields[k] = eids.map((e) => {
          const v = (arr as unknown[])[e];
          return v === undefined ? null : structuredClone(v);
        });
      }
    }
    components[def.name] = { eids, fields };
  }
  return { dense: [...idx.dense], aliveCount: idx.aliveCount, maxId: idx.maxId, components };
}

export interface RestoreEcsOptions {
  components: readonly ComponentDef[];
  registry?: ContentRegistry;
  capacity?: number;
}

export interface RestoreEcsResult {
  world: EcsWorld;
  /** Non-fatal problems (unknown components / def ids). */
  warnings: string[];
}

/** Build a new world from a snapshot. Entity ids (and recycle order) are preserved. */
export function restoreEcs(snap: EcsSnapshot, opts: RestoreEcsOptions): RestoreEcsResult {
  const warnings: string[] = [];
  const world = createEcsWorld({ components: opts.components, registry: opts.registry, capacity: opts.capacity });
  const byName = new Map(opts.components.map((c) => [c.name, c]));

  // Recreate ids 1..maxId, then remove the dead ones so bitECS internals agree.
  const alive = new Set(snap.dense.slice(0, snap.aliveCount));
  for (let i = 0; i < snap.maxId; i++) spawn(world);
  for (let id = 1; id <= snap.maxId; id++) if (!alive.has(id)) despawn(world, id);
  // Then restore exact dense order so future spawns recycle identically.
  const idx = world.entityIndex;
  idx.dense.length = 0;
  idx.dense.push(...snap.dense);
  idx.sparse.length = 0;
  snap.dense.forEach((id, i) => (idx.sparse[id] = i));
  idx.aliveCount = snap.aliveCount;
  idx.maxId = snap.maxId;

  for (const [name, cs] of Object.entries(snap.components)) {
    const def = byName.get(name);
    if (!def) {
      warnings.push(`unknown component '${name}' skipped`);
      continue;
    }
    const s = registerComponent(world, def) as unknown as Record<string, unknown>;
    cs.eids.forEach((eid, i) => {
      if (!alive.has(eid)) {
        warnings.push(`component '${name}' on dead entity ${eid} skipped`);
        return;
      }
      addComponent(world, eid, def);
      for (const [k, spec] of Object.entries(def.schema)) {
        const values = cs.fields[k];
        if (!values) continue;
        const v = values[i];
        const arr = s[k];
        if (typeof spec === 'string') {
          (arr as Float64Array)[eid] = typeof v === 'number' ? v : 0;
        } else if (spec.kind === 'def') {
          if (v === null || v === undefined) (arr as Int32Array)[eid] = -1;
          else {
            const table = opts.registry?.table(spec.of);
            if (table?.has(v as string)) (arr as Int32Array)[eid] = table.indexOf(v as string);
            else {
              warnings.push(`unknown ${spec.of} '${String(v)}' on entity ${eid}`);
              (arr as Int32Array)[eid] = -1;
            }
          }
        } else {
          (arr as unknown[])[eid] = v === null ? undefined : structuredClone(v);
        }
      }
    });
  }
  return { world, warnings };
}
