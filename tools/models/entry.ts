/** What the catalogue knows about a model. */
import type { Model } from './geom';
import type { OptimizeOptions } from './optimize';

/** Subfolder of public/assets/models. */
export type Folder = 'salvage' | 'station' | 'buildings' | 'robots' | 'items';

export interface CatalogEntry {
  /** File name without `.glb`; unique over all folders. */
  name: string;
  folder: Folder;
  group: string;
  recipe: () => Model;
  /**
   * Where the middle of its base goes on its contact sheet, in pixels (1344 x 756), and its scale
   * there. Salvage has its own sheet; everything else shares one. Parts of a whole have none.
   */
  sheet?: [x: number, y: number, scale?: number];
  /** Keep the recipe's own origin (a part that turns around it) instead of centring the base. */
  ownOrigin?: boolean;
  /** What the optimiser must know about it, where `optimizeOptions` doesn't fit. */
  optimize?: OptimizeOptions;
}

/** How to optimise a model: by its folder, then what its entry says. */
export function optimizeOptions(e: CatalogEntry): OptimizeOptions {
  // Buildings and hull pieces stand on the floor; items lie in small heaps, at half their size.
  return { grounded: e.folder === 'station' || e.folder === 'buildings', scale: { items: 0.5, salvage: 1.2 }[e.folder as string] ?? 1, ...e.optimize };
}

/** The recipe's model as it goes into the file: standing on y = 0, unless it keeps its own origin. */
export function source(e: CatalogEntry): Model {
  return e.ownOrigin ? e.recipe() : e.recipe().ground();
}

/** Path of a built model, relative to the assets root (public/assets). */
export function modelPath(e: CatalogEntry): string {
  return `models/${e.folder}/${e.name}.glb`;
}
