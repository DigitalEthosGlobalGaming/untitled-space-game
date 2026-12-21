import { describe, expect, it } from 'vitest';
import * as dm from './dmath';
import { Rng } from './rng';

interface NodeFs {
  readdirSync(path: string, opts: { withFileTypes: true }): { name: string; isDirectory(): boolean }[];
  readFileSync(path: string, enc: 'utf8'): string;
}
// The project has no node typings (sim code must not use node either).
const fs = (globalThis as unknown as { process: { getBuiltinModule(id: string): NodeFs } }).process.getBuiltinModule('node:fs');
/** Not part of the running sim: the pacing report's scripted player. */
const EXEMPT = /\/game\/pacing\.ts$/;


describe('deterministic maths', () => {
  it('matches Math closely', () => {
    const r = new Rng('dmath');
    let worst = 0;
    const near = (a: number, b: number) => void (worst = Math.max(worst, Math.abs(a - b) / Math.max(1, Math.abs(b))));
    for (let i = 0; i < 3000; i++) {
      const x = r.range(-60, 60);
      const y = r.range(-60, 60);
      near(dm.sin(x), Math.sin(x));
      near(dm.cos(x), Math.cos(x));
      near(dm.atan2(y, x), Math.atan2(y, x));
      near(dm.hypot(x, y), Math.hypot(x, y));
      near(dm.exp(x / 10), Math.exp(x / 10));
      near(dm.log(Math.abs(x)), Math.log(Math.abs(x)));
      const p = r.range(0, 3);
      near(dm.pow(Math.abs(y), p), Math.pow(Math.abs(y), p));
    }
    near(dm.pow(0.95, 0.05 / 60), Math.pow(0.95, 0.05 / 60));
    expect(worst).toBeLessThan(1e-14);
  });

  it('handles the edges', () => {
    expect(dm.atan2(0, 0)).toBe(0);
    expect(dm.atan2(0, -1)).toBe(Math.PI);
    expect(dm.atan2(-0, -1)).toBe(Math.PI);
    expect(dm.atan2(1, 0)).toBe(Math.PI / 2);
    expect(dm.atan2(-1, 0)).toBe(-Math.PI / 2);
    expect(dm.exp(0)).toBe(1);
    expect(dm.exp(-800)).toBe(0);
    expect(dm.pow(0, 2)).toBe(0);
    expect(dm.pow(3, 0)).toBe(1);
  });

  it('sim code uses it instead of the engine-dependent Math functions', () => {
    const bad = /Math\.(sin|cos|tan|asin|acos|atan2?|exp|expm1|log|log2|log10|log1p|pow|hypot|cbrt|sinh|cosh|tanh|random)\(|[\w)\]] \*\* |localeCompare|Date\.now/;
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = `${dir}/${e.name}`;
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') && !EXEMPT.test(p))
          fs.readFileSync(p, 'utf8')
            .split('\n')
            .forEach((l, i) => {
              if (bad.test(l) && !/^\s*(\/\/|\*|\/\*)/.test(l)) found.push(`${p}:${i + 1}: ${l.trim()}`);
            });
      }
    };
    for (const d of ['sim', 'content', 'game']) walk(new URL(`../${d}`, import.meta.url).pathname);
    expect(found).toEqual([]);
  });
});
