/** What to tell the player about the connection. Pure. */
import { LobbyError, type LobbyProblem } from '../net/lobbyError';
import { CodeError } from '../net/sdpCode';
import type { SessionClosed } from '../../net/session';

/** Why a co-op game ended, for a guest. */
export function closedText({ code, detail }: SessionClosed, host: string): string {
  switch (code) {
    case 'hostLeft':
      return `${host} has left.`;
    case 'left':
      return detail ? `${host} removed you from the game.` : 'You left the game.';
    case 'lost':
      return `Lost the connection to ${host}.`;
    case 'full':
      return 'That game is full.';
    case 'version':
    case 'content':
      return `${host} runs a different version of the game. Reload the page on both sides.`;
    case 'desync':
      return `Your station kept drifting apart from ${host}'s.`;
    case 'slow':
      return 'The connection is too slow.';
    case 'joinFailed':
      return 'The station could not be loaded.';
    default:
      return 'The connection broke.';
  }
}

const PROBLEMS: Record<LobbyProblem, string> = {
  noGame: 'No game with that code. It may be closed to new players.',
  noBroker: 'The service that connects players can’t be reached.',
  noPath: 'Found the game, but could not connect directly. A router or firewall on one side blocks it.',
  timeout: 'No answer in time. Try again.',
  unsupported: 'This browser cannot connect to other players.',
  insecure: 'That game has a password, and this page can’t check it. Open the game through https.',
  password: 'Wrong password.',
  changed: 'The host has just changed the password. Try again.',
  fake: 'That lobby does not know the password either. Check the code with the host.',
  busy: 'Too many players are trying to join. Try again in a moment.',
  closed: 'That game is closed to new players.',
  version: 'The host runs a different version of the game. Reload the page on both sides.',
  lost: 'The connection broke. Try again.',
};

/** Why a lobby can't be opened or entered. */
export function lobbyText(problem: LobbyProblem): string {
  return PROBLEMS[problem];
}

export function connectErrorText(e: unknown): string {
  if (e instanceof LobbyError) return lobbyText(e.problem);
  if (e instanceof CodeError) return e.message;
  if (typeof RTCPeerConnection === 'undefined') return 'This browser cannot connect to other players.';
  return e instanceof Error && e.message === 'Could not reach the other player.' ? e.message : 'Could not connect.';
}

/** A line over the game while something is off; null when all is well. */
export function troubleText(s: { stalled: boolean; resyncing: boolean }, host: string): string | null {
  if (s.resyncing) return `Catching up with ${host}`;
  return s.stalled ? `Waiting for ${host}` : null;
}
