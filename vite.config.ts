/// <reference types="vitest/config" />
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

/**
 * A fingerprint of everything that decides how the game behaves: the source files and the locked
 * dependencies. Co-op players must have the same one (src/app/coop/build.ts). Computed whenever
 * Vite starts or builds; line endings don't matter, so any checkout of the same code agrees.
 */
function buildId(): string {
  const root = new URL('./', import.meta.url);
  const files = readdirSync(new URL('src/', root), { recursive: true, encoding: 'utf8' })
    .map((f) => `src/${f.replaceAll('\\', '/')}`)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
  const hash = createHash('sha256');
  for (const f of [...files.toSorted(), 'bun.lock']) hash.update(`${f}\n${readFileSync(new URL(f, root), 'utf8').replaceAll('\r\n', '\n')}\n`);
  return hash.digest('hex').slice(0, 10);
}

// Relative base so the build works at any path, including GitHub Pages
// (https://<org>.github.io/untitled-space-game/). Runtime asset URLs must be
// built from import.meta.env.BASE_URL, never a leading '/'.
export default defineConfig({
  base: './',
  define: { __JEV_BUILD__: JSON.stringify(buildId()) },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    // Worker threads start faster than child processes.
    pool: 'threads',
    // Reuse modules across test files: Rapier's WASM init and the content
    // registry load once per worker instead of once per file. Safe because
    // sim modules keep state in instances, not module globals.
    isolate: false,
  },
});
