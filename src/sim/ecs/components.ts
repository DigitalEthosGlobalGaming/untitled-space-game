/**
 * Shared core components. Feature modules define their own components next
 * to their systems with defineComponent(); these are the ones nearly
 * everything needs.
 */
import { defineComponent, field } from './component';

export interface ItemStack {
  item: string;
  qty: number;
}

/** World position in tiles (grid is 2D; render lifts to 3D). */
export const Position = defineComponent('Position', { x: 'f32', y: 'f32', rot: 'f32' });

/** Velocity in tiles/second. */
export const Velocity = defineComponent('Velocity', { x: 'f32', y: 'f32' });

/** A placed building. `rotation` is 0..3 quarter turns. */
export const Building = defineComponent('Building', {
  def: field.def('building'),
  rotation: 'u8',
  priority: 'u8',
  /** 0..1 construction progress; 1 = built. */
  built: 'f32',
});

export const Robot = defineComponent('Robot', { def: field.def('robot') });

export const Debris = defineComponent('Debris', { def: field.def('debris'), hp: 'f32' });

/** Machine/robot inventory slots. Arrays sized from the def's slot counts. */
export const Slots = defineComponent('Slots', {
  input: field.object<(ItemStack | null)[]>(),
  output: field.object<(ItemStack | null)[]>(),
});

/** Stored energy in kJ. */
export const Battery = defineComponent('Battery', { charge: 'f32', capacity: 'f32' });

/** Owning player for co-op attribution (index into the session's player list). */
export const Owner = defineComponent('Owner', { player: 'u8' });

export const CORE_COMPONENTS = [Position, Velocity, Building, Robot, Debris, Slots, Battery, Owner] as const;
