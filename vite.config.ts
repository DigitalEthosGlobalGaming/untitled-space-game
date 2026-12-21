/// <reference types="vitest/config" />
import { defineConfig } from 'vite';

// Relative base so the build works at any path, including GitHub Pages
// (https://<org>.github.io/untitled-space-game/). Runtime asset URLs must be
// built from import.meta.env.BASE_URL, never a leading '/'.
export default defineConfig({
  base: './',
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
