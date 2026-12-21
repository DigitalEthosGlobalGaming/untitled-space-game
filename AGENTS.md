# Agent guide

Browser space-station management game: TypeScript, Vite, three.js, Rapier, bitECS. See `README.md` for the architecture and how to add content.

## Workflow

- **Do not run `npm run build` after changes.** The user runs builds and writes the release notes. Only build when the user asks.
- Verify changes with `npm run check` (oxlint, `tsc --noEmit`, vitest). For small changes, a targeted run is fine: `npx vitest run src/sim/<area>`.
- Don't commit or push unless the user asks. The repo uses SHA-256 objects (`git init --object-format=sha256`); CI checks out with plain git for that reason.
- The user play-tests in the browser. Don't drive the browser to smoke-test unless asked. If a dev server is needed, don't kill vite processes you didn't start; other projects run on this machine.

## Code rules

- Sim code (`src/core`, `src/sim`, `src/content`, `src/net`, `src/save`, `src/game`) never imports three.js, render, UI or the DOM. Render and UI read sim state and send commands.
- Every player action is a serializable command (co-op is planned, host-authoritative).
- Everything runs on the main thread: a fixed 20 Hz sim step with render interpolation. Time-slice AI with the ThinkScheduler and path requests with the PathRequestQueue.
- Deterministic sim: randomness only from the seeded `Rng`.
- Content is data: items, buildings, robots, recipes, loot, research and events are defs in `src/content/base/`. Behaviours are modules. Tuning numbers live in `src/game/config.ts` or the defs, not inline.
- New state must survive save/load: register a save section.
- Asset URLs are built from `import.meta.env.BASE_URL`, never a leading `/` (the game is served from a sub-path on GitHub Pages).

## Tests

- Tests are headless and fast: drive `Game`/`Sim` directly in node with no rendering. Keep each test well under a second where possible.
- Put tests next to the code as `*.test.ts`. Helpers for game scenarios are in `src/game/testing.ts`.

## Design decisions to respect

- The camera can rotate around the view centre (decided Dec 2026; this reversed the earlier fixed-angle rule). Input, picking and placement must work at any rotation.
- Time runs at 1x only, with pause; no fast-forward.
- The world explains itself; no tutorial text walls. UI is diegetic where possible, holographic in style, and must work for keyboard/mouse and later a controller.
- Storage priority is 0–10 and a higher number wins.
- Drones are ground robots: they walk on platforms, pass through each other, a new game starts with one; every other drone is built only when the player orders it.
- The game never says whether humans or creatures exist.
