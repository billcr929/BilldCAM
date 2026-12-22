import type { Paths64 } from 'clipper2-ts';
import { describe, expect, it } from 'vitest';
import { pieces } from './clip';
import { Outline, axisLines, medialAxis, type Axis, type AxisPoint } from './medial';
import { SHAPES, box, circle, poly, scribble, star } from './testShapes';

/** Distance to the outline the slow, obvious way. */
function plainDistance(region: Paths64, x: number, y: number): number {
  let best = Infinity;
  for (const path of region)
    path.forEach((p, i) => {
      const q = path[(i + 1) % path.length]!;
      const [ax, ay, dx, dy] = [p.x / 1000, p.y / 1000, (q.x - p.x) / 1000, (q.y - p.y) / 1000];
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, Math.hypot(x - ax - dx * t, y - ay - dy * t));
    });
  return best;
}

/** How far inside the best circle on the link from A to B a point is. Exact: circles in between count too. */
function reach(A: AxisPoint, B: AxisPoint, x: number, y: number): number {
  const L = Math.hypot(B.x - A.x, B.y - A.y);
  if (L < 1e-9) return A.r - Math.hypot(x - A.x, y - A.y);
  const [ux, uy] = [(B.x - A.x) / L, (B.y - A.y) / L];
  const along = (x - A.x) * ux + (y - A.y) * uy;
  const side = Math.abs((x - A.x) * uy - (y - A.y) * ux);
  const m = (B.r - A.r) / L;
  const best = Math.abs(m) < 1 ? along + (m * side) / Math.sqrt(1 - m * m) : m > 0 ? L : 0;
  const t = Math.max(0, Math.min(L, best));
  return A.r + m * t - Math.hypot(t - along, side);
}

/** The most the circles along the axis stick out of the area, and the most they fall short of filling it. */
function errors(region: Paths64, axis: Axis): { over: number; short: number } {
  const o = new Outline(region);
  let over = 0;
  const lines = [...axis.points.map((p) => [p, p] as const), ...axis.links.map(([a, b]) => [axis.points[a]!, axis.points[b]!] as const)];
  for (const [A, B] of lines) {
    const n = Math.max(1, Math.ceil(Math.hypot(A.x - B.x, A.y - B.y) / 0.05));
    for (let i = 0; i <= n; i++) {
      const [x, y, r] = [A.x + ((B.x - A.x) * i) / n, A.y + ((B.y - A.y) * i) / n, A.r + ((B.r - A.r) * i) / n];
      over = Math.max(over, o.inside(x, y) || r < 1e-3 ? r - o.distance(x, y) : r);
    }
  }
  // The surface a V-bit leaves is as deep at each spot as the best circle reaches past it.
  let short = 0;
  const xs = region.flat().map((p) => p.x / 1000);
  const ys = region.flat().map((p) => p.y / 1000);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  for (let i = 0; i < 40; i++)
    for (let j = 0; j < 40; j++) {
      const x = x0 + ((x1 - x0) * (i + 0.437)) / 40;
      const y = y0 + ((y1 - y0) * (j + 0.613)) / 40;
      if (!o.inside(x, y)) continue;
      let got = 0;
      for (const [A, B] of lines) got = Math.max(got, reach(A, B, x, y));
      short = Math.max(short, o.distance(x, y) - got);
    }
  return { over, short };
}

describe('distance to the outline', () => {
  it('matches the plain way, inside and out', () => {
    const region = scribble(3);
    const o = new Outline(region);
    for (let i = 0; i < 400; i++) {
      const [x, y] = [-10 + ((i * 37) % 101) * 0.5, -10 + ((i * 61) % 103) * 0.5];
      expect(o.distance(x, y)).toBeCloseTo(plainDistance(region, x, y), 9);
    }
  });
});

describe('inside or not', () => {
  it('is right level with a corner, where rounding could miss an edge', () => {
    // The star's inner corners share a height; a line between them runs inside it.
    const region = star(5, 20, 8);
    const o = new Outline([...box(-40, -40, 40, 40), ...region.map((p) => [...p].reverse())]);
    for (const p of region[0]!) for (let x = -39.5; x < 40; x += 0.37) expect(o.inside(x, p.y / 1000)).toBe(!new Outline(region).inside(x, p.y / 1000 + 1e-9));
  });
});

describe('centre lines', () => {
  it.each(SHAPES)('%s: circles along them fill the area and never cross its edge', (_, region) => {
    for (const piece of pieces(region)) {
      const e = errors(piece, medialAxis(piece));
      expect(e.over).toBeLessThan(0.004);
      expect(e.short).toBeLessThan(0.013);
    }
  });

  it('hold up on 25 random areas', { timeout: 60000 }, () => {
    for (let seed = 1; seed <= 25; seed++)
      for (const piece of pieces(scribble(seed))) {
        const e = errors(piece, medialAxis(piece));
        expect(e.over, `seed ${seed}`).toBeLessThan(0.004);
        expect(e.short, `seed ${seed}`).toBeLessThan(0.013);
      }
  });

  it('a square is its two diagonals', () => {
    const a = medialAxis(box(0, 0, 20, 20));
    expect(a.points.filter((p) => p.r === 0).map((p) => [p.x, p.y]).sort()).toEqual([[0, 0], [0, 20], [20, 0], [20, 20]]);
    expect(Math.max(...a.points.map((p) => p.r))).toBeCloseTo(10, 6);
    expect(axisLines(a)).toHaveLength(2);
  });

  it('a bar is a ridge with two branches at each end', () => {
    const a = medialAxis(box(0, 0, 60, 4));
    const ridge = a.points.filter((p) => p.r > 1.9999);
    expect(Math.min(...ridge.map((p) => p.x))).toBeCloseTo(2, 4);
    expect(Math.max(...ridge.map((p) => p.x))).toBeCloseTo(58, 4);
    for (const p of ridge) expect(p.y).toBeCloseTo(2, 4);
    expect(a.points.filter((p) => p.r === 0)).toHaveLength(4);
  });

  it('a circle is one plunge, with no spokes from its straight pieces', () => {
    const a = medialAxis(circle(3, 4, 8));
    expect(a.links).toHaveLength(0);
    expect(a.points).toHaveLength(1);
    expect(a.points[0]!.x).toBeCloseTo(3, 2);
    expect(a.points[0]!.y).toBeCloseTo(4, 2);
  });

  it('reach into a very sharp corner', () => {
    const a = medialAxis(poly([0, 0], [40, -0.5], [40, 0.5]));
    expect(a.points.some((p) => p.r === 0 && p.x === 0 && p.y === 0)).toBe(true);
  });

  it('stop at the widest radius asked for', () => {
    const a = medialAxis(box(0, 0, 20, 20), { rMax: 3 });
    expect(Math.max(...a.points.map((p) => p.r))).toBe(3);
    expect(axisLines(a)).toHaveLength(4);
    // Rounded corners as straight pieces don't leave stubs.
    expect(medialAxis(circle(0, 0, 8), { rMax: 3 }).points).toHaveLength(0);
  });
});
