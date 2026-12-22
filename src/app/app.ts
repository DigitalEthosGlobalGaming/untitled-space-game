/**
 * The app shell: main menu, one game session at a time, and the pause menu over it.
 *
 * Menu -> game happens in the page (the menu stays up until the game can draw). Every way out of
 * a running game saves, disposes the session and reloads the page into the next thing
 * (intent.ts).
 */
import { AudioLevels } from '../audio/levels';
import { MenuAudio } from '../audio/menuAudio';
import { loadBaseContent } from '../content';
import type { LoadReport } from '../game/loadGame';
import { STRESS_DEFAULT_SIZE } from '../game/stress';
import { initRapier } from '../sim/physics/rapier';
import { NET_TUNING } from '../game/config';
import { ClientSession } from '../net/clientSession';
import { HostSession } from '../net/hostSession';
import { MenuScene } from '../render/menuScene';
import { IdbBackend } from '../save/idbBackend';
import { MemoryBackend, SaveStore, STRESS_SLOT, type SaveMeta } from '../save/store';
import { SettingsStore } from '../settings/settings';
import { CoopHud } from '../ui/coop/coopHud';
import { h } from '../ui/menus/dom';
import { mainScreen, pauseScreen } from '../ui/shell/mainScreens';
import { MenuShell, type Screen } from '../ui/shell/menuShell';
import { hostGoneScreen, hostScreen, joinScreen, multiplayerScreen, playersScreen } from '../ui/shell/multiplayerScreens';
import { savesScreen } from '../ui/shell/savesScreen';
import { settingsScreen } from '../ui/shell/settingsScreen';
import { BUILD } from './coop/build';
import { CoopGame } from './coop/coopGame';
import { InviteFlow } from './coop/inviteFlow';
import { JoinFlow } from './coop/joinFlow';
import { PlayerProfile } from './coop/profile';
import { lobbyText } from './coop/text';
import { reloadInto, takeIntent, type Intent } from './intent';
import { HostLobby } from './net/hostLobby';
import { codeFromHash, showCode } from './net/joinCode';
import { joinLobby } from './net/joinLobby';
import { hostPeer, joinPeer } from './net/webrtc';
import { GameSession } from './session';
import { guestIdentity, saveGuestCopy, startFromSlot, startNew, startScene, startStress, stressFromUrl, type StartedGame } from './startGame';

/** A game to play, and with whom: alone, open to others (with a password, or ''), or as a guest of the host behind `client`. */
type Start = StartedGame & { host?: { password: string }; client?: ClientSession };

const TOAST_MS = 9000;
const MENU_BLOOM = 1;
/** Beat of the join screen's connection (ms); the running game has its own clock. */
const JOIN_TICK_MS = 100;
/** Time for our goodbye to reach the others before the page goes away (ms). */
const GOODBYE_MS = 200;
/** Without the lobby service, only devices on one network can reach each other. */
const LOCAL_ONLY = NET_TUNING.stunServers.length === 0;

export async function startApp(container: HTMLElement): Promise<void> {
  const app = new App(container);
  await app.boot();
}

function storage(): Storage | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

class App {
  private readonly container: HTMLElement;
  private readonly settings = new SettingsStore(storage());
  private readonly levels = new AudioLevels();
  private readonly profile = new PlayerProfile(storage());
  private saves = new SaveStore(new MemoryBackend());
  /** Why saves can't be kept, or null. */
  private noSaves: string | null = null;
  private session: GameSession | null = null;
  private coop: CoopGame | null = null;
  private main: { shell: MenuShell; close(): void } | null = null;
  private starting = false;
  /** Set while a game runs: take its pause menu down; leave it for something else. */
  private closePause: (() => void) | null = null;
  private leaveSession: ((intent: Intent, save?: boolean) => Promise<void>) | null = null;

  constructor(container: HTMLElement) {
    this.container = container;
  }

  async boot(): Promise<void> {
    const intent = takeIntent();
    const invited = this.takeJoinLink();
    window.addEventListener('hashchange', () => this.followJoinLink());
    try {
      this.saves = new SaveStore(await IdbBackend.open());
    } catch (e) {
      console.warn('saves unavailable', e);
      this.noSaves = `Saves are unavailable${e instanceof Error && e.message ? ` (${e.message})` : ''}. Progress will not be kept.`;
    }
    Object.assign(window as unknown as Record<string, unknown>, { saves: this.saves });

    const stress = stressFromUrl(location.search);
    if (stress !== null) {
      const saved = stress === 'saved' && (await this.saves.load(STRESS_SLOT).catch(() => undefined)) !== undefined;
      return this.play(() => (saved ? startFromSlot(this.saves, STRESS_SLOT) : startStress(stress === 'saved' ? STRESS_DEFAULT_SIZE : stress)));
    }
    if (intent?.kind === 'new') return this.play(() => startNew(this.saves));
    if (intent?.kind === 'scene') return this.play(() => startScene(intent.id));
    if (intent?.kind === 'load') return this.play(() => startFromSlot(this.saves, intent.slot));
    await this.openMain(intent?.notice);
    if (invited !== null) this.openJoin(invited);
  }

  // ------------------------------------------------------------------ join links

  /** The code from a join link, or null. It is taken out of the address, so a reload doesn't join again. */
  private takeJoinLink(): string | null {
    const code = codeFromHash(location.hash);
    if (code !== null) history.replaceState(history.state, '', location.pathname + location.search);
    return code;
  }

  /** A join link was opened in this tab while the game was already here. */
  private followJoinLink(): void {
    const code = this.takeJoinLink();
    if (code === null) return;
    if (this.main && !this.starting) this.openJoin(code);
    else this.toast('Go to the main menu first, then open the link again.');
  }

  /** The join screen with the code filled in. Connecting is up to the player. */
  private openJoin(code: string): void {
    const shell = this.main?.shell;
    if (!shell) return;
    this.pushJoin(shell, code);
    if (!code) shell.notice('That link has no valid join code.', true);
  }

  /** Start a game and take the menu down once it can draw. Falls back to the main menu. */
  async play(make: () => Promise<Start>): Promise<void> {
    if (this.starting || this.session) return;
    this.starting = true;
    let guest: ClientSession | undefined;
    const loading = this.main ? null : h('div', 'shell-loading', 'Loading');
    if (loading) this.container.append(loading);
    this.main?.shell.busy('Loading');
    try {
      const { game, who, report, host, client, scene } = await make();
      guest = client;
      const session = await GameSession.create({
        container: this.container,
        game,
        who: { ...who },
        settings: this.settings,
        levels: this.levels,
        saves: client || scene !== undefined ? null : this.keptSaves,
        playerId: client?.playerId,
      });
      this.session = session;
      this.main?.close();
      this.attachPauseMenu(session, scene);
      if (client) this.playAsGuest(session, client);
      else if (host) this.hostFromMenu(session, host.password);
      session.start();
      if (this.noSaves !== null && !client) this.toast(this.noSaves);
      if (report) this.tellLoad(report);
    } catch (e) {
      console.error('could not start the game', e);
      guest?.close();
      const text = 'That game could not be started. Its save was left as it is.';
      if (this.main) {
        this.main.shell.busy(null);
        this.main.shell.notice(text, true);
      } else await this.openMain(text);
    } finally {
      loading?.remove();
      this.starting = false;
    }
  }

  /** Where games can be saved, or null. */
  private get keptSaves(): SaveStore | null {
    return this.noSaves === null ? this.saves : null;
  }

  // ------------------------------------------------------------------ co-op

  /** Let others join a running game. Does nothing if they already can. */
  private openToOthers(session: GameSession): CoopGame {
    if (this.coop) return this.coop;
    const net = new HostSession(session.game, { name: this.profile.name, build: BUILD });
    net.onDesync = (id, step) => console.warn(`co-op: ${id} differs at step ${step}; sending a fresh copy`);
    const invites = new InviteFlow({ connect: (signalling, signal) => hostPeer(signalling, { signal }), accept: (link) => net.accept(link) });
    const lobby = new HostLobby({ admit: (link) => net.accept(link) });
    this.coop = new CoopGame({ session, net, lobby, invites, hud: new CoopHud(this.container) });
    return this.coop;
  }

  /** Open the lobby along with the game, and say how others get in. */
  private hostFromMenu(session: GameSession, password: string): void {
    const lobby = this.openToOthers(session).lobby!;
    lobby.setPassword(password);
    // The Players screen takes over `onChange` if it is opened first; it shows all this itself.
    lobby.onChange = () => {
      const s = lobby.state;
      if (s.step === 'opening') return;
      lobby.onChange = null;
      if (s.step === 'open') this.toast(`Join code ${showCode(s.code)}. It is also in the menu, under Players.`);
      else if (s.problem) this.toast(`${lobbyText(s.problem)} Try again from the menu, under Players.`);
    };
    lobby.open();
  }

  private playAsGuest(session: GameSession, net: ClientSession): void {
    const gone = (why: string, stay: boolean): void => {
      this.coop = null;
      this.hostGone(session, why, stay);
    };
    const coop = new CoopGame({
      session,
      net,
      hud: new CoopHud(this.container),
      onClosed: gone,
      onBroken: (e) => {
        console.error('could not rebuild the view', e);
        this.coop?.end();
        net.close();
        gone('The view could not be rebuilt.', false);
      },
    });
    // The host may have gone while the view was loading.
    this.coop = coop.ended ? null : coop;
  }

  /** A guest's connection is over. The game holds still until they choose. */
  private hostGone(session: GameSession, why: string, canStay: boolean): void {
    this.closePause?.();
    const shell = new MenuShell(this.container, 'pause');
    session.setMenuOpen(true);
    const leave = (): void => void this.leaveSession?.({ kind: 'menu' }, false);
    const stay = async (): Promise<void> => {
      shell.busy('Loading');
      try {
        await session.becomeOwn(this.keptSaves);
      } catch (e) {
        console.error('could not go on alone', e);
        return leave();
      }
      shell.dispose();
      session.setMenuOpen(false);
      this.toast(this.noSaves ?? `This is your own game now: “${session.who.name}”.`);
    };
    shell.open(hostGoneScreen(why, { stay: canStay ? () => void stay() : null, leave }));
  }

  private playersMenu(session: GameSession, shell: MenuShell): Screen {
    return playersScreen({
      ...this.menuHost(shell),
      profile: this.profile,
      localOnly: LOCAL_ONLY,
      players: () => this.coop?.rows() ?? [],
      isOpen: () => this.coop !== null,
      hasRoom: () => this.coop?.net.role === 'host' && this.coop.net.hasRoom,
      open:
        this.coop?.net.role === 'client'
          ? null
          : () => {
              const { lobby, invites } = this.openToOthers(session);
              return { lobby: lobby!, invites: invites! };
            },
      kick: (id) => {
        if (this.coop?.net.role === 'host') this.coop.net.kick(id);
      },
    });
  }

  private pushMultiplayer(shell: MenuShell): void {
    const host = (password: string, make: () => Promise<StartedGame>): void => void this.play(async () => ({ ...(await make()), host: { password } }));
    const load = (password: string) => (meta: SaveMeta): void => host(password, () => startFromSlot(this.saves, meta.slot));
    shell.push(
      multiplayerScreen({
        host: () =>
          shell.push(
            hostScreen({
              profile: this.profile,
              newGame: (password) => host(password, () => startNew(this.saves)),
              load: (password) => shell.push(savesScreen('load', { saves: this.saves, load: load(password), ...this.menuHost(shell) })),
            }),
          ),
        join: () => this.pushJoin(shell, ''),
      }),
    );
  }

  private pushJoin(shell: MenuShell, code: string): void {
    shell.push(joinScreen(this.joinFlow(), { ...this.menuHost(shell), profile: this.profile, code: code && showCode(code), localOnly: LOCAL_ONLY }));
  }

  private joinFlow(): JoinFlow {
    const flow = new JoinFlow({
      lobby: async (code, askPassword, signal) => {
        await initRapier();
        return joinLobby(code, { askPassword, signal });
      },
      connect: async (signalling, signal) => {
        await initRapier();
        return joinPeer(signalling, { signal });
      },
      createSession: (link) => new ClientSession(link, { name: this.profile.name, build: BUILD, contentVersion: loadBaseContent().registry.version, gameOptions: { now: () => performance.now() } }),
      every: (tick) => {
        const timer = setInterval(tick, JOIN_TICK_MS);
        return () => clearInterval(timer);
      },
    });
    flow.onReady = (client) => {
      const who = guestIdentity(client.players[0]?.name ?? 'Host');
      void this.play(() => Promise.resolve({ game: client.game!, who, client })).then(() => {
        if (!this.session) flow.fail('The station could not be shown.');
      });
    };
    return flow;
  }

  // ------------------------------------------------------------------ main menu

  private readonly latest = async (): Promise<SaveMeta | null> => {
    try {
      return (await this.saves.list()).find((m) => m.kind !== 'stress') ?? null;
    } catch (e) {
      console.warn('saves could not be read', e);
      return null;
    }
  };

  private async openMain(notice?: string): Promise<void> {
    const layer = h('div', 'menu-layer');
    this.container.append(layer);
    let scene: MenuScene | null = null;
    let unwatch = (): void => undefined;
    try {
      const s = new MenuScene(layer);
      scene = s;
      unwatch = this.settings.watch(({ graphics }) => {
        s.ctx.pixelRatioCap = graphics.pixelRatioCap;
        s.ctx.bloomOn = graphics.bloom;
        s.ctx.bloom.intensity = MENU_BLOOM;
      });
      s.start();
    } catch (e) {
      console.warn('menu view failed', e);
    }
    const shell = new MenuShell(layer, 'main');
    const audio = new MenuAudio(shell.root, this.levels);
    this.main = {
      shell,
      close: () => {
        this.main = null;
        audio.dispose();
        shell.dispose();
        unwatch();
        scene?.dispose();
        layer.remove();
      },
    };
    const load = (meta: SaveMeta): void => void this.play(() => startFromSlot(this.saves, meta.slot));
    shell.open(
      mainScreen(
        await this.latest(),
        {
          multiplayer: () => this.pushMultiplayer(shell),
          resume: load,
          newGame: () => void this.play(() => startNew(this.saves)),
          load: () => shell.push(savesScreen('load', { saves: this.saves, load, ...this.menuHost(shell) })),
          settings: () => this.pushSettings(shell),
        },
        this.latest,
      ),
    );
    if (notice || this.noSaves) shell.notice(notice ?? this.noSaves, true);
  }

  private menuHost(shell: MenuShell) {
    return {
      refocus: () => shell.focusFirst(),
      notice: (text: string | null, bad?: boolean) => shell.notice(text, bad),
    };
  }

  private pushSettings(shell: MenuShell): void {
    shell.push(settingsScreen(this.settings, this.levels, () => shell.focusFirst()));
  }

  // ------------------------------------------------------------------ pause menu

  private attachPauseMenu(session: GameSession, scene?: string): void {
    const shell = new MenuShell(this.container, 'pause');
    const { saves } = this;
    let leaving = false;
    /** The last try to leave could not save: the next one leaves anyway. */
    let forced = false;

    const close = (): void => {
      shell.close();
      session.setMenuOpen(false);
      forced = false;
    };
    const leave = async (intent: Intent, save = true): Promise<void> => {
      if (leaving) return;
      leaving = true;
      if (save && session.saves !== null && !forced) {
        shell.busy('Saving');
        if (!(await session.autosave())) {
          forced = true;
          leaving = false;
          shell.busy(null);
          shell.notice('Could not save. Choose again to leave without saving.', true);
          return;
        }
      }
      shell.busy('Loading');
      session.stopSaving();
      const others = (this.coop?.net.players.length ?? 1) > 1;
      this.coop?.end();
      this.coop = null;
      try {
        session.dispose();
      } catch (e) {
        // The reload cleans up whatever is left.
        console.warn('session teardown', e);
      }
      if (others) await new Promise((resolve) => setTimeout(resolve, GOODBYE_MS));
      reloadInto(intent);
    };

    const host = () => ({
      saves,
      ...this.menuHost(shell),
      ownSlot: session.slot,
      renamed: (slot: string, name: string) => {
        if (slot === session.slot) session.who.name = name;
      },
      // Going back to this game's own autosave: saving first would replace it.
      load: (m: SaveMeta) => void leave({ kind: 'load', slot: m.slot }, m.slot !== session.slot),
    });
    const save = async (to: { name: string } | { slot: string }): Promise<void> => {
      const snap = session.snapshot();
      if (this.coop?.net.role === 'client') await saveGuestCopy(saves, session.who, 'name' in to ? to.name : '', snap);
      else if ('slot' in to) await saves.overwrite(to.slot, session.who, snap);
      else await saves.saveNew(session.who, to.name, snap);
      shell.notice('Saved');
    };

    shell.onExit = close;
    session.onMenu = () => {
      if (shell.isOpen || leaving) return;
      session.setMenuOpen(true);
      const others = (this.coop?.net.players.length ?? 1) - 1;
      const guest = this.coop?.net.role === 'client';
      const lobby = this.coop?.lobby?.state;
      shell.open(
        pauseScreen({
          pauses: others === 0,
          resume: close,
          guest,
          save: this.noSaves === null && scene === undefined ? () => shell.push(savesScreen('save', { ...host(), save, name: session.who.name, onlyNew: guest })) : null,
          players: () => shell.push(this.playersMenu(session, shell)),
          playersDetail: others > 0 ? `${others + 1} playing` : lobby?.step === 'open' ? `Code ${showCode(lobby.code)}` : 'Invite others',
          load: () => shell.push(savesScreen('load', host())),
          settings: () => this.pushSettings(shell),
          mainMenu: () => void leave({ kind: 'menu' }),
        }),
      );
    };
    this.closePause = close;
    this.leaveSession = leave;
    // Say goodbye when the page goes. The session writes its last autosave on the same event.
    window.addEventListener('pagehide', () => {
      const { coop } = this;
      this.coop = null;
      coop?.end();
      coop?.net.close();
    });
    session.onSaveProblem = (problem) => this.toast(problem ?? 'Autosave works again');
    // A co-op guest has the host's game to stay in.
    session.onScene = (id) => {
      if (!this.coop) void leave({ kind: 'scene', id });
    };
    session.onWipe = () => {
      // Not with others in the game; a guest has nothing here to wipe.
      if (leaving || this.coop) return;
      leaving = true;
      session.stopSaving();
      if (scene !== undefined) return reloadInto({ kind: 'scene', id: scene });
      const stress = session.slot === STRESS_SLOT;
      void saves
        .delete(session.slot)
        .catch((e: unknown) => console.warn('wipe failed', e))
        .then(() => (stress ? location.reload() : reloadInto({ kind: 'new' })));
    };
  }

  // ------------------------------------------------------------------ messages

  private tellLoad({ lost }: LoadReport): void {
    if (lost.length === 0) return;
    const names = lost.slice(0, 3).join(', ').replaceAll('_', ' ');
    this.toast(`Older save: some things in it no longer exist (${names}${lost.length > 3 ? ', …' : ''}). ${this.noSaves === null ? 'A backup was kept.' : ''}`);
  }

  private toast(text: string): void {
    const el = h('div', 'app-toast', text);
    el.setAttribute('role', 'status');
    this.container.append(el);
    setTimeout(() => el.remove(), TOAST_MS);
  }
}
