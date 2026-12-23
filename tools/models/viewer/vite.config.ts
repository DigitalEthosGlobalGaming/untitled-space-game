/**
 * The model viewer (`bun run models:view`): a dev-only page, not part of the game's build.
 * Saving a recipe rebuilds the models, and any rebuilt model reloads the page.
 */
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const tools = join(here, '..');
const repo = join(tools, '../..');
// Not taken from ../catalog.ts: importing it would make every recipe part of this config, and the
// server restart whenever one is saved.
const models = join(repo, 'public/assets/models');

const isRecipe = (file: string): boolean => dirname(file) === tools && file.endsWith('.ts') && !file.endsWith('.test.ts');

function liveModels(): Plugin {
  return {
    name: 'live-models',
    configureServer(server) {
      let building = false;
      let again = false;
      const build = (): void => {
        if (building) {
          again = true;
          return;
        }
        building = true;
        spawn('bun', [join(tools, 'build.ts'), '--no-sheet'], { cwd: repo, stdio: ['ignore', 'ignore', 'inherit'] })
          .on('error', (e) => server.config.logger.error(`models: ${e.message}`))
          .on('close', (code) => {
            building = false;
            server.config.logger.info(code === 0 ? 'models rebuilt' : 'models failed to build', { timestamp: true });
            if (again) {
              again = false;
              build();
            }
          });
      };
      let reload: ReturnType<typeof setTimeout> | undefined;
      server.watcher.add([tools, models]);
      server.watcher.on('all', (_event, file) => {
        if (file.startsWith(models) && file.endsWith('.glb')) {
          clearTimeout(reload);
          reload = setTimeout(() => server.ws.send({ type: 'full-reload' }), 300);
        } else if (isRecipe(file)) build();
      });
    },
    // The page only needs the catalogue's names: wait for the rebuilt models before reloading.
    handleHotUpdate: ({ file }) => (isRecipe(file) && !file.endsWith('catalog.ts') ? [] : undefined),
  };
}

export default defineConfig({
  root: here,
  base: './',
  publicDir: join(repo, 'public'),
  cacheDir: join(repo, 'node_modules/.vite-models'),
  plugins: [liveModels()],
  server: { port: 5190, strictPort: true, fs: { allow: [repo] } },
});
