/** The part of three's bundled mesh simplifier that optimize.ts uses (three's types leave it out). */
declare module 'three/examples/jsm/libs/meshopt_simplifier.module.js' {
  type Result = [index: Uint32Array, error: number];
  export const MeshoptSimplifier: {
    ready: Promise<void>;
    simplify(index: Uint32Array, position: Float32Array, stride: number, targetIndices: number, error: number, flags?: string[]): Result;
    simplifyWithAttributes(
      index: Uint32Array,
      position: Float32Array,
      stride: number,
      attributes: Float32Array,
      attributeStride: number,
      weights: number[],
      lock: Uint8Array | null,
      targetIndices: number,
      error: number,
      flags?: string[],
    ): Result;
  };
}
