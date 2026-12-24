import { describe, expect, it } from 'vitest';
import { meshBounds, type Mesh } from './drop';
import { LEFT_OPEN, fillHoles, openEdges, packMesh, readStl, unpackMesh, type StlResult } from './stl';
import { binaryStl, dome, reliefMesh, textStl } from './testMeshes';

const ok = (r: StlResult | string): StlResult => {
  if (typeof r === 'string') throw new Error(r);
  return r;
};
const size = (m: Mesh) => {
  const b = meshBounds(m);
  return [b.maxX - b.minX, b.maxY - b.minY, b.maxZ - b.minZ];
};
/** The model without the triangles `drop` picks. */
const without = (m: Mesh, drop: (i: number) => boolean): Mesh => ({ verts: m.verts, tris: m.tris.filter((_, k) => !drop(Math.floor(k / 3))) });

describe('STL files', () => {
  const m = dome(20, 10, 24);

  it('reads binary and text files alike, with nothing to report', () => {
    for (const file of [binaryStl(m), textStl(m), binaryStl(m, 'solid but really binary facet')]) {
      const r = ok(readStl(file));
      expect(r.notes).toEqual([]);
      expect(r.mesh.tris.length).toBe(m.tris.length);
      expect(r.mesh.verts.length).toBe(m.verts.length);
      size(r.mesh).forEach((d, i) => expect(d).toBeCloseTo([40, 40, 11][i]!, 3));
      expect(openEdges(r.mesh.tris)).toEqual([]);
      const b = meshBounds(r.mesh);
      expect(b.minX + b.maxX).toBeCloseTo(0, 4);
    }
  });

  it('says what is wrong with files that hold no model', () => {
    const text = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
    expect(readStl(text('hello'))).toBe('Not an STL file');
    expect(readStl(text('x'.repeat(5000)))).toBe('Not an STL file');
    expect(readStl(new ArrayBuffer(0))).toBe('Not an STL file');
    expect(readStl(new ArrayBuffer(84))).toBe('The STL file is empty');
    expect(readStl(text('solid a\nfacet normal 0 0 1\nendsolid a\n'))).toBe('The STL file is empty');
    expect(readStl(binaryStl({ verts: new Float32Array([1, 1, 1]), tris: new Uint32Array([0, 0, 0]) }))).toBe('The STL file has no usable triangles');
  });

  it('keeps what is there when a file is cut short', () => {
    const cut = ok(readStl(binaryStl(m).slice(0, 84 + 50 * 2000 + 17)));
    expect(cut.notes[0]).toMatch(/cut short: [\d,]+ triangles missing/);
    const t = textStl(m);
    const half = ok(readStl(t.slice(0, Math.floor(t.byteLength * 0.8))));
    expect(half.notes[0]).toMatch(/cut short/);
  });

  it('drops triangles with bad numbers and mends the gap they leave', () => {
    const file = binaryStl(m);
    const v = new DataView(file);
    v.setFloat32(84 + 50 * 600 + 12, NaN, true);
    v.setFloat32(84 + 50 * 700 + 16, 3e30, true);
    const r = ok(readStl(file));
    expect(r.notes).toEqual(['2 broken triangles dropped', '2 holes filled']);
    expect(openEdges(r.mesh.tris)).toEqual([]);
    size(r.mesh).forEach((d, i) => expect(d).toBeCloseTo([40, 40, 11][i]!, 3));
  });

  it('fills holes in the surface, of any shape', () => {
    // Top faces come in pairs with bottom ones: 4 per square. Take out a 5 × 3 patch and one lone square.
    const n = 24;
    const hole = (i: number) => {
      const sq = Math.floor(i / 4);
      if (i % 4 > 1 || sq >= n * n) return false;
      const [x, y] = [sq % n, Math.floor(sq / n)];
      return (x >= 8 && x < 13 && y >= 9 && y < 12) || (x === 18 && y === 18);
    };
    const r = ok(readStl(binaryStl(without(m, hole))));
    expect(r.notes).toEqual(['2 holes filled']);
    expect(openEdges(r.mesh.tris)).toEqual([]);
  });

  it('fills one as long as the model: a long thin triangle gone from a coarse drum', () => {
    const [verts, tris, n] = [[] as number[], [] as number[], 24];
    for (let i = 0; i < n; i++) for (const z of [0, 60]) verts.push(10 * Math.cos((i / n) * 2 * Math.PI), 10 * Math.sin((i / n) * 2 * Math.PI), z);
    for (let i = 0; i < n; i++) {
      const [a, b, c, d] = [2 * i, 2 * ((i + 1) % n), 2 * ((i + 1) % n) + 1, 2 * i + 1];
      tris.push(a, b, c, a, c, d);
      if (i > 0 && i < n - 1) tris.push(0, b, a, 1, d, c);
    }
    const drum: Mesh = { verts: new Float32Array(verts), tris: new Uint32Array(tris) };
    expect(openEdges(drum.tris)).toEqual([]);
    const r = ok(readStl(binaryStl(without(drum, (i) => i === 12))));
    expect(r.notes).toEqual(['1 hole filled']);
    expect(openEdges(r.mesh.tris)).toEqual([]);
  });

  it('leaves the outer edge of an open sheet open', () => {
    const bowl = reliefMesh(40, 40, 20, 20, (x, y) => 1 + (x * x + y * y) / 80);
    const sheet = without(bowl, (i) => i >= 4 * 400 || i % 4 > 1);
    const r = fillHoles(sheet);
    expect(r.filled).toBe(0);
    expect(ok(readStl(binaryStl(sheet))).notes).toEqual([LEFT_OPEN]);
  });

  it('closes hairline cracks between corners that nearly meet', () => {
    const soup = binaryStl(m);
    const v = new DataView(soup);
    let s = 1;
    for (let i = 0; i < m.tris.length / 3; i++)
      for (let k = 0; k < 9; k++) {
        const at = 84 + i * 50 + 12 + k * 4;
        s = (s * 16807) % 2147483647;
        v.setFloat32(at, v.getFloat32(at, true) + (s / 2147483647 - 0.5) * 0.0015, true);
      }
    expect(openEdges(ok(readStl(soup)).mesh.tris)).toEqual([]);
  });

  it('simplifies a huge scan without changing its size or shape much', () => {
    const f = (x: number, y: number) => 3 + Math.sin(x / 5) * Math.cos(y / 7);
    const big = reliefMesh(100, 100, 480, 480, f);
    const r = ok(readStl(binaryStl(big), 600_000));
    expect(r.notes[0]).toMatch(/^Simplified from 925,440 to [\d,]+ triangles$/);
    expect(r.mesh.tris.length / 3).toBeLessThan(900_000);
    size(r.mesh).forEach((d, i) => expect(Math.abs(d - [100, 100, size(big)[2]!][i]!)).toBeLessThan(0.3));
  }, 60_000);

  it('packs a model into text and back unchanged', () => {
    const p = packMesh(m);
    const back = unpackMesh(p)!;
    expect(back.verts).toEqual(m.verts);
    expect(back.tris).toEqual(m.tris);
    expect(unpackMesh({ verts: p.verts, tris: p.tris.slice(0, -8) + '!!!!' })).toBeNull();
    expect(unpackMesh({ verts: p.verts.slice(0, 400), tris: p.tris })).toBeNull();
  });
});
