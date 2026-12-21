/** This player's name, kept in localStorage. */
import { cleanName } from '../../net/protocol';

const KEY = 'jev.playerName';

type Store = Pick<Storage, 'getItem' | 'setItem'> | null;

export class PlayerProfile {
  private readonly store: Store;
  private current = '';

  constructor(store: Store) {
    this.store = store;
    try {
      this.current = cleanName(store?.getItem(KEY) ?? '');
    } catch {
      // No storage: nameless until told.
    }
  }

  /** May be empty: the host then calls the player "Player N". */
  get name(): string {
    return this.current;
  }

  set name(name: string) {
    this.current = cleanName(name);
    try {
      this.store?.setItem(KEY, this.current);
    } catch {
      // Kept for this visit only.
    }
  }
}
