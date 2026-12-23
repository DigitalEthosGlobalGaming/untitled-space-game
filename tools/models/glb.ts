/**
 * Writes a model's levels as one GLB. Each level is one vertex-coloured mesh, plus one more if parts of it
 * glow. The scene holds only the finest level, so a loader that knows nothing of levels shows that one;
 * the others are nodes named `<name>_lod1` and `<name>_lod2`, listed by the MSFT_lod extension. A level that
 * is missing is the same as the one before it.
 *
 * To keep the files small, all levels share one list of vertices and no normals are stored, which in glTF
 * means flat shading. The game works them out and reads the levels in src/render/modelLevels.ts.
 */
import type { Model, Tri } from './geom';

const linear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** Vertices shared by the triangles, of all levels, that have the same surface. */
class Vertices {
  private readonly seen = new Map<string, number>();
  readonly position: number[] = [];
  readonly color: number[] = [];

  index(tris: readonly Tri[]): number[] {
    return tris.flatMap((t) => {
      const c = t.color.map((v) => Math.round(linear(v) * 255));
      return [t.a, t.b, t.c].map((p) => {
        const key = [...p.map((v) => v.toFixed(5)), ...c].join();
        let v = this.seen.get(key);
        if (v === undefined) {
          this.seen.set(key, (v = this.seen.size));
          this.position.push(...p);
          this.color.push(...c, 255);
        }
        return v;
      });
    });
  }
}

export function toGlb(name: string, levels: readonly Model[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  const bufferViews: object[] = [];
  const accessors: object[] = [];
  let offset = 0;
  const push = (data: Float32Array | Uint8Array | Uint16Array, accessor: object, target = 34962): number => {
    // Buffer views start on multiples of 4 bytes.
    const bytes = new Uint8Array(Math.ceil(data.byteLength / 4) * 4);
    bytes.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: data.byteLength, target });
    accessors.push({ bufferView: bufferViews.length - 1, ...accessor });
    chunks.push(bytes);
    offset += bytes.length;
    return accessors.length - 1;
  };

  const own = levels.map((level, k) => ({ level, k })).filter(({ level, k }) => level !== levels[k - 1]);
  const materials: object[] = [];
  const primitives: object[][] = own.map(() => []);
  for (const glow of [false, true]) {
    const parts = own.map(({ level }) => level.tris.filter((t) => t.glow === glow));
    if (parts[0].length === 0) continue;
    const vertices = new Vertices();
    const indices = parts.map((tris) => vertices.index(tris));
    const { position, color } = vertices;
    const count = position.length / 3;
    if (count > 65535) throw new Error(`${name}: too many vertices for 16-bit indices`);
    if (indices.some((i) => i.length === 0)) throw new Error(`${name}: a level has lost its ${glow ? 'glow' : 'body'}`);
    const [min, max] = [Math.min, Math.max].map((f) => [0, 1, 2].map((k) => position.reduce((m, v, i) => (i % 3 === k ? f(m, Math.fround(v)) : m), Math.fround(position[k]))));
    const attributes = {
      POSITION: push(new Float32Array(position), { componentType: 5126, count, type: 'VEC3', min, max }),
      COLOR_0: push(new Uint8Array(color), { componentType: 5121, normalized: true, count, type: 'VEC4' }),
    };
    indices.forEach((index, i) =>
      primitives[i].push({ attributes, indices: push(new Uint16Array(index), { componentType: 5123, count: index.length, type: 'SCALAR' }, 34963), material: materials.length }),
    );
    materials.push({
      name: glow ? 'glow' : 'flat',
      pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 0.85 },
      ...(glow ? { emissiveFactor: parts[0][0].color.map(linear) } : {}),
    });
  }
  const names = own.map(({ k }) => (k > 0 ? `${name}_lod${k}` : name));
  const nodes = names.map((n, i) => ({ name: n, mesh: i, ...(i === 0 && own.length > 1 ? { extensions: { MSFT_lod: { ids: own.slice(1).map((_, j) => j + 1) } } } : {}) }));

  const json = new TextEncoder().encode(
    JSON.stringify({
      asset: { version: '2.0', generator: 'jev-prototype tools/models' },
      ...(own.length > 1 ? { extensionsUsed: ['MSFT_lod'] } : {}),
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes,
      meshes: primitives.map((p, i) => ({ name: names[i], primitives: p })),
      materials,
      accessors,
      bufferViews,
      buffers: [{ byteLength: offset }],
    }),
  );
  const jsonLen = Math.ceil(json.length / 4) * 4;
  const out = new Uint8Array(12 + 8 + jsonLen + 8 + offset);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, out.length, true);
  dv.setUint32(12, jsonLen, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.fill(0x20, 20, 20 + jsonLen);
  out.set(json, 20);
  dv.setUint32(20 + jsonLen, offset, true);
  dv.setUint32(24 + jsonLen, 0x004e4942, true);
  let o = 28 + jsonLen;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}
