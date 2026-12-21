// Small local types for the salvage sim. Shaped so they can be swapped for content-registry types
// (src/content/) later: string ids for defs/tables/items, numeric ids for entities.
import { hypot } from '../../core/dmath.ts';
import type { BodyShape } from '../physics/physicsWorld.ts';

export type Rng = () => number;

export interface VolatileSpec {
  /** Approach speed (toward the hopper, m/s) above which a beamed canister detonates. */
  maxPullSpeed: number;
  /** Wall/body impact impulse (N·s) above which it detonates. Infinity = impact-safe. */
  impactImpulse: number;
  /** Blast radius (m). */
  radius: number;
  /** Peak radial impulse applied to bodies at the centre (N·s, linear falloff). */
  impulse: number;
  /** Peak hull damage dealt to wall tiles inside the radius (linear falloff). */
  wallDamage: number;
  /** Seconds of continuous over-pull before it detonates (a warning window). Default 0. */
  fuse?: number;
}

export interface DebrisDef {
  id: string;
  shape: BodyShape;
  mass: number;
  /** Relative spawn weight in the ambient stream; 0 = never spawned by the stream (e.g. event wrecks). */
  spawnWeight: number;
  /** Rough worth used by automated target scoring. */
  value: number;
  lootTable: string;
  /** Special wreck: automated arrays ignore it by default; the player hand-catches these. */
  wreck?: boolean;
  volatile?: VolatileSpec;
  restitution?: number;
}

export interface LootEntry {
  item: string;
  weight: number;
  min: number;
  max: number;
}

export interface LootTable {
  id: string;
  /** Weighted rolls: a fixed count or an inclusive [min, max] range. */
  rolls: number | [number, number];
  entries: LootEntry[];
  /** Always granted (still scaled by the catch multiplier). */
  guaranteed?: Omit<LootEntry, 'weight'>[];
}

export interface LootDrop {
  item: string;
  qty: number;
}

export type CatchQuality = 'clean' | 'rough';

/** Runtime record for a live debris body. */
export interface DebrisInstance {
  id: number;
  def: DebrisDef;
  spawnTick: number;
  /** Highest speed seen since entering a hopper radius (NaN when outside all hoppers). */
  hopperEntrySpeed: number;
  /** Seconds of accumulated over-pull (volatile fuse progress). */
  overpull: number;
  /** Cruising velocity it eases back to whenever no beam holds it (the orbital stream). */
  driftVx: number;
  driftVz: number;
  /** Passes over station platforms (held by a beam, or still overlapping a tile built under it). */
  ghost: boolean;
  /** Flies straight at its target (storm debris): never steers around platforms. */
  direct?: boolean;
  /** Ticks left of a hand tug (tug.ts); absent = not being tugged. */
  tug?: number;
  /** Glinting debris (glint.ts): what the Core gets on top of the loot. Collectors ignore the piece. */
  prize?: LootDrop;
}

/** Bounding radius of a shape on the play plane. */
export function shapeRadius(shape: BodyShape): number {
  return shape.kind === 'ball' ? shape.radius : hypot(shape.halfX, shape.halfZ);
}

export type BeamBreakReason = 'range' | 'overload' | 'destroyed';

export type SalvageEvent =
  | {
      type: 'captured';
      tick: number;
      entityId: number;
      defId: string;
      hopperId: number;
      /** Where it was caught. */
      x: number;
      z: number;
      quality: CatchQuality;
      impactSpeed: number;
      loot: LootDrop[];
      /** The glinting piece's prize, if it had one. */
      prize?: LootDrop;
    }
  | {
      type: 'exploded';
      tick: number;
      entityId: number;
      defId: string;
      x: number;
      z: number;
      radius: number;
      cause: 'overpull' | 'impact';
    }
  | { type: 'beamBroken'; tick: number; emitterId: number; entityId: number; reason: BeamBreakReason }
  | {
      type: 'hullHit';
      tick: number;
      /** Body that struck the wall, or the exploding entity for blast damage. */
      entityId: number;
      wallId: number;
      tileX: number;
      tileZ: number;
      /** Impact impulse (N·s) for 'impact'; damage amount for 'explosion'. */
      impulse: number;
      source: 'impact' | 'explosion';
    }
  | {
      /** Struck station structure and broke up: removed, no loot (a hull hit also fires 'hullHit'). */
      type: 'wrecked';
      tick: number;
      entityId: number;
      defId: string;
      x: number;
      z: number;
      /** Bounding radius of the piece (for a puff sized to it). */
      radius: number;
      /** 'hull': hit a wall/door/airlock tile; 'building': touched a platform tile holding a building. */
      cause: WreckCause;
      /** The struck tile (hull: the wall id, which the game sets to the tile index). */
      tile: number;
    }
  | { type: 'despawned'; tick: number; entityId: number; defId: string };

export type WreckCause = 'hull' | 'building';

export type SalvageEventType = SalvageEvent['type'];
