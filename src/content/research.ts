/**
 * Pure research-graph rules (visibility, availability). State lives in the sim.
 */
import type { ContentRegistry } from './registry';
import type { ResearchDef } from './types';

export interface ResearchView {
  isUnlocked(id: string): boolean;
  isItemDiscovered(item: string): boolean;
}

/** Whether a node is visible in the (hidden-by-default) research graph. */
export function isResearchRevealed(def: ResearchDef, view: ResearchView): boolean {
  if (view.isUnlocked(def.id)) return true;
  for (const rule of def.revealedBy) {
    switch (rule.kind) {
      case 'start':
        return true;
      case 'prerequisiteUnlocked':
        if (def.prerequisites.some((p) => view.isUnlocked(p))) return true;
        break;
      case 'nodeUnlocked':
        if (view.isUnlocked(rule.node)) return true;
        break;
      case 'itemDiscovered':
        if (view.isItemDiscovered(rule.item)) return true;
        break;
    }
  }
  return false;
}

/** All prerequisites unlocked and not yet unlocked itself. */
export function isResearchAvailable(def: ResearchDef, view: ResearchView): boolean {
  return !view.isUnlocked(def.id) && def.prerequisites.every((p) => view.isUnlocked(p));
}

export function revealedResearch(registry: ContentRegistry, view: ResearchView): ResearchDef[] {
  return registry.research.all().filter((d) => isResearchRevealed(d, view));
}
