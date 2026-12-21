// Single place that initialises the Rapier WASM module. Works in the browser and under vitest (node).
import RAPIER from '@dimforge/rapier3d-compat';

export type Rapier = typeof RAPIER;

let initPromise: Promise<Rapier> | null = null;
let ready = false;

/** Initialise Rapier once; safe to call many times. */
export function initRapier(): Promise<Rapier> {
  if (!initPromise) {
    initPromise = RAPIER.init().then(() => {
      ready = true;
      return RAPIER;
    });
  }
  return initPromise;
}

/** Returns the Rapier module if `initRapier()` has resolved, otherwise throws. */
export function rapierSync(): Rapier {
  if (!ready) throw new Error('Rapier not initialised: await initRapier() first');
  return RAPIER;
}
