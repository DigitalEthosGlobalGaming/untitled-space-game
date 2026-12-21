import { defineEvent } from '../define';

/** Storyteller events. Each references a behaviour module that runs it. */
export const EVENTS = [
  defineEvent({
    id: 'debris_shower',
    name: 'Debris Shower',
    weight: 5,
    cooldownTicks: 20 * 60 * 3,
    tags: ['salvage', 'positive'],
    behaviour: 'event_debris_shower',
    params: { count: 12, durationTicks: 20 * 20 },
  }),
  defineEvent({
    id: 'derelict_drift',
    name: 'Derelict Drifts By',
    weight: 2,
    minTick: 20 * 60 * 5,
    cooldownTicks: 20 * 60 * 8,
    tags: ['salvage', 'positive', 'large'],
    behaviour: 'event_derelict',
    params: { size: 'medium' },
  }),
  defineEvent({
    id: 'solar_flare',
    name: 'Solar Flare',
    weight: 2,
    minTick: 20 * 60 * 10,
    cooldownTicks: 20 * 60 * 10,
    tags: ['power', 'negative'],
    behaviour: 'event_solar_flare',
    params: { durationTicks: 20 * 30, solarMultiplier: 0.3 },
  }),
];
