/**
 * Pure research-graph rules (visibility, availability). State lives in the sim.
 *
 * The tree is hidden by default: a node is visible once ALL of its prerequisites are unlocked (a
 * node with no prerequisites is a root and always visible), plus any extra `revealedBy` gate. So
 * every visible, not-yet-unlocked node can be researched right away.
 */
import type { ContentRegistry } from './registry';
import type { ResearchDef } from './types';

export interface ResearchView {
  isUnlocked(id: string): boolean;
  isItemDiscovered(item: string): boolean;
  /** The parent's test `id` has been passed (optional: views without tests treat it as not passed). */
  isTestPassed?(id: string): boolean;
}

/** Whether a node is visible in the (hidden-by-default) research graph. */
export function isResearchRevealed(def: ResearchDef, view: ResearchView): boolean {
  if (view.isUnlocked(def.id)) return true;
  if (!def.prerequisites.every((p) => view.isUnlocked(p))) return false;
  if (def.revealedBy.length === 0) return true;
  return def.revealedBy.some((rule) =>
    rule.kind === 'nodeUnlocked'
      ? view.isUnlocked(rule.node)
      : rule.kind === 'itemDiscovered'
        ? view.isItemDiscovered(rule.item)
        : (view.isTestPassed?.(rule.test) ?? false),
  );
}

/** Visible and not yet unlocked: can be started or queued. */
export function isResearchAvailable(def: ResearchDef, view: ResearchView): boolean {
  return !view.isUnlocked(def.id) && isResearchRevealed(def, view);
}

export function revealedResearch(registry: ContentRegistry, view: ResearchView): ResearchDef[] {
  return registry.research.all().filter((d) => isResearchRevealed(d, view));
}

/** Nodes that list `id` as a prerequisite (in definition order). */
export function researchChildren(registry: ContentRegistry, id: string): ResearchDef[] {
  return registry.research.all().filter((d) => d.prerequisites.includes(id));
}
