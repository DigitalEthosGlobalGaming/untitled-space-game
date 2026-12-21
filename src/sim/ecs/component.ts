/**
 * Component definitions (schemas). A ComponentDef is world-independent; each
 * EcsWorld allocates its own SoA store for it (typed arrays for numeric
 * fields, plain arrays for object fields), so multiple worlds (tests, save
 * restore, co-op join) never share data.
 *
 *   export const Position = defineComponent('Position', { x: 'f32', y: 'f32' });
 *   const pos = store(world, Position); pos.x[eid] += 1;
 */
import type { ContentKind } from '../../content/types';

export type NumericFieldType = 'f32' | 'f64' | 'i8' | 'u8' | 'i16' | 'u16' | 'i32' | 'u32' | 'eid';

/** Arbitrary JSON-serializable value per entity (inventories, small structs). */
export interface ObjectField<T> {
  readonly kind: 'object';
  /** Phantom type carrier. */
  readonly __type?: T;
}

/**
 * Reference to a content def, stored as its registry index (Int32, -1 = none)
 * and saved as the def's string id so saves survive content reordering.
 */
export interface DefRefField {
  readonly kind: 'def';
  readonly of: ContentKind;
}

export type FieldSpec = NumericFieldType | ObjectField<unknown> | DefRefField;
export type Schema = Record<string, FieldSpec>;

export const field = {
  object: <T>(): ObjectField<T> => ({ kind: 'object' }),
  def: (of: ContentKind): DefRefField => ({ kind: 'def', of }),
};

export type FieldStore<F> = F extends 'f32'
  ? Float32Array
  : F extends 'f64'
    ? Float64Array
    : F extends 'i8'
      ? Int8Array
      : F extends 'u8'
        ? Uint8Array
        : F extends 'i16'
          ? Int16Array
          : F extends 'u16'
            ? Uint16Array
            : F extends 'i32'
              ? Int32Array
              : F extends 'u32' | 'eid'
                ? Uint32Array
                : F extends DefRefField
                  ? Int32Array
                  : F extends ObjectField<infer T>
                    ? (T | undefined)[]
                    : never;

export type Store<S extends Schema> = { -readonly [K in keyof S]: FieldStore<S[K]> };

/** Value accepted when initialising a field. Def refs take the def's string id. */
export type FieldValue<F> = F extends NumericFieldType
  ? number
  : F extends DefRefField
    ? string
    : F extends ObjectField<infer T>
      ? T
      : never;

export type ComponentInit<S extends Schema> = { [K in keyof S]?: FieldValue<S[K]> };

export interface ComponentDef<S extends Schema = Schema> {
  readonly name: string;
  readonly schema: S;
  /** Included in saves/snapshots. Default true. */
  readonly serialize: boolean;
}

export function defineComponent<S extends Schema>(
  name: string,
  schema: S,
  opts: { serialize?: boolean } = {},
): ComponentDef<S> {
  return { name, schema, serialize: opts.serialize ?? true };
}

type TypedArrayCtor =
  | Float32ArrayConstructor
  | Float64ArrayConstructor
  | Int8ArrayConstructor
  | Uint8ArrayConstructor
  | Int16ArrayConstructor
  | Uint16ArrayConstructor
  | Int32ArrayConstructor
  | Uint32ArrayConstructor;

const CTORS: Record<NumericFieldType, TypedArrayCtor> = {
  f32: Float32Array,
  f64: Float64Array,
  i8: Int8Array,
  u8: Uint8Array,
  i16: Int16Array,
  u16: Uint16Array,
  i32: Int32Array,
  u32: Uint32Array,
  eid: Uint32Array,
};

export type AnyTypedArray =
  | Float32Array
  | Float64Array
  | Int8Array
  | Uint8Array
  | Int16Array
  | Uint16Array
  | Int32Array
  | Uint32Array;

/** @internal allocate a typed array (or object array) for a field. */
export function allocField(spec: FieldSpec, capacity: number): AnyTypedArray | unknown[] {
  if (typeof spec === 'string') return new CTORS[spec](capacity);
  if (spec.kind === 'def') return new Int32Array(capacity).fill(-1);
  return [];
}

/** @internal grow a typed field, preserving contents. */
export function growField(spec: FieldSpec, arr: AnyTypedArray | unknown[], capacity: number): AnyTypedArray | unknown[] {
  if (Array.isArray(arr)) return arr;
  const next = allocField(spec, capacity) as AnyTypedArray;
  (next as Float64Array).set(arr as Float64Array);
  return next;
}
