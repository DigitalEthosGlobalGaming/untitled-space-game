---
name: game-models
description: >
  Makes and changes this game's own 3D models (GLB) as TypeScript recipes in tools/models: station
  parts, buildings, the drone, items, hull wreckage, asteroids, props. Use when asked to model an object, turn concept
  art into 3D assets, restyle, fix or shrink a model, or add a new one. Not for
  lighting, particles or post effects (game-visuals) or shader math (shader-programming).
---

# Game models

Models are code. A recipe is a function that returns a `Model` (a list of flat-coloured
triangles), and `bun run models` writes it to `public/assets/models/<folder>/<name>.glb`
(folders: `station`, `buildings`, `robots`, `items`, `salvage`). Never edit
a GLB by hand: change its recipe and rebuild. No modelling program, browser or extra package is
needed.

| File in `tools/models/` | What it holds |
|---|---|
| `geom.ts` | The kernel: `Model`, shapes, `rng`, vector helpers |
| `palette.ts` | `C` (all colours), `vary` (slight brightness change), `rusty` (rust at torn edges) |
| `kit.ts` | Parts the station's own machines share: `S` (accent colours, `S.cyan` and `S.fire` glow), `block`, `prism`, `octagon`, `cornerCaps`, `trim`, `hazard`, `antenna` |
| `station.ts` `industry.ts` `power.ts` `items.ts` | Recipes of the station set. Each file ends with its own catalogue entries |
| `hull.ts` `struts.ts` `machines.ts` `rocks.ts` `clumps.ts` | Salvage recipes by group; clumps combine other recipes |
| `catalog.ts` `entry.ts` | The list of models, and what an entry holds: name, folder, group, recipe, place on the contact sheet |
| `optimize.ts` `visibility.ts` | Automatic: removes what nobody can see, makes the two coarser levels of detail |
| `glb.ts` `preview.ts` `build.ts` `worker.ts` | GLB writer, software renderer, command line, one worker per few models |
| `viewer/` | The model viewer, which draws them with the game's renderer |

## Workflow

1. **Read the reference.** List every object with its silhouette, proportions, colours and what is
   broken. Objects that merely sit side by side become separate models (`tank-a`, `tank-b`);
   scattered rubble stays one.
2. **Write the recipe** in the file of its group and add its catalogue entry. Reuse the nearest existing
   recipe with other parameters before writing a new shape.
3. **Build and look.** `bun run models <name> --look <scratch>.png`, then open the PNG and compare it
   with the reference. Look at several models per image. Numbers and passing tests don't show that
   something looks wrong.
4. **Fix and repeat.** Expect two or three rounds. Judge the silhouette first, then colour, then detail.
5. **Finish.** `bun run models` (all, and both contact sheets, `Preview.png`), open the sheets, then `bun run check`.
   The test in `models.test.ts` loads each GLB through the game's own `bakeParts`.
6. **The user judges it in the viewer:** `bun run models:view`, http://localhost:5190/#<name>. It
   rebuilds and reloads when a recipe is saved. Don't drive the browser yourself unless asked.

## Levels of detail

Every build optimises every model; a recipe needs to do nothing for it. The build prints the triangles of
the recipe and of each level. Level 0 looks the same as the recipe, minus triangles that no side shows.
Levels 1 and 2 are drawn when zoomed out, by pixels per tile (`DETAIL` in `src/render/modelLevels.ts`), one level
for the whole scene. How far they may drift from the model is in `LEVELS` in `optimize.ts`.

If a coarse level looks wrong (check with **Detail** in the viewer, at the zoom where it is used), set `optimize`
on the catalogue entry:

| Option | Use |
|---|---|
| `detail: 0.5` | Allow half the error: a small part whose shape or colour matters |
| `scale: 2` | The game draws it twice as large as the recipe |
| `flush: 'x'` or `'xz'` | Its ends meet the next piece: their outline never changes (walls) |
| `grounded: false` | A building or station part that doesn't stand on the floor, so its underside shows |

Only faces drawn from the front count, as in the game, so a part that is inside out loses the wrong side.
`preview.ts` draws both sides and hides that mistake; the viewer doesn't.

## Rules the game sets

- **One mesh, vertex colours, no textures.** Each mesh in a GLB becomes its own `InstancedMesh`, so
  a model made of 40 meshes costs 40 draw calls. `toGlb` merges everything into one mesh, plus a
  second for triangles with `glow`. All glowing triangles share the first one's colour.
- **Y is up, 1 unit is one tile.** `build.ts` puts the base at y = 0, centred. As debris, a model is
  scaled to its def's size, so proportions matter more than absolute size.
- **Buildings** are centred and scaled so the longer side of their base is 0.86 of its tiles (0.86, or
  1.72 for 2x2). Build them at that size, with a roughly square base. The front faces +Z.
- **Station parts** (`station/`) are used at their real size and must fit together exactly; sizes and
  offsets are in `src/render/stationKit.ts`, and `models.test.ts` checks them. Floors are drawn by
  the thousand: stay under 60 triangles.
- **Parts that move are separate models:** door panel, airlock leaf, collector arm. One that turns
  keeps its own origin (`ownOrigin: true`) at the pivot. The Core's sphere and rings, lights, smoke
  and beams are drawn by the game, not modelled. `door`, `airlock`, `collector` and `core-lit` are
  the assembled versions, for the sheet, the viewer and placement ghosts.
- **Long axis along Z or X.** Box-shaped debris is turned so its longest side matches the collider.
- **Same input, same bytes.** Random numbers only from `rng(seed)`, a different seed per model. Adding
  a `rand()` call changes everything drawn after it in that recipe.
- **Triangles:** (at level 0) the test fails at 6,000. Aim for under 300 for rocks and beams, under 2,000 for one
  object, under 5,000 for a clump. If one goes over, make the grid coarser; don't raise the limit.

## Style

Two families. Salvage is torn, rusty and irregular. The station set is clean and chunky: bevelled
light-grey hull (`block`), dark inset panels, yellow caps and trims (`S.accent`), cyan glow, and orange
glow only for heat. The rules below hold for both; damage is for salvage only.

- Flat shading, big readable facets: 8 to 10 sides on round things, 5 to 8 on arches.
- Colours come from `C`: cool grey hull and steel, dark interiors, rust only at breaks, yellow and
  blue as accents, terracotta rock. Use `vary(color, rand, 0.02 to 0.05)` per facet.
- The camera looks down at 55 degrees from far away. Tops and silhouettes count; tiny detail doesn't.
- Damage tells the story: torn edges, ribs sticking out past the plating, loose wires, something dark
  visible through a hole.

## Choosing a shape

| To make | Use |
|---|---|
| Beams, frames, ribs, posts | `bar`, `ibeam`, `box`; the last vector argument is the "up" side |
| Trusses | `truss({ bays, bay, w, h, taper, lift, broken })` in `struts.ts` |
| Pipes, wires | `tube` (a path with mitred corners); `wires` in `hull.ts` |
| Bells, caps, solid round parts | `lathe`: profile up the outside, then down the inside |
| Plating, torn sheets, tanks, dishes | `shell`: a surface function with thickness and a `keep` test |
| Smooth boulders | `gem` in `rocks.ts` (cut from flat planes) |
| Pitted or rough rock | `pitted` in `rocks.ts` |

`shell` does most of the work. `at(u, v)` gives the outside surface and `keep(u, v)` decides per
triangle what exists, which tears edges and opens holes without boolean operations. `color` also gets
`ring`, the distance from the nearest open edge, for rust. For a faceted arch use `facetArc` and make
`nu` a multiple of its facet count.

## Mistakes already made

| What you see | Cause | Fix |
|---|---|---|
| Stripes or flicker on a face | Two faces in the same plane | Set one back by 0.02 or more, or let the parts overlap properly |
| Surface looks inside out or missing | Winding: `du × dv` of `at` points inwards | Reverse u, or swap u and v |
| Torn plate looks like a splash or a star | Random gaps along the whole edge | Straight sides with a few wedge-shaped bites; hardly any random gaps |
| Painted bands zigzag | `jitterV` moves the grid rows the band follows | Limit it with `jitterAt`; put band edges on grid rows |
| Hole has square corners | Grid too coarse, no jitter around it | Jitter near the hole, vary its radius by angle |
| Grate or fins look like a solid block | Bars as high as the gaps are wide | Thinner, lower bars and visible cross bars |
| Craters are just noise | Many small pits, strong colour variation | Fewer, larger pits with flat, darker floors; `vary` at 0.03 |
| Wires or parts hang in the air | Position guessed, not taken from the part | Start at a point on the part, such as its end cap |
| A clump is an unreadable tangle | Every part in the middle, all angles | Two or three large parts in clear directions, then small ones |
| A prism's sides look black | Outline given clockwise | Counter-clockwise seen from above (+X towards -Z), as `octagon` does |
| A coloured foot or cap flickers | Same width as the body it wraps | Make it 0.012 wider |
| Overexposed or stripy preview | The preview's own light, not the model | Check in the viewer before changing the model's colours |

## Using a model in the game

Models are render hints in the defs, for example `models: ['models/salvage/tank-a.glb']` in
`src/content/base/salvage.ts`. Buildings, robots and items have one `model`. The sim never reads them. Several entries give variety: one is picked
per piece. Compare the silhouette with the def's collider (`radius` or `shape`) using the viewer's
Size option.

## Other tools

Headless modellers for agents exist (Sculta, formerly Forma; Cincel; claykit; Blender with `bpy`).
The kernel here was enough for the whole salvage set. Consider one only for shapes it can't do, such
as exact booleans, fillets or subdivision, and ask the user before adding or running it: most are
weeks old, and Sculta is GPL-3.0.
