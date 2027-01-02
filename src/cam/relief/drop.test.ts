import { describe, expect, it } from 'vitest';
import { Cutter } from './cutter';
import { DropIndex, type Mesh } from './drop';

/** Deterministic random numbers. */
function rand(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 2 ** 32);
}

/** A bumpy sheet of triangles, plus loose spikes and upright faces. */
function terrain(seed: number, n: number, step: number, tall: number): Mesh {
  const r = rand(seed);
  const verts: number[] = [];
  const tris: number[] = [];
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) verts.push(i * step + (r() - 0.5) * step * 0.5, j * step + (r() - 0.5) * step * 0.5, r() * tall);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i;
      // Every other face wound the wrong way: it must not matter.
      if ((i + j) % 2) tris.push(a, a + 1, a + n + 2, a, a + n + 1, a + n + 2);
      else tris.push(a, a + n + 2, a + 1, a, a + n + 2, a + n + 1);
    }
  const base = verts.length / 3;
  verts.push(3, 3, 0, 5, 3, 0, 4, 3, tall * 1.5);
  tris.push(base, base + 1, base + 2);
  return { verts: new Float32Array(verts), tris: new Uint32Array(tris) };
}

/** The same answer the slow way: press the bit against thousands of points on every triangle. */
function brute(m: Mesh, c: Cutter, x: number, y: number, k = 60): number {
  let best = -Infinity;
  for (let f = 0; f < m.tris.length; f += 3) {
    const p = [0, 1, 2].map((i) => [0, 1, 2].map((a) => m.verts[m.tris[f + i]! * 3 + a]!));
    for (let i = 0; i <= k; i++)
      for (let j = 0; j <= k - i; j++) {
        const w = [i / k, j / k, (k - i - j) / k];
        const q = [0, 1, 2].map((a) => w[0]! * p[0]![a]! + w[1]! * p[1]![a]! + w[2]! * p[2]![a]!);
        const d = Math.hypot(q[0]! - x, q[1]! - y);
        if (d <= c.r) best = Math.max(best, q[2]! - c.rise(d));
      }
  }
  return best;
}

const CUTTERS: [string, Cutter][] = [
  ['flat', Cutter.flat(1.5)],
  ['ball', Cutter.ball(1.5)],
  ['tapered ball', new Cutter(3, 0.8, 6)],
  ['wide tapered ball', new Cutter(3, 0.5, 30)],
];

describe('how low the bit can go', () => {
  it.each(CUTTERS)('%s: matches pressing the bit against every point of the model', (_, c) => {
    for (const [seed, step, tall] of [[1, 1.5, 2], [2, 0.7, 0.4], [3, 4, 9]] as const) {
      const m = terrain(seed, 6, step, tall);
      const index = new DropIndex(m, c);
      const r = rand(seed + 50);
      for (let i = 0; i < 25; i++) {
        const x = -1 + r() * (6 * step + 2);
        const y = -1 + r() * (6 * step + 2);
        const exact = index.drop(x, y);
        const slow = brute(m, c, x, y);
        // Points can only miss the highest spot, never pass it.
        expect(exact).toBeGreaterThanOrEqual(slow - 1e-4);
        expect(exact).toBeLessThan(slow + 0.05 + 0.03 * tall * (c.side < 3 || c.tip === 0 ? 2 : 1.5));
      }
    }
  });

  it('sits on a flat top, and beside an upright wall only once clear of it', () => {
    // A 10 mm square block, 4 tall, as a top face and one wall.
    const m: Mesh = {
      verts: new Float32Array([0, 0, 4, 10, 0, 4, 10, 10, 4, 0, 10, 4, 0, 0, 0, 0, 10, 0]),
      tris: new Uint32Array([0, 1, 2, 0, 2, 3, 0, 3, 5, 0, 5, 4]),
    };
    for (const [, c] of CUTTERS) {
      const index = new DropIndex(m, c);
      expect(index.drop(5, 5)).toBeCloseTo(4, 6);
      expect(index.drop(-c.r - 0.01, 5, 0)).toBe(0);
      expect(index.drop(-c.r + 0.01, 5, 0)).toBeCloseTo(Math.max(0, 4 - c.rise(c.r - 0.01)), 4);
    }
  });

  it('rolls a ball over a ball-shaped dome at the right height', () => {
    // A finely faceted dome of radius 10: the tip follows a sphere of radius 10 + r, less r.
    const verts: number[] = [0, 0, 10];
    const tris: number[] = [];
    const [rings, seg] = [120, 240];
    for (let j = 1; j <= rings; j++) for (let i = 0; i < seg; i++) {
      const a = (j / rings) * (Math.PI / 2);
      const b = (i / seg) * 2 * Math.PI;
      verts.push(10 * Math.sin(a) * Math.cos(b), 10 * Math.sin(a) * Math.sin(b), 10 * Math.cos(a));
    }
    const at = (j: number, i: number) => (j === 0 ? 0 : 1 + (j - 1) * seg + (i % seg));
    for (let j = 0; j < rings; j++) for (let i = 0; i < seg; i++) tris.push(at(j, i), at(j + 1, i), at(j + 1, i + 1), at(j, i), at(j + 1, i + 1), at(j, i + 1));
    const index = new DropIndex({ verts: new Float32Array(verts), tris: new Uint32Array(tris) }, Cutter.ball(1.5));
    for (const d of [0, 2, 5, 8, 10]) expect(Math.abs(index.drop(d * 0.8, d * 0.6, 0) - (Math.sqrt(11.5 ** 2 - d * d) - 1.5))).toBeLessThan(0.004);
  });
});
