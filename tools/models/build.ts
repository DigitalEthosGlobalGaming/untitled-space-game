/**
 * Builds the models from their recipes into public/assets/models/<folder>.
 *
 *   bun run models                          every model, and the contact sheets (Preview.png)
 *   bun run models tank-a crate-a           just these (no contact sheet)
 *   bun run models tank-a --look out.png    also draw a close-up of them, to check by eye
 *   bun run models --no-sheet               every model, without drawing the sheets (faster)
 *
 * Prints each model's triangles: in the recipe, then as optimised at each level of detail (optimize.ts).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { CATALOG, modelPath, source, type CatalogEntry } from './catalog';
import type { Model } from './geom';
import { render, type Placed } from './preview';
import type { Built } from './worker';

const { values, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: { look: { type: 'string' }, 'no-sheet': { type: 'boolean' } },
});
const unknown = positionals.filter((n) => !CATALOG.some((e) => e.name === n));
if (unknown.length > 0) throw new Error(`no such model: ${unknown.join(', ')} (see tools/models/catalog.ts)`);
const entries = positionals.length > 0 ? CATALOG.filter((e) => positionals.includes(e.name)) : CATALOG;

const assets = join(import.meta.dir, '../../public/assets');

/** Leaves an unchanged file alone, so the viewer only reloads when something changed. */
function save(path: string, data: Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true });
  if (!existsSync(path) || !readFileSync(path).equals(data)) writeFileSync(path, data);
}

/** More than this only compete for memory. */
const WORKERS = 6;

/** Optimises and packs the models, several at once. */
function pack(names: readonly string[]): Promise<Map<string, Built>> {
  const done = new Map<string, Built>();
  let next = 0;
  const run = (): Promise<void> =>
    new Promise((resolve, reject) => {
      const worker = new Worker(join(import.meta.dir, 'worker.ts'));
      const give = (): void => {
        if (next < names.length) worker.postMessage(names[next++]);
        else {
          worker.terminate();
          resolve();
        }
      };
      worker.onmessage = ({ data }: MessageEvent<Built>) => {
        done.set(data.name, data);
        give();
      };
      worker.onerror = (e) => reject(new Error(e.message));
      give();
    });
  return Promise.all(Array.from({ length: Math.min(names.length, availableParallelism(), WORKERS) }, run)).then(() => done);
}

const packed = await pack(entries.map((e) => e.name));
const built: { model: Model; entry: CatalogEntry }[] = [];
const columns = (counts: readonly number[]): string => counts.map((n) => String(n).padStart(7)).join('');
const totals = [0, 0, 0, 0];
let bytes = 0;
console.log(`${''.padEnd(22)}${['recipe', 'lod0', 'lod1', 'lod2'].map((h) => h.padStart(7)).join('')}  size`);
for (const entry of entries) {
  const { name } = entry;
  const { glb, triangles } = packed.get(name)!;
  save(join(assets, modelPath(entry)), glb);
  const model = source(entry);
  built.push({ model, entry });
  bytes += glb.length;
  triangles.forEach((n, i) => (totals[i] += n));
  const { min, max } = model.bounds();
  console.log(`${name.padEnd(22)}${columns(triangles)}  ${max.map((v, i) => (v - min[i]).toFixed(2)).join(' x ')}`);
}
console.log(`${`${entries.length} models`.padEnd(22)}${columns(totals)}  ${(bytes / 1024).toFixed(0)} KB`);

/** Draw the models that have a place on a contact sheet. */
function sheet(path: string, pixelsPerUnit: number, on: (e: CatalogEntry) => boolean): void {
  const placed: Placed[] = [];
  for (const { model, entry } of built) {
    if (!entry.sheet || !on(entry)) continue;
    const [px, py, scale = 1] = entry.sheet;
    placed.push({ model: model.clone().scale(scale), px, py });
  }
  save(join(assets, path), render(placed, 1344, 756, pixelsPerUnit));
}

if (positionals.length === 0 && !values['no-sheet']) {
  sheet('models/salvage/Preview.png', 62, (e) => e.folder === 'salvage');
  sheet('models/Preview.png', 81, (e) => e.folder !== 'salvage');
}

if (values.look) {
  // Up to four across, 375 pixels each.
  const cols = Math.min(4, built.length);
  const cell = 375;
  const rows = Math.ceil(built.length / cols);
  const placed = built.map(({ model }, i) => ({ model: model.clone().ground(), px: ((i % cols) + 0.5) * cell, py: (Math.floor(i / cols) + 0.68) * cell }));
  // Small things are drawn larger, so they fill their cell too.
  const widest = Math.max(...built.map(({ model }) => { const { min, max } = model.bounds(); return Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]); }));
  writeFileSync(values.look, render(placed, cols * cell, rows * cell, Math.min(400, Math.max(130, 240 / widest))));
}
