import { describe, expect, it } from 'vitest';
import { minus } from './clip';
import { MoveList, type Pt } from './moves';
import { pocket, pocketRings } from './pocket';

const circle = (r: number, n = 360) => Array.from({ length: n }, (_, i) => ({ x: Math.round(Math.cos((i / n) * 2 * Math.PI) * r * 1000), y: Math.round(Math.sin((i / n) * 2 * Math.PI) * r * 1000) }));
const rect = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0 * 1000, y: y0 * 1000 },
  { x: x1 * 1000, y: y0 * 1000 },
  { x: x1 * 1000, y: y1 * 1000 },
  { x: x0 * 1000, y: y1 * 1000 },
];

describe('pocket around a hole in the middle', () => {
  // Bill's job (12-27): a round pocket with a rectangle cut through its middle.
  const region = minus([circle(42)], [rect(-20, -15, 20, 15)]);
  const p = { r: 3.175, stepover: 0.4 * 6.35, stepdown: 3, climb: true };

  it('never stays down for a long link across wood not cut yet', () => {
    const rings = pocketRings(region, p);
    if (typeof rings === 'string') throw new Error(rings);
    const key = (a: Pt, b: Pt) => `${a[0].toFixed(3)},${a[1].toFixed(3)}>${b[0].toFixed(3)},${b[1].toFixed(3)}`;
    const onRing = new Set<string>();
    for (const l of rings.loops) l.forEach((q, i) => onRing.add(key(q, l[(i + 1) % l.length]!)));
    const out = new MoveList(30);
    expect(pocket(region, 18, 12, p, out)).toBeNull();
    let longest = 0;
    out.moves.forEach((m, i) => {
      const prev = out.moves[i - 1];
      if (!prev || m.kind !== 'cut' || prev.kind !== 'cut' || Math.abs(m.z - prev.z) > 1e-9) return;
      const a: Pt = [prev.x, prev.y];
      const b: Pt = [m.x, m.y];
      if (onRing.has(key(a, b))) return;
      longest = Math.max(longest, Math.hypot(b[0] - a[0], b[1] - a[1]));
    });
    // Links between passes cross the floor just cleared; within a pass they're one short step.
    expect(longest).toBeLessThanOrEqual(2 * p.stepover + 1e-6);
  });
});
