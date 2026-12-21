import type { ContentPack } from '../types';
import { BUILDINGS } from './buildings';
import { EVENTS } from './events';
import { ITEMS } from './items';
import { QUOTAS } from './quotas';
import { RECIPES } from './recipes';
import { RESEARCH } from './research';
import { ROBOTS } from './robots';
import { DEBRIS, LOOT_TABLES } from './salvage';
import { EJECTA_DEBRIS, EJECTA_LOOT_TABLES } from './ejecta';
import { TESTS } from './tests';

/** Bump when base content changes in a way saves should know about. */
export const BASE_CONTENT_VERSION = '2';

export const baseContent: ContentPack = {
  id: 'base',
  version: BASE_CONTENT_VERSION,
  items: ITEMS,
  buildings: BUILDINGS,
  robots: ROBOTS,
  recipes: RECIPES,
  lootTables: [...LOOT_TABLES, ...EJECTA_LOOT_TABLES],
  debris: [...DEBRIS, ...EJECTA_DEBRIS],
  research: RESEARCH,
  events: EVENTS,
  tests: TESTS,
  quotas: QUOTAS,
};

export { PARENT_LINES, type ParentMoment } from './parentLines';
export { BASE_BEHAVIOUR_IDS, createBaseBehaviours } from './behaviours';
