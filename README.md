# JEV Prototype

Top-down 2.5D space-station management / incremental game (3D models, gameplay on a 2D grid). Browser-only for now.

## Run

```sh
bun install      # Bun 1.5 (https://bun.com)
bun run dev      # dev server
bun run build    # type-check + production build to dist/
bun run test     # tests
```

## Stack

- [Vite](https://vite.dev) + TypeScript (vanilla, no UI framework)
- [three.js](https://threejs.org) for rendering
- [postprocessing](https://github.com/pmndrs/postprocessing) for the effect composer / bloom
- [Rapier](https://rapier.rs) physics via `@dimforge/rapier3d-compat` (WASM embedded; call `await RAPIER.init()` first)
- [howler.js](https://howlerjs.com) for audio
- [PeerJS](https://peerjs.com) to introduce co-op players to each other (loaded only when hosting or joining)
- Dev: vitest, lil-gui (debug panels)

## Layout

- `src/main.ts` — entry point (starts the app shell)
- `public/assets/models/<folder>/` — the game's own models, built by `bun run models`. A def names one as `models/<folder>/<name>.glb`
- `tools/models/` — recipes for all our own low-poly models (station, buildings, robots, items, salvage). `bun run models` writes them to `public/assets/models/<folder>/` with a contact sheet, `Preview.png`, next to it; each file also holds two coarser levels of detail, made automatically, for zooming out. `bun run models:view` opens a dev-only viewer (http://localhost:5190) that shows them beside a station with the game's renderer and reloads when a recipe is saved. How to make one: `.claude/skills/game-models/SKILL.md`.
- `.claude/skills/` — project-level Claude Code skills (game-feel, game-ai, camera-systems, ai-behavior-trees-utility-ai, audio-design, game-ui-ux, game-visuals, shader-programming) from [awesome-gamedev-agent-skills](https://github.com/gamedev-skills/awesome-gamedev-agent-skills), and our own game-models

## Architecture

Simulation is plain TypeScript (no three.js), runs on the main thread at a fixed 20 Hz, and is deterministic given a seed and command stream. Rendering reads sim state and interpolates with the loop's `alpha`.

- `src/core/` — engine-agnostic primitives: `loop.ts` (fixed-step loop, catch-up cap, alpha), `rng.ts` (seeded sfc32, serializable), `events.ts` (typed per-tick event bus), `thinkScheduler.ts` (time-sliced AI thinking).
- `src/sim/ecs/` — bitECS 0.4 wrapper: `defineComponent` schemas (SoA typed arrays per world), `queryEntities` (sorted, copy), `System` + `SystemScheduler`, `SimContext`, shared components (`Position`, `Building`, `Robot`, `Debris`, `Slots`, `Battery`…).
- `src/sim/world.ts` — `Sim`: owns world, RNG, events, commands, systems, modifiers, research state; `step()` = one tick. Feature state outside the ECS registers a `StateSection` so it is saved.
- `src/sim/{grid,power,atmosphere,pathfinding,physics,salvage}/` — feature systems. `atmosphere/breach.ts`: doors opening for drones, breaches, drones/piles blown out as debris and recovered; `atmosphere/autoAirlock.ts`: a door between a sealed room and space acts as an airlock. `production/`: smelters, fabricators, combustion generators, recyclers (`Machine` component, input/output boxes fed by logistics).
- `src/sim/stats/` — item rate buckets (`flowStats.ts`) and the station log (`stationLog.ts`), fed from sim events by `game/gameStats.ts`; `src/ui/stats/` draws the production panel (G), the log (L) and phrases log entries (`logText.ts`). A new way to make or use up items must emit an event that `gameStats.ts` counts.
- `src/content/` — data definitions (`base/`), `define*` helpers, registry + startup validation, modifiers (`getStat`), behaviour module registry, loot/smelt rolls, research visibility rules.
- `src/net/commands.ts` — every player action is a JSON command (`{ type, playerId, tick, data }`) applied at the start of a tick by a registered handler, even in single-player (co-op host replays the same stream).
- `src/net/` co-op core (2–4 players, no game server): host-authoritative lockstep. `HostSession` numbers its sim steps and sends each one with its commands; `ClientSession` loads the host's snapshot and runs exactly those steps. State hashes are compared every 100 steps and a client that differs gets a fresh snapshot. This needs the sim to be exactly reproducible: use `src/core/dmath.ts` instead of `Math.sin/hypot/pow…` (browsers differ), keep all state in save sections, and give each new command a payload shape in `commandShapes.ts` (tests check the first and last). `src/app/net/` holds the browser side. With a join code: `hostLobby.ts` / `joinLobby.ts` meet through a PeerJS broker (`peer.ts` is the only file that touches PeerJS, and takes each connection away from it once open), and `lobbyAuth.ts` checks the password before the session hears of anyone (its header says what that protects against and what not). Without any service: the long invite / reply codes players paste to each other (`webrtc.ts`, `sdpCode.ts`). `src/app/coop/` wires it into the app: `joinFlow.ts` / `inviteFlow.ts` (the steps on the way in), `coopGame.ts` (a running co-op game: driver, HUD, resync, host leaving), `build.ts` (a fingerprint of the source, set by `vite.config.ts`; players must have the same one).
- `src/save/` — `snapshotSim` / `loadSnapshot` (ECS + RNG + tick + content version + sections), save slots (`SaveStore` over an `IdbBackend`; each game has its own autosave slot). Older saves load through `sanitize.ts` / `game/loadGame.ts`: unknown content is dropped, missing sections get defaults. The same snapshot is the co-op join payload.
- `src/app/` — `app.ts` is the shell (main menu, one game at a time, pause menu), `session.ts` a running game (`GameSession`: loop, autosave, `StepDriver`), `gameViews.ts` everything seen and heard of it (renderer, input, HUD, audio). Views may cache sim state freely: after a co-op resync `GameSession.rebuild` makes them all again. Leaving a game saves and reloads the page into the next thing (`intent.ts`). Menu screens are in `src/ui/shell/`, player settings in `src/settings/`.
- `src/ui/input/` — devices map to actions (`actions.ts`). A new action needs an `ACTION_INFO` entry, which also puts it in the key-binding screen; show its key with `keyBadge` / `keyTitle`.
- `src/sim/fire/` — fires: heat, building condition, spread and O₂ use. Drones douse fires and repair the damage. Tuning is `FIRE_TUNING` in `src/game/config.ts`.
- `src/render/effects/worldFx.ts` — the shared effects (flames, smoke, sparks, arcs, scraps, floor light). Views position them from building bounding boxes, so they don't depend on a particular model.
- `src/game/scenes.ts` — test scenes: small ready-built stations for trying one thing, opened from the debug panel's Scenes folder and never saved. Add one to `SCENES`, and a test in `scenes.test.ts` for what it is meant to show.
- `src/game/pacing.ts` — a scripted player that measures when things unlock in a new game. After changing early costs or rewards: `PACING=1 PACING_SEEDS=10 bun test src/game/pacing.test.ts` (`PACING_VERBOSE=1` for each seed's timeline). In the game, the debug panel (backquote) lists the current run's unlock times.

Rules: all state changes go through commands or systems; all randomness through `ctx.rng`; iterate entities with `queryEntities` (sorted) when order can affect state.

### Co-op over the internet

The host gets a join code (`ABC-DEF`) and may set a password; the others enter it or open the host's link (`…/#join=ABC-DEF`). Game data goes directly between the browsers, encrypted. Third parties are contacted only while hosting for others or joining, never in single player:

- the **broker**, by default PeerJS's public one (`0.peerjs.com`). It sees IP addresses and join codes, not passwords or the game. It is a free service without guarantees; while it is down nobody new can join, and running games go on.
- **STUN / TURN** servers, by default the list in PeerJS 1.5.5: Google's STUN server and PeerJS's two shared TURN relays (which pass on encrypted data when no direct route works).

To use your own, set `LOBBY_TUNING.broker` ([peerjs-server](https://github.com/peers/peerjs-server)) and `LOBBY_TUNING.iceServers` (e.g. coturn) in `src/game/config.ts`. Passwords need WebCrypto, so the page must come from https or localhost. PeerJS is pinned to an exact version because `peer.ts` filters its broker messages through a private method; `lobby.test.ts` runs the real package and fails if that changes.

Trying it by hand, two windows on one machine (`bun run dev`, both on `http://localhost:<port>/`):

1. Window A: Multiplayer, Host a game, set a password, New game. The code appears for a few seconds, and stays under Players in the menu.
2. Players, Copy link. Open it in window B: the join screen has the code, the address no longer does, and nothing connects yet. Join, enter a wrong password, then the right one.
3. Play in both windows. In A, Close to new players: B plays on, and a third window gets "No game with that code".
4. To see the broker drop, run your own (`bunx peer --port 9000`), set `LOBBY_TUNING.broker` to `{ host: 'localhost', port: 9000, path: '/', key: 'peerjs', secure: false }`, and stop it while playing: both play on, and Players shows that new players can't join. Start it again and the same code works.

Two different networks (say, home broadband and a phone's hotspot; the page must be the same deployed https build):

1. Host on one, join from the other with the code and password, and play for some minutes. The first connection may take up to 25 seconds.
2. `chrome://webrtc-internals` (or `about:webrtc`) shows the selected candidate pair: `host` / `srflx` is a direct connection, `relay` goes through a TURN server.
3. "Could not connect directly" means that neither worked: a TURN relay of your own is the way out.

### Adding content

- **Item:** add a `defineItem({...})` entry to `src/content/base/items.ts`, with a one-line `description` (shown when it is first found and in the item codex, whose other facts are derived from the defs). Give it `smeltsInto` (yields with chances, plus `smeltTime`) if a smelter can melt it, and `fuel` (seconds of full output per unit) if a combustion generator can burn it.
- **Building / robot:** add a `defineBuilding` / `defineRobot` entry. List behaviour ids in `behaviours`. Gate it with `startsUnlocked` or a research node's `unlocks`. `group` picks its build-menu group; `placeholder: true` hides a def with no behaviour yet from the build menu (research may not unlock it).
- **Research node:** a `defineResearch` entry in `content/base/research.ts`. A node is visible once all its `prerequisites` are unlocked (the root has none); `revealedBy` adds optional extra gates. Its `cost` is requested by the Core and delivered by drones (`sim/research/researchProgress.ts`); on completion its `unlocks` and `modifiers` apply. `branch` + optional `layout: { lane, ring }` place it in the radial tree screen.
- **New behaviour:** write a module `{ id, components?, systems?, think?, attach?, detach?, trigger? }` and register it with `behaviours.define(id, () => module)`. Use `{ replace: true }` to swap out one of the placeholders in `content/base/behaviours.ts`.
- **Recipe / loot / debris / research / storyteller event:** one `define*` entry in the matching `content/base/*.ts` file. `createRegistry` reports dangling ids at startup.
- **Parent test / quota:** a `defineTest` entry in `content/base/tests.ts`, or a `defineQuota` entry in `content/base/quotas.ts` (an item, a rate per minute and how long to keep it up; each one met raises the station level).
- **Command:** add the type to `CommandPayloads` using declaration merging, then `sim.commands.register(type, handler)`.
