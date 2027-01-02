import { describe, expect, it } from 'vitest';
import type { Vec } from '../core/geometry';
import { cleanOutlines, contourArea, contourBounds, tidy, type Contour, type Seg } from './outline';

const poly = (...pts: Vec[]): Contour => pts.map((a, i): Seg => ({ kind: 'line', a, b: pts[(i + 1) % pts.length]! }));
const box = (x0: number, y0: number, x1: number, y1: number) => poly([x0, y0], [x1, y0], [x1, y1], [x0, y1]);

const K = 0.5522847498;
/** A circle as four curves. */
function round(cx: number, cy: number, r: number, cw = false): Contour {
  const p = (x: number, y: number): Vec => [cx + x * r, cy + (cw ? -y : y) * r];
  const q = (ax: number, ay: number, bx: number, by: number): Seg => ({ kind: 'bezier', a: p(ax, ay), c1: p(ax + K * bx, ay + K * by), c2: p(bx + K * ax, by + K * ay), b: p(bx, by) });
  return [q(1, 0, 0, 1), q(0, 1, -1, 0), q(-1, 0, 0, -1), q(0, -1, 1, 0)];
}
const total = (cs: readonly Contour[]) => cs.reduce((s, c) => s + contourArea(c), 0);

describe('cleanOutlines', () => {
  it('joins two boxes into one with eight corners', () => {
    const out = cleanOutlines([box(0, 0, 10, 10), box(5, 5, 15, 15)], 0.002);
    expect(out).toHaveLength(1);
    expect(out[0]).toHaveLength(8);
    expect(total(out)).toBeCloseTo(175, 6);
  });

  it('cuts curves where they really cross', () => {
    const out = cleanOutlines([round(0, 0, 10), round(12, 0, 10)], 0.002);
    expect(out).toHaveLength(1);
    // Two circles share a lens; the crossings are at x = 6, y = ±8.
    const lens = 2 * 100 * Math.acos(0.6) - 6 * 16;
    expect(total(out) / (2 * Math.PI * 100 - lens)).toBeCloseTo(1, 3);
    const corners = out[0]!.map((s) => s.a).filter(([x]) => Math.abs(x - 6) < 1e-6);
    expect(corners).toHaveLength(2);
    // These curves are true circles to within 0.03%.
    for (const [, y] of corners) expect(Math.abs(Math.abs(y) - 8)).toBeLessThan(0.005);
    expect(out[0]!.every((s) => s.kind === 'bezier')).toBe(true);
  });

  it('fills a shape drawn inside another the same way round, and leaves a hole drawn the other way', () => {
    expect(cleanOutlines([round(0, 0, 10), round(0, 0, 4)], 0.002)).toHaveLength(1);
    const ring = cleanOutlines([round(0, 0, 10), round(0, 0, 4, true)], 0.002);
    expect(ring.map((c) => Math.sign(contourArea(c))).sort()).toEqual([-1, 1]);
  });

  it('gives the same answer whichever way the font draws', () => {
    const cw = cleanOutlines([round(0, 0, 10, true), round(12, 0, 10, true)], 0.002);
    expect(total(cw)).toBeCloseTo(total(cleanOutlines([round(0, 0, 10), round(12, 0, 10)], 0.002)), 6);
  });

  it('joins boxes that share an edge, or lie exactly on each other', () => {
    expect(cleanOutlines([box(0, 0, 10, 10), box(10, 0, 20, 10)], 0.002)).toEqual([expect.toSatisfy((c: Contour) => c.length === 4 && Math.abs(contourArea(c) - 200) < 1e-6)]);
    expect(cleanOutlines([round(3, 3, 5), round(3, 3, 5)], 0.002).map((c) => c.length)).toEqual([4]);
  });

  it('splits a figure eight into two', () => {
    const out = cleanOutlines([poly([0, 0], [10, 10], [10, 0], [0, 10])], 0.002);
    expect(out).toHaveLength(2);
    expect(total(out)).toBeCloseTo(50, 3);
  });

  it('drops specks and handles nothing at all', () => {
    expect(cleanOutlines([box(0, 0, 10, 10), box(20, 20, 20.01, 20.01)], 0.002)).toHaveLength(1);
    expect(cleanOutlines([], 0.002)).toEqual([]);
  });
});

describe('tidy', () => {
  it('makes one line of several in a row, wherever the outline starts', () => {
    const c = tidy(poly([5, 0], [8, 0], [10, 0], [10, 10], [0, 10], [0, 0]), 1e-4);
    expect(c).toHaveLength(4);
    expect(contourArea(c)).toBeCloseTo(100, 9);
    c.forEach((s, i) => expect(s.b).toEqual(c[(i + 1) % c.length]!.a));
  });

  it('turns a straight curve into a line and drops pieces with no length', () => {
    const c = tidy([{ kind: 'bezier', a: [0, 0], c1: [3, 0], c2: [6, 0], b: [10, 0] }, { kind: 'line', a: [10, 0], b: [10, 0] }, ...poly([10, 0], [10, 10], [0, 0]).slice(0, 2)], 1e-4);
    expect(c.map((s) => s.kind)).toEqual(['line', 'line', 'line']);
  });
});

it('contourBounds follows curves, not their handles', () => {
  const b = contourBounds([round(5, 5, 10)])!;
  for (const [got, want] of [[b.minX, -5], [b.minY, -5], [b.maxX, 15], [b.maxY, 15]] as const) expect(got).toBeCloseTo(want, 9);
  expect(contourBounds([[{ kind: 'bezier', a: [0, 0], c1: [0, 4], c2: [4, 4], b: [4, 0] }]])!.maxY).toBeCloseTo(3, 9);
});
