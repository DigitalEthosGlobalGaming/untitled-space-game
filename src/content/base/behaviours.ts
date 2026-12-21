import { BehaviourRegistry, noopBehaviour } from '../behaviours';

/**
 * Every behaviour id referenced by base content. Placeholders are no-ops;
 * feature modules swap in the real thing with
 * `behaviours.define(id, factory, { replace: true })`.
 */
export const BASE_BEHAVIOUR_IDS = [
  'core',
  'tractor_beam',
  'storage',
  'crafter',
  'smelter',
  'power_node',
  'power_producer',
  'power_storage',
  'charger',
  'o2_producer',
  'robot_power',
  'hauler',
  'builder',
  'event_debris_shower',
  'event_derelict',
  'event_solar_flare',
] as const;

export function createBaseBehaviours(): BehaviourRegistry {
  const reg = new BehaviourRegistry();
  for (const id of BASE_BEHAVIOUR_IDS) reg.define(id, noopBehaviour(id));
  return reg;
}
