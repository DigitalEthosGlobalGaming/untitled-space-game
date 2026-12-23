/** Builds one model at a time in a worker of build.ts: optimising takes a while, and every model is on its own. */
import { CATALOG, optimizeOptions, source } from './catalog';
import { toGlb } from './glb';
import { optimize } from './optimize';

export interface Built {
  name: string;
  glb: Uint8Array;
  /** Triangles of the recipe, then of each level. */
  triangles: number[];
}

declare const self: Worker;

self.onmessage = async ({ data }: MessageEvent<string>): Promise<void> => {
  const entry = CATALOG.find((e) => e.name === data)!;
  const model = source(entry);
  const levels = await optimize(model, optimizeOptions(entry));
  self.postMessage({ name: data, glb: toGlb(data, levels), triangles: [model, ...levels].map((m) => m.tris.length) } satisfies Built);
};
