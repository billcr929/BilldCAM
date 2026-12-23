import { describe, expect, it } from 'vitest';
import { angleOf, ccwSweep, dist, polar, type Vec } from './geometry';
import { closestPosition, contacts, curvePart, curvePoint, selfCrossing } from './intersect';
import type { ResolvedCurve } from './sketchQuery';

const line = (a: Vec, b: Vec): ResolvedCurve => ({ id: 'C1', layerId: 'L1', kind: 'line', a, b });
const circle = (center: Vec, r: number): ResolvedCurve => ({ id: 'C2', layerId: 'L1', kind: 'circle', center, r });
const arc = (center: Vec, r: number, from: number, to: number): ResolvedCurve => {
  const [start, end] = [polar(center, r, from), polar(center, r, to)];
  return { id: 'C3', layerId: 'L1', kind: 'arc', center, r, a0: angleOf(center, start), sweep: ccwSweep(from, to), start, end };
};
const bezier = (a: Vec, c1: Vec, c2: Vec, b: Vec): ResolvedCurve => ({ id: 'C4', layerId: 'L1', kind: 'bezier', a, c1, c2, b });

/** Meeting points, checked to be on both curves. */
function meets(a: ResolvedCurve, b: ResolvedCurve): Vec[] {
  const found = contacts(a, b);
  for (const k of found) expect(dist(curvePoint(a, k.ta), curvePoint(b, k.tb))).toBeLessThanOrEqual(1e-3);
  // The same places whichever curve is asked first.
  expect(contacts(b, a)).toHaveLength(found.length);
  return found.map((k) => curvePoint(a, k.ta));
}
const near = (p: Vec | undefined, q: Vec) => {
  expect(p![0]).toBeCloseTo(q[0], 8);
  expect(p![1]).toBeCloseTo(q[1], 8);
};

describe('where curves meet', () => {
  it('two lines', () => {
    const p = meets(line([0, 0], [10, 10]), line([0, 10], [10, 0]));
    expect(p).toHaveLength(1);
    near(p[0], [5, 5]);
    expect(meets(line([0, 0], [10, 0]), line([0, 1], [10, 1]))).toHaveLength(0);
    expect(meets(line([0, 0], [4, 0]), line([5, -1], [5, 1]))).toHaveLength(0);
  });

  it('a line ending on another, just short of it, or just past it, meets it once', () => {
    for (const y of [0, 5e-4, -5e-4]) expect(meets(line([0, 0], [10, 0]), line([5, 5], [5, y]))).toHaveLength(1);
    expect(meets(line([0, 0], [10, 0]), line([5, 5], [5, 0.01]))).toHaveLength(0);
  });

  it('lines lying on each other meet at the ends of the shared part', () => {
    const p = meets(line([0, 0], [10, 0]), line([4, 0], [20, 0]));
    expect(p).toHaveLength(2);
    near(p[0], [4, 0]);
    near(p[1], [10, 0]);
  });

  it('a line and a circle: through, touching, missing', () => {
    const p = meets(line([-10, 3], [10, 3]), circle([0, 0], 5));
    expect(p).toHaveLength(2);
    near(p[0], [-4, 3]);
    near(p[1], [4, 3]);
    expect(meets(line([-10, 5], [10, 5]), circle([0, 0], 5))).toHaveLength(1);
    expect(meets(line([-10, 5.01], [10, 5.01]), circle([0, 0], 5))).toHaveLength(0);
  });

  it('two circles: crossing, touching outside and inside, nested', () => {
    expect(meets(circle([0, 0], 5), circle([6, 0], 5))).toHaveLength(2);
    near(meets(circle([0, 0], 5), circle([8, 0], 3))[0], [5, 0]);
    near(meets(circle([0, 0], 5), circle([2, 0], 3))[0], [5, 0]);
    near(meets(circle([2, 0], 3), circle([0, 0], 5))[0], [5, 0]);
    expect(meets(circle([0, 0], 5), circle([1, 0], 3))).toHaveLength(0);
    expect(meets(circle([0, 0], 5), circle([0, 0], 5))).toHaveLength(0);
  });

  it('an arc only meets a line where the arc is', () => {
    expect(meets(line([-10, 3], [10, 3]), arc([0, 0], 5, -Math.PI / 2, Math.PI / 2))).toHaveLength(1);
  });

  it('smooth curves with lines, circles and each other', () => {
    const s = bezier([0, 0], [10, 20], [20, -20], [30, 0]);
    expect(meets(s, line([-5, 0], [35, 0]))).toHaveLength(3);
    expect(meets(s, circle([15, 0], 10))).toHaveLength(2);
    const turned = bezier([15, -15], [35, -5], [-5, 5], [15, 15]);
    const p = meets(s, turned);
    expect(p.length % 2).toBe(1);
    for (const k of contacts(s, turned)) expect(dist(curvePoint(s, k.ta), curvePoint(turned, k.tb))).toBeLessThan(1e-9);
    // Nine crossings, the most two of these can have.
    const wide = bezier([0, 0], [100, 60], [-60, 60], [40, 0]);
    const tall = bezier([-5, 10], [55, 110], [55, -60], [-5, 42]);
    expect(meets(wide, tall).length).toBeLessThanOrEqual(9);
    // A copy lying exactly on top only meets at the ends.
    expect(meets(s, s)).toHaveLength(2);
  });

  it('smooth curves that touch without crossing meet once', () => {
    const hump = bezier([0, 0], [10, 10], [20, 10], [30, 0]);
    expect(meets(hump, line([0, 7.5], [30, 7.5]))).toHaveLength(1);
    expect(meets(hump, bezier([0, 15], [10, 5], [20, 5], [30, 15]))).toHaveLength(1);
  });

  it('a looped curve crosses itself', () => {
    const c = bezier([0, 0], [30, 20], [-20, 20], [10, 0]);
    const k = selfCrossing(c)!;
    expect(dist(curvePoint(c, k.ta), curvePoint(c, k.tb))).toBeLessThan(1e-9);
    expect(selfCrossing(bezier([0, 0], [10, 20], [20, -20], [30, 0]))).toBeNull();
    // Closed on its own start: a closed curve, not a crossing.
    expect(selfCrossing(bezier([0, 0], [30, 20], [-30, 20], [0, 0]))).toBeNull();
  });
});

describe('parts of curves', () => {
  it('a part lies on the curve it came from', () => {
    for (const c of [line([0, 0], [3, 4]), circle([1, 1], 5), arc([0, 0], 5, 1, 4), bezier([0, 0], [10, 20], [20, -20], [30, 0])]) {
      const part = curvePart(c, 0.2, 0.7);
      for (const s of [0, 0.3, 1]) near(curvePoint(part, s), curvePoint(c, 0.2 + 0.5 * s));
      const p = curvePoint(c, 0.35);
      expect(closestPosition(c, p)).toBeCloseTo(0.35, 6);
    }
  });
});
