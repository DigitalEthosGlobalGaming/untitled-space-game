export * from './types';
export * from './define';
export * from './registry';
export * from './modifiers';
export * from './behaviours';
export * from './loot';
export { baseContent, BASE_CONTENT_VERSION, BASE_BEHAVIOUR_IDS, createBaseBehaviours } from './base';

import { baseContent, createBaseBehaviours } from './base';
import type { BehaviourRegistry } from './behaviours';
import { createRegistry, type ContentRegistry } from './registry';

/** Base registry + behaviours, validated. */
export function loadBaseContent(): { registry: ContentRegistry; behaviours: BehaviourRegistry } {
  const behaviours = createBaseBehaviours();
  const registry = createRegistry([baseContent], { behaviourIds: behaviours.ids() });
  return { registry, behaviours };
}
export * from './research';
