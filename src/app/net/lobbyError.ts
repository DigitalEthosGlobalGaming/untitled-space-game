/** Why a player could not get into a lobby. */
export type LobbyProblem =
  | 'noGame' // nobody has that code
  | 'noBroker' // the service that introduces players can't be reached
  | 'noPath' // both found each other, but no direct connection works (routers, firewalls)
  | 'timeout'
  | 'unsupported' // no WebRTC here
  | 'insecure' // no WebCrypto here, so no password check
  | 'password' // too many wrong ones
  | 'changed' // the password was changed while joining
  | 'fake' // the host didn't know the password either
  | 'busy'
  | 'closed' // to new players
  | 'version'
  | 'lost';

export class LobbyError extends Error {
  readonly problem: LobbyProblem;

  constructor(problem: LobbyProblem) {
    super(`lobby: ${problem}`);
    this.problem = problem;
  }
}
