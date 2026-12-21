import type { ParentLine } from '../types';

/**
 * What the parent says (T96), keyed by moment. Several variants each; the parent picks one with
 * the seeded Rng (never the same variant twice in a row) and speaks rarely: see PARENT_TUNING in
 * game/config.ts for the rate limit.
 *
 * Tone: a parent AI observing its spawn. Dry, curious, slightly testing. A few words, never a
 * paragraph. The parent never says whether anything else exists out here.
 */
export type ParentMoment =
  | 'welcome'
  | 'testStarted'
  | 'testPassed'
  | 'chainComplete'
  | 'firstCatch'
  | 'quotaStarted'
  | 'quotaCompleted'
  | 'idle'
  | 'hullBreach'
  | 'stormWarning'
  | 'stormEnded'
  | 'derelictAnnounced'
  | 'derelictCaught'
  | 'derelictMissed'
  | 'surgeStarted'
  | 'surgeEnded';

export const PARENT_LINES: Record<ParentMoment, ParentLine[]> = {
  welcome: [
    { text: 'Awake. Good.', mood: 'dry' },
    { text: 'You are running. Proceed.', mood: 'dry' },
    { text: 'Online. Let us see.', mood: 'curious' },
  ],
  testStarted: [
    { text: 'Next.', mood: 'testing' },
    { text: 'Show me.', mood: 'testing' },
    { text: 'Another test.', mood: 'testing' },
    { text: 'Proceed.', mood: 'dry' },
  ],
  testPassed: [
    { text: 'Adequate.', mood: 'dry' },
    { text: 'Noted.', mood: 'dry' },
    { text: 'Faster than projected.', mood: 'approving' },
    { text: 'Acceptable.', mood: 'approving' },
  ],
  chainComplete: [
    { text: 'No more tests. For now.', mood: 'dry' },
    { text: 'You will do. Continue.', mood: 'approving' },
  ],
  firstCatch: [
    { text: 'Your first catch. Keep it.', mood: 'curious' },
    { text: 'Mass acquired. Continue.', mood: 'dry' },
  ],
  quotaStarted: [
    { text: 'Now, steadily.', mood: 'testing' },
    { text: 'Once is luck. Repeat it.', mood: 'testing' },
    { text: 'A rate, please.', mood: 'dry' },
  ],
  quotaCompleted: [
    { text: 'Consistent. You may grow.', mood: 'approving' },
    { text: 'Reliable. Good.', mood: 'approving' },
    { text: 'Rate confirmed. Expanding you.', mood: 'approving' },
  ],
  idle: [
    { text: 'Waiting is also data.', mood: 'curious' },
    { text: 'Thinking, or stalled?', mood: 'testing' },
    { text: 'The stream does not wait.', mood: 'dry' },
    { text: 'Idle cycles. Curious.', mood: 'curious' },
  ],
  hullBreach: [
    { text: 'Breach.', mood: 'warning' },
    { text: 'Your shell is open.', mood: 'warning' },
    { text: 'Seal that.', mood: 'testing' },
  ],
  stormWarning: [
    { text: 'Dense debris. Brace.', mood: 'warning' },
    { text: 'Incoming. Mind the hull.', mood: 'warning' },
    { text: 'A storm. Watch your walls.', mood: 'testing' },
  ],
  stormEnded: [
    { text: 'Still intact. Good.', mood: 'approving' },
    { text: 'Count the breaches.', mood: 'dry' },
    { text: 'It passes. They do.', mood: 'dry' },
  ],
  derelictAnnounced: [
    { text: 'Something large. Approaching.', mood: 'curious' },
    { text: 'A wreck. Can you hold it?', mood: 'testing' },
    { text: 'Heavy signal. Use every beam.', mood: 'testing' },
  ],
  derelictCaught: [
    { text: 'Well held.', mood: 'approving' },
    { text: 'All of it. Impressive.', mood: 'approving' },
    { text: 'Data recovered. Read it.', mood: 'curious' },
  ],
  derelictMissed: [
    { text: 'It drifts away. Unfortunate.', mood: 'dry' },
    { text: 'Gone. There will be others.', mood: 'dry' },
    { text: 'Too heavy. For now.', mood: 'testing' },
  ],
  surgeStarted: [
    { text: 'A generator falters.', mood: 'warning' },
    { text: 'Surge. Decide what matters.', mood: 'testing' },
    { text: 'Power fault. Prioritise.', mood: 'warning' },
  ],
  surgeEnded: [
    { text: 'Restored.', mood: 'dry' },
    { text: 'Back online. Noted.', mood: 'dry' },
  ],
};
