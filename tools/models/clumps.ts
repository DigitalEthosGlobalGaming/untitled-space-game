/** Row 5 of the concept sheet: tangled wreckage, put together from the other recipes. */
import { Model, type V3, bar, ibeam, rng, tube } from './geom';
import { hullPanelA, hullPanelB, hullSheet, ringDock, shardB, shardD, wires } from './hull';
import { engineA, tankA, tankB } from './machines';
import { C } from './palette';
import { gem } from './rocks';
import { truss } from './struts';

/** Centre a model on the origin, so it can be turned in place. */
function centred(m: Model): Model {
  const { min, max } = m.bounds();
  return m.move(-(min[0] + max[0]) / 2, -(min[1] + max[1]) / 2, -(min[2] + max[2]) / 2);
}

/** Bars and pipes sticking out of the middle in all directions. */
function spikes(seed: number, count: number, reach: number): Model {
  const rand = rng(seed);
  const m = new Model();
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2 + rand(-0.2, 0.2);
    const l = reach * rand(0.75, 1.1);
    const e: V3 = [Math.cos(a) * l, rand(-0.3, 0.65), Math.sin(a) * l];
    const s: V3 = [e[0] * 0.15, e[1] * 0.15, e[2] * 0.15];
    if (i % 3 === 0) m.add(tube([s, e], rand(0.09, 0.13), 8, C.steel, C.black));
    else if (i % 3 === 1) m.add(ibeam(s, e, 0.15, 0.17, C.hullMid));
    else m.add(bar(s, e, 0.09, 0.09, C.steelDark));
  }
  return m;
}

export function clumpTruss(): Model {
  const rand = rng(81);
  const m = new Model();
  m.add(centred(truss({ seed: 82, bays: 5, bay: 0.42, w: 0.42, h: 0.42 })).rot(6, 12, 0).move(0, 0.4, -0.1));
  m.add(centred(truss({ seed: 83, bays: 4, bay: 0.4, w: 0.36, h: 0.36 })).rot(-14, 78, 0).move(0.05, 0.72, -0.2));
  m.add(centred(hullSheet()).scale(0.55).rot(52, 40, 6).move(0.3, 0.6, 0.42));
  m.add(bar([-0.35, 0.5, -0.1], [-0.55, 1.42, -0.3], 0.3, 0.05, C.blue, [1, 0, 1]));
  m.add(bar([-0.47, 0.5, 0.02], [-0.7, 1.4, -0.16], 0.07, 0.07, C.yellow));
  m.add(tube([[0.2, 0.15, 0.3], [0.95, 0.12, 0.2]], 0.1, 8, C.steel, C.black), wires([0.95, 0.12, 0.2], [0.8, 0, 0.3], 3, 0.3, rand));
  return m.ground();
}

export function clumpEngine(): Model {
  const m = new Model();
  m.add(centred(engineA()).rot(0, -12, 0).move(-0.55, 0.45, 0.35));
  m.add(centred(tankA()).rot(0, -20, 0).move(0.15, 1.0, -0.1));
  m.add(centred(tankB()).rot(0, -14, 0).move(0.6, 0.45, 0.15));
  m.add(centred(truss({ seed: 84, bays: 4, bay: 0.36, w: 0.36, h: 0.36 })).rot(0, 72, 0).move(-0.55, 0.95, -0.45));
  m.add(wires([0.43, 0.42, 0.84], [-0.1, -0.35, 0.7], 5, 0.4, rng(85), 0.022));
  return m.ground();
}

export function clumpTanks(): Model {
  const m = new Model();
  m.add(centred(tankB()).rot(0, -8, 0).move(-0.2, 0.75, -0.25), centred(tankA()).rot(0, -8, 0).move(0.55, 0.46, 0.15));
  for (const [x, y] of [[-0.5, 0.72], [-0.36, 0.5], [-0.22, 0.62]])
    m.add(tube([[x + 0.25, y + 0.05, -0.1], [x - 0.02, y - 0.05, 0.75], [x - 0.12, y - 0.35, 1.05]], 0.05, 6, C.steel, C.black));
  m.add(ibeam([-0.7, 0.2, 0.1], [0.2, 0.25, 0.4], 0.16, 0.18, C.hullMid));
  m.add(wires([-0.3, 0.4, 0.7], [0.1, -0.3, 0.8], 3, 0.45, rng(86), 0.024), wires([0.3, 0.35, 0.75], [0, -0.2, 0.8], 4, 0.45, rng(87), 0.024));
  return m.ground();
}

export function clumpRock(): Model {
  const rand = rng(88);
  const m = truss({ seed: 89, bays: 4, bay: 0.48, w: 0.62, h: 0.62 });
  m.add(gem(rand, 0.46, 20).move(0.42, 0.48, 0.12), gem(rand, 0.32, 18).move(-0.34, 0.92, -0.02));
  m.add(bar([-0.3, 0.6, 0.9], [-0.55, 0.85, 1.05], 0.06, 0.06, C.steel), bar([0.3, 0.1, -0.9], [0.65, 0.2, -1.05], 0.06, 0.06, C.rust));
  m.add(wires([0.3, 0.1, 0.9], [0.4, 0, 0.6], 3, 0.3, rand));
  return m.ground();
}

export function clumpHull(): Model {
  const m = spikes(90, 13, 0.98).move(0, 0.5, 0);
  m.add(centred(hullPanelA()).scale(0.78).rot(18, -62, 0).move(0.05, 0.78, 0.18));
  m.add(centred(ringDock()).scale(0.5).rot(20, 50, 0).move(0.55, 0.62, -0.42));
  m.add(centred(truss({ seed: 91, bays: 3, bay: 0.34, w: 0.3, h: 0.3 })).rot(-55, 10, 0).move(-0.15, 0.95, -0.45));
  m.add(centred(shardD()).rot(30, 0, 15).move(-0.5, 0.45, 0.6));
  return m.ground();
}

export function clumpPlates(): Model {
  const m = spikes(92, 16, 1.0).move(0, 0.5, 0);
  m.add(centred(hullSheet()).scale(0.6).rot(35, 15, 10).move(-0.05, 0.75, 0.42));
  m.add(centred(hullPanelB()).scale(0.75).rot(10, 80, 0).move(0.1, 0.95, -0.05));
  m.add(centred(shardB()).scale(1.2).rot(30, 60, -20).move(0.55, 0.55, 0.3), centred(shardD()).scale(1.1).rot(40, -30, 0).move(-0.45, 0.4, 0.55));
  m.add(bar([-0.4, 0.2, 0.75], [0.45, 0.25, 0.8], 0.08, 0.14, C.yellow), wires([0.2, 0.3, 0.8], [0.2, -0.2, 0.7], 3, 0.3, rng(93)));
  return m.ground();
}
