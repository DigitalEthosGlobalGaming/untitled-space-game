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
  'combustion_generator',
  'recycler',
  'power_node',
  'power_producer',
  'power_storage',
  'charger',
  'o2_producer',
  'robot_power',
  'drone',
  'event_debris_shower',
  'event_derelict',
  'event_solar_flare',
  'event_debris_storm',
  'event_derelict_signal',
  'event_power_surge',
] as const;

export function createBaseBehaviours(): BehaviourRegistry {
  const reg = new BehaviourRegistry();
  for (const id of BASE_BEHAVIOUR_IDS) reg.define(id, noopBehaviour(id));
  return reg;
}
