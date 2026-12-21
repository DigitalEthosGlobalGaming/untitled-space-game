# JEV Prototype

Top-down 2.5D space-station management / incremental game (3D models, gameplay on a 2D grid). Browser-only for now.

## Run

```sh
npm install
npm run dev      # dev server
npm run build    # type-check + production build to dist/
npx vitest       # tests
```

## Stack

- [Vite](https://vite.dev) + TypeScript (vanilla, no UI framework)
- [three.js](https://threejs.org) for rendering
- [postprocessing](https://github.com/pmndrs/postprocessing) for the effect composer / bloom
- [Rapier](https://rapier.rs) physics via `@dimforge/rapier3d-compat` (WASM embedded; call `await RAPIER.init()` first)
- [howler.js](https://howlerjs.com) for audio
- Dev: vitest, lil-gui (debug panels)

## Layout

- `src/main.ts` — entry point (currently a render/physics smoke test)
- `public/assets/kenney/<pack>/` — Kenney CC0 asset packs (GLB models + License.txt), served at `/assets/kenney/...`
- `.claude/skills/` — project-level Claude Code skills (game-feel, game-ai, camera-systems, ai-behavior-trees-utility-ai, audio-design, game-ui-ux, game-visuals, shader-programming) from [awesome-gamedev-agent-skills](https://github.com/gamedev-skills/awesome-gamedev-agent-skills)

## Architecture

Simulation is plain TypeScript (no three.js), runs on the main thread at a fixed 20 Hz, and is deterministic given a seed and command stream. Rendering reads sim state and interpolates with the loop's `alpha`.

- `src/core/` — engine-agnostic primitives: `loop.ts` (fixed-step loop, catch-up cap, alpha), `rng.ts` (seeded sfc32, serializable), `events.ts` (typed per-tick event bus), `thinkScheduler.ts` (time-sliced AI thinking).
- `src/sim/ecs/` — bitECS 0.4 wrapper: `defineComponent` schemas (SoA typed arrays per world), `queryEntities` (sorted, copy), `System` + `SystemScheduler`, `SimContext`, shared components (`Position`, `Building`, `Robot`, `Debris`, `Slots`, `Battery`…).
- `src/sim/world.ts` — `Sim`: owns world, RNG, events, commands, systems, modifiers, research state; `step()` = one tick. Feature state outside the ECS registers a `StateSection` so it is saved.
- `src/sim/{grid,power,atmosphere,pathfinding,physics,salvage}/` — feature systems.
- `src/content/` — data definitions (`base/`), `define*` helpers, registry + startup validation, modifiers (`getStat`), behaviour module registry, loot/smelt rolls, research visibility rules.
- `src/net/commands.ts` — every player action is a JSON command (`{ type, playerId, tick, data }`) applied at the start of a tick by a registered handler, even in single-player (co-op host replays the same stream).
- `src/save/` — `snapshotSim` / `loadSnapshot` (ECS + RNG + tick + content version + sections), IndexedDB slots (`SaveStore`). The same snapshot will be the co-op join payload.

Rules: all state changes go through commands or systems; all randomness through `ctx.rng`; iterate entities with `queryEntities` (sorted) when order can affect state.

### Adding content

- **Item:** add a `defineItem({...})` entry to `src/content/base/items.ts`. Give it `smeltsInto` if it can be smelted.
- **Building / robot:** add a `defineBuilding` / `defineRobot` entry. List behaviour ids in `behaviours`. Gate it with `startsUnlocked` or a research node's `unlocks`. `group` picks its build-menu group; `placeholder: true` hides a def with no behaviour yet from the build menu (research may not unlock it).
- **Research node:** a `defineResearch` entry in `content/base/research.ts`. A node is visible once all its `prerequisites` are unlocked (the root has none); `revealedBy` adds optional extra gates. Its `cost` is requested by the Core and delivered by drones (`sim/research/researchProgress.ts`); on completion its `unlocks` and `modifiers` apply. `branch` + optional `layout: { lane, ring }` place it in the radial tree screen.
- **New behaviour:** write a module `{ id, components?, systems?, think?, attach?, detach?, trigger? }` and register it with `behaviours.define(id, () => module)`. Use `{ replace: true }` to swap out one of the placeholders in `content/base/behaviours.ts`.
- **Recipe / loot / debris / research / storyteller event:** one `define*` entry in the matching `content/base/*.ts` file. `createRegistry` reports dangling ids at startup.
- **Command:** add the type to `CommandPayloads` using declaration merging, then `sim.commands.register(type, handler)`.
