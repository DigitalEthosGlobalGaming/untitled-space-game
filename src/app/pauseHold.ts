/**
 * The pause menu's hold on the game: pauses through the normal command and, on release, puts back
 * whatever the player had (a game paused with Space stays paused). A save made meanwhile records
 * the player's own pause state, not the menu's.
 */
import type { SaveSnapshot } from '../save/serializer';

interface PauseSim {
  readonly paused: boolean;
  readonly commands: { peek(): readonly { type: string }[] };
}

/** The pause state once the queued commands have run. */
export function pausedSoon(sim: PauseSim): boolean {
  let paused = sim.paused;
  for (const c of sim.commands.peek()) {
    if (c.type === 'game.pause') paused = true;
    else if (c.type === 'game.resume') paused = false;
  }
  return paused;
}

export class PauseHold {
  /** The player's pause state while held; null when not holding. */
  private before: boolean | null = null;
  private readonly sim: PauseSim;
  private readonly send: (type: 'game.pause' | 'game.resume') => void;

  constructor(sim: PauseSim, send: (type: 'game.pause' | 'game.resume') => void) {
    this.sim = sim;
    this.send = send;
  }

  hold(): void {
    if (this.before !== null) return;
    this.before = pausedSoon(this.sim);
    if (!this.before) this.send('game.pause');
  }

  release(): void {
    if (this.before === false) this.send('game.resume');
    this.before = null;
  }

  /** Put the player's own pause state in a snapshot taken while held. */
  unhold(snap: SaveSnapshot): SaveSnapshot {
    if (this.before === null) return snap;
    const core = snap.sections.core as { paused: boolean };
    const commands = snap.sections.commands as { pending: { type: string }[] };
    return {
      ...snap,
      sections: {
        ...snap.sections,
        core: { ...core, paused: this.before },
        commands: { ...commands, pending: commands.pending.filter((c) => c.type !== 'game.pause' && c.type !== 'game.resume') },
      },
    };
  }
}
