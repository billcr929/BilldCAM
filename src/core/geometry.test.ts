import { describe, expect, it } from 'vitest';
import { angleOnArc, arcPoints, arcThrough, ccwSweep, circleThrough, dist, distToArc, distToSegment, polygonCorners, segmentTouchesBox, TAU } from './geometry';

describe('geometry', () => {
  it('finds the circle through three points', () => {
    const c = circleThrough([10, 0], [0, 10], [-10, 0])!;
    expect(c.center[0]).toBeCloseTo(0, 12);
    expect(c.center[1]).toBeCloseTo(0, 12);
    expect(c.r).toBeCloseTo(10, 12);
    expect(circleThrough([0, 0], [1, 1], [2, 2])).toBeNull();
    expect(circleThrough([0, 0], [0, 0], [0, 0])).toBeNull();
  });

  it('makes three-point arcs counter-clockwise', () => {
    // Through the top: start (10,0) -> (-10,0) counter-clockwise.
    const top = arcThrough([10, 0], [-10, 0], [0, 10])!;
    expect(top.swapped).toBe(false);
    // Through the bottom: the same ends, so start and end swap.
    const bottom = arcThrough([10, 0], [-10, 0], [0, -10])!;
    expect(bottom.swapped).toBe(true);
    expect(bottom.start).toEqual([-10, 0]);
    expect(bottom.end).toEqual([10, 0]);
  });

  it('measures sweeps and angles on arcs', () => {
    expect(ccwSweep(0, Math.PI / 2)).toBeCloseTo(Math.PI / 2);
    expect(ccwSweep(Math.PI / 2, 0)).toBeCloseTo(1.5 * Math.PI);
    expect(ccwSweep(1, 1)).toBeCloseTo(TAU);
    expect(angleOnArc(0.5, 0, 1)).toBe(true);
    expect(angleOnArc(-0.5, 0, 1)).toBe(false);
    expect(angleOnArc(0, 3, 0.5)).toBe(true); // wraps past 2π
  });

  it('measures distance to segments and arcs', () => {
    expect(distToSegment([5, 3], [0, 0], [10, 0])).toBeCloseTo(3);
    expect(distToSegment([-4, 3], [0, 0], [10, 0])).toBeCloseTo(5);
    // Quarter arc from 0 to 90 degrees, radius 10.
    expect(distToArc([0, 12], [0, 0], 10, 0, Math.PI / 2)).toBeCloseTo(2);
    expect(distToArc([0, -10], [0, 0], 10, 0, Math.PI / 2)).toBeCloseTo(Math.hypot(10, 10));
  });

  it('turns arcs into points within tolerance', () => {
    const tol = 0.01;
    const pts = arcPoints([0, 0], 50, 0, TAU, tol);
    expect(dist(pts[0]!, pts[pts.length - 1]!)).toBeLessThan(1e-9);
    for (let i = 1; i < pts.length; i++) {
      const mid: [number, number] = [(pts[i - 1]![0] + pts[i]![0]) / 2, (pts[i - 1]![1] + pts[i]![1]) / 2];
      expect(50 - Math.hypot(...mid)).toBeLessThanOrEqual(tol + 1e-12);
    }
  });

  it('tells if a segment touches a box', () => {
    const box = { minX: 0, minY: 0, maxX: 10, maxY: 10 };
    expect(segmentTouchesBox([-5, 5], [15, 5], box)).toBe(true);
    expect(segmentTouchesBox([-5, -5], [-1, 20], box)).toBe(false);
    expect(segmentTouchesBox([2, 2], [3, 3], box)).toBe(true);
    expect(segmentTouchesBox([-5, 4], [4, -5], box)).toBe(false);
    expect(segmentTouchesBox([-5, 6], [6, -5], box)).toBe(true);
  });

  it('places regular polygon corners', () => {
    const hex = polygonCorners([0, 0], [10, 0], 6);
    expect(hex).toHaveLength(6);
    expect(hex[0]).toEqual([10, 0]);
    for (const p of hex) expect(Math.hypot(...p)).toBeCloseTo(10, 12);
    expect(hex[3]![0]).toBeCloseTo(-10, 12);
  });
});
