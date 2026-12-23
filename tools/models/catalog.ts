/** Every model we make: its file name, recipe and place on the contact sheet. */
import * as clumps from './clumps';
import type { CatalogEntry } from './entry';
import * as hull from './hull';
import { INDUSTRY } from './industry';
import { ITEMS } from './items';
import * as machines from './machines';
import { POWER } from './power';
import * as rocks from './rocks';
import { STATION } from './station';
import * as struts from './struts';

export { type CatalogEntry, modelPath, optimizeOptions, source } from './entry';

/** Drawn at up to twice the recipe's size (wrecks and hulks: src/content/base/salvage.ts). */
const LARGE = { scale: 2 };

export const CATALOG: CatalogEntry[] = [
  // Hull
  { name: 'hull-barrel', folder: 'salvage', group: 'Hull', recipe: hull.hullBarrel, sheet: [135, 135], optimize: LARGE },
  { name: 'hull-frame', folder: 'salvage', group: 'Hull', recipe: hull.hullFrame, sheet: [295, 155] },
  { name: 'hull-panel-b', folder: 'salvage', group: 'Hull', recipe: hull.hullPanelB, sheet: [420, 115] },
  { name: 'hull-panel-a', folder: 'salvage', group: 'Hull', recipe: hull.hullPanelA, sheet: [478, 145], optimize: { detail: 0.5 } },
  { name: 'cabin-shell', folder: 'salvage', group: 'Hull', recipe: hull.cabinShell, sheet: [608, 150], optimize: { detail: 0.5 } },
  { name: 'ring-dock', folder: 'salvage', group: 'Hull', recipe: hull.ringDock, sheet: [728, 160] },
  { name: 'ring-broken', folder: 'salvage', group: 'Hull', recipe: hull.ringBroken, sheet: [795, 120] },
  { name: 'grate', folder: 'salvage', group: 'Hull', recipe: hull.grate, sheet: [908, 130] },
  { name: 'hull-sheet', folder: 'salvage', group: 'Hull', recipe: hull.hullSheet, sheet: [1062, 132] },
  { name: 'plate-shard-a', folder: 'salvage', group: 'Hull', recipe: hull.shardA, sheet: [1212, 110], optimize: LARGE },
  { name: 'plate-shard-b', folder: 'salvage', group: 'Hull', recipe: hull.shardB, sheet: [1172, 142] },
  { name: 'plate-shard-c', folder: 'salvage', group: 'Hull', recipe: hull.shardC, sheet: [1266, 134] },
  { name: 'plate-shard-d', folder: 'salvage', group: 'Hull', recipe: hull.shardD, sheet: [1222, 164] },
  // Struts
  { name: 'truss-bent', folder: 'salvage', group: 'Struts', recipe: struts.trussBent, sheet: [124, 270] },
  { name: 'frame-upright', folder: 'salvage', group: 'Struts', recipe: struts.frameUpright, sheet: [220, 275] },
  { name: 'frame-flat', folder: 'salvage', group: 'Struts', recipe: struts.frameFlat, sheet: [332, 275] },
  { name: 'beams-crossed', folder: 'salvage', group: 'Struts', recipe: struts.beamsCrossed, sheet: [465, 275] },
  { name: 'beams-star', folder: 'salvage', group: 'Struts', recipe: struts.beamsStar, sheet: [585, 275] },
  { name: 'truss-box', folder: 'salvage', group: 'Struts', recipe: struts.trussBox, sheet: [707, 270] },
  { name: 'beam-joint', folder: 'salvage', group: 'Struts', recipe: struts.beamJoint, sheet: [828, 280] },
  { name: 'cube-lattice', folder: 'salvage', group: 'Struts', recipe: struts.cubeLattice, sheet: [963, 270] },
  { name: 'truss-taper', folder: 'salvage', group: 'Struts', recipe: struts.trussTaper, sheet: [1088, 270] },
  { name: 'truss-broken', folder: 'salvage', group: 'Struts', recipe: struts.trussBroken, sheet: [1218, 270] },
  // Machines
  { name: 'engine-a', folder: 'salvage', group: 'Machines', recipe: machines.engineA, sheet: [104, 395] },
  { name: 'engine-b', folder: 'salvage', group: 'Machines', recipe: machines.engineB, sheet: [178, 412] },
  { name: 'tank-a', folder: 'salvage', group: 'Machines', recipe: machines.tankA, sheet: [285, 390], optimize: { detail: 0.5 } },
  { name: 'tank-b', folder: 'salvage', group: 'Machines', recipe: machines.tankB, sheet: [343, 418], optimize: { detail: 0.5 } },
  { name: 'solar-a', folder: 'salvage', group: 'Machines', recipe: machines.solarA, sheet: [505, 370] },
  { name: 'solar-b', folder: 'salvage', group: 'Machines', recipe: machines.solarB, sheet: [468, 412] },
  { name: 'pipes-bent', folder: 'salvage', group: 'Machines', recipe: machines.pipesBent, sheet: [640, 405] },
  { name: 'dish-a', folder: 'salvage', group: 'Machines', recipe: machines.dishA, sheet: [762, 390] },
  { name: 'dish-b', folder: 'salvage', group: 'Machines', recipe: machines.dishB, sheet: [812, 412] },
  { name: 'power-cell-a', folder: 'salvage', group: 'Machines', recipe: machines.cellA, sheet: [916, 382] },
  { name: 'power-cell-b', folder: 'salvage', group: 'Machines', recipe: machines.cellB, sheet: [967, 398] },
  { name: 'power-cell-c', folder: 'salvage', group: 'Machines', recipe: machines.cellC, sheet: [905, 425] },
  { name: 'crate-a', folder: 'salvage', group: 'Machines', recipe: machines.crateA, sheet: [1092, 385], optimize: { detail: 0.5 } },
  { name: 'crate-b', folder: 'salvage', group: 'Machines', recipe: machines.crateB, sheet: [1040, 420], optimize: { detail: 0.5 } },
  { name: 'radiator', folder: 'salvage', group: 'Machines', recipe: machines.radiator, sheet: [1235, 390] },
  { name: 'engine-block', folder: 'salvage', group: 'Machines', recipe: machines.engineBlock, sheet: [1198, 425] },
  // Rocks
  { name: 'rock-a', folder: 'salvage', group: 'Rocks', recipe: rocks.rockA, sheet: [112, 520] },
  { name: 'pebble-a', folder: 'salvage', group: 'Rocks', recipe: rocks.pebbleA, sheet: [174, 542] },
  { name: 'rock-b', folder: 'salvage', group: 'Rocks', recipe: rocks.rockB, sheet: [268, 520] },
  { name: 'rock-c', folder: 'salvage', group: 'Rocks', recipe: rocks.rockC, sheet: [388, 520] },
  { name: 'pebble-b', folder: 'salvage', group: 'Rocks', recipe: rocks.pebbleB, sheet: [356, 545] },
  { name: 'rock-d', folder: 'salvage', group: 'Rocks', recipe: rocks.rockD, sheet: [493, 528] },
  { name: 'rock-e', folder: 'salvage', group: 'Rocks', recipe: rocks.rockE, sheet: [612, 530] },
  { name: 'rock-rough', folder: 'salvage', group: 'Rocks', recipe: rocks.rockRough, sheet: [742, 525] },
  { name: 'rock-pitted-a', folder: 'salvage', group: 'Rocks', recipe: rocks.rockPittedA, sheet: [868, 528], optimize: { detail: 0.6 } },
  { name: 'rock-pitted-b', folder: 'salvage', group: 'Rocks', recipe: rocks.rockPittedB, sheet: [986, 528], optimize: { detail: 0.6 } },
  { name: 'pebble-c', folder: 'salvage', group: 'Rocks', recipe: rocks.pebbleC, sheet: [1052, 548] },
  { name: 'rubble-a', folder: 'salvage', group: 'Rocks', recipe: rocks.rubbleA, sheet: [1110, 515] },
  { name: 'rubble-b', folder: 'salvage', group: 'Rocks', recipe: rocks.rubbleB, sheet: [1228, 518] },
  { name: 'rock-crystal-a', folder: 'salvage', group: 'Rocks', recipe: rocks.rockCrystalA, sheet: [1300, 620] },
  { name: 'rock-crystal-b', folder: 'salvage', group: 'Rocks', recipe: rocks.rockCrystalB, sheet: [1300, 700] },
  // Wreckage
  { name: 'clump-truss', folder: 'salvage', group: 'Wreckage', recipe: clumps.clumpTruss, sheet: [155, 665], optimize: LARGE },
  { name: 'clump-engine', folder: 'salvage', group: 'Wreckage', recipe: clumps.clumpEngine, sheet: [365, 665], optimize: { ...LARGE, detail: 0.6 } },
  { name: 'clump-tanks', folder: 'salvage', group: 'Wreckage', recipe: clumps.clumpTanks, sheet: [577, 665], optimize: { ...LARGE, detail: 0.6 } },
  { name: 'clump-rock', folder: 'salvage', group: 'Wreckage', recipe: clumps.clumpRock, sheet: [785, 665], optimize: LARGE },
  { name: 'clump-hull', folder: 'salvage', group: 'Wreckage', recipe: clumps.clumpHull, sheet: [995, 670], optimize: { ...LARGE, detail: 0.6 } },
  { name: 'clump-plates', folder: 'salvage', group: 'Wreckage', recipe: clumps.clumpPlates, sheet: [1200, 670], optimize: LARGE },
  // The station's own models list themselves
  ...STATION,
  ...INDUSTRY,
  ...POWER,
  ...ITEMS,
];
