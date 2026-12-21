/**
 * Debris whose catch gets the big-catch treatment (bigger flash, burst, shake and a louder catch
 * sound): the routine derelict wreck and the derelict-signal hulk (T98). No three.js here, so the
 * audio cue table can share it.
 */
const BIG_CATCH = new Set(['derelict_wreck', 'derelict_hulk']);

export function isBigCatch(def: string): boolean {
  return BIG_CATCH.has(def);
}
