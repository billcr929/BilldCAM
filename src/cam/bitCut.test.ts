import { describe, expect, it } from 'vitest';
import { cutSegment, type SimBit } from './bitCut';
import { createGrid, type P3 } from './sim';

const BITS: SimBit[] = [
  { name: 'flat', type: 'flat', diameter: 6 },
  { name: 'ball', type: 'ball', diameter: 6 },
  { name: 'v60', type: 'vbit', diameter: 8, angle: 60 },
  { name: 'v120', type: 'vbit', diameter: 8, angle: 120 },
];
/** Height of the bit's surface at d mm from its centre, worked out apart from the code being tested. */
function surface(b: SimBit, d: number): number {
  const r = b.diameter / 2;
  if (d > r) return Infinity;
  if (b.type === 'flat') return 0;
  return b.type === 'ball' ? r - Math.sqrt(r * r - d * d) : d / Math.tan((b.angle! * Math.PI) / 360);
}

describe('cutting with each bit shape', () => {
  const moves: [P3, P3][] = [
    [[8, 10, -3], [22, 10, -3]],
    [[8, 6, -1], [21, 14, -4]],
    [[21, 14, -4], [8, 6, -0.5]],
    [[15, 10, 2], [15, 10, -4]],
    [[14, 9, -1], [15, 11, -9]],
    [[8, 10, 3], [22, 12, -5]],
  ];
  for (const bit of BITS)
    it(`${bit.name} matches stepping the bit along the move`, () => {
      for (const [a, b] of moves) {
        const g = createGrid({ minX: 0, minY: 0, maxX: 30, maxY: 20 }, -10, 0, 0.7);
        cutSegment(g, bit, a, b);
        const N = 4000;
        for (let j = 0; j < g.ny; j += 1)
          for (let i = 0; i < g.nx; i += 1) {
            const [x, y] = [g.x0 + i * g.cell, g.y0 + j * g.cell];
            let z = 0;
            for (let n = 0; n <= N; n += 4) {
              const t = n / N;
              const d = Math.hypot(a[0] + (b[0] - a[0]) * t - x, a[1] + (b[1] - a[1]) * t - y);
              z = Math.min(z, a[2] + (b[2] - a[2]) * t + surface(bit, d));
            }
            // Stepping never goes lower than the true cut, and misses it by little.
            const got = g.h[j * g.nx + i]!;
            expect(got).toBeLessThan(z + 1e-4);
            // Right at the rim of the bit, stepping can miss a cell the move just reaches.
            const rim = [-0.02, 0.02].some((e) => surfaceNear(bit, a, b, x, y, e) !== surfaceNear(bit, a, b, x, y, 0));
            if (!rim) expect(got).toBeGreaterThan(z - 0.03);
          }
      }
    });
});

/** Whether the move passes within the bit's radius (plus `e`) of a spot. */
function surfaceNear(bit: SimBit, a: P3, b: P3, x: number, y: number, e: number): boolean {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const L2 = dx * dx + dy * dy;
  const t = L2 ? Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / L2)) : 0;
  return Math.hypot(a[0] + dx * t - x, a[1] + dy * t - y) <= bit.diameter / 2 + e;
}
