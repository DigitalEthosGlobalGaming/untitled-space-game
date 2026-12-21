import type { CoopSession } from '../../net/session';
import type { StepDriver } from '../session';

/** Runs a GameSession from a co-op session: its clock, its steps, its way out for commands. */
export function coopDriver(net: CoopSession): StepDriver {
  return {
    background: true,
    frame: () => {
      net.update();
      return net.alpha;
    },
    send: (cmd) => net.dispatch(cmd),
    dispose: () => net.close(),
  };
}

/** Holds the game still (a guest deciding what to do after the host left). */
export const FROZEN_DRIVER: StepDriver = { frame: () => 1, send: () => undefined };
