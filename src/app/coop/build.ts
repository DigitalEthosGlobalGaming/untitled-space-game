/**
 * Identifies the code this page runs. Two players must run the same code, not just the same
 * content, or their games drift apart. Vite computes it from the source files when it builds or
 * starts (vite.config.ts); nobody has to remember to bump a version.
 */
declare const __JEV_BUILD__: string | undefined;

export const BUILD: string = typeof __JEV_BUILD__ === 'string' ? __JEV_BUILD__ : 'dev';
