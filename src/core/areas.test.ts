import { FillRule, areaPaths, union, type Paths64 } from 'clipper2-ts';
import { describe, expect, it } from 'vitest';
import { findAreas, loopTable, splitLoops } from './areas';
import { applyCommand, type Command } from './commands';
import type { Vec } from './geometry';
import { createDocument, type BilldDocument } from './model';
import { findLoops, findRegions, pointInPolygon, regionArea, regionAt, regionContains, type Region } from './regions';
import { modelBounds, buildModel, stepFootprint } from './solid';

function run(doc: BilldDocument, ...cmds: Command[]): BilldDocument {
  for (const cmd of cmds) {
    const r = applyCommand(doc, cmd);
    if (!r.ok) throw new Error(r.error);
    doc = r.doc;
  }
  return doc;
}
const poly = (...pts: Vec[]): Command => ({
  type: 'addCurves',
  points: pts.map(([x, y]) => ({ x, y })),
  curves: pts.map((_, i) => ({ kind: 'line' as const, a: i, b: (i + 1) % pts.length })),
});
const rect = (x0: number, y0: number, x1: number, y1: number) => poly([x0, y0], [x1, y0], [x1, y1], [x0, y1]);
const line = (x0: number, y0: number, x1: number, y1: number): Command => ({ type: 'addCurves', points: [{ x: x0, y: y0 }, { x: x1, y: y1 }], curves: [{ kind: 'line', a: 0, b: 1 }] });
const circle = (x: number, y: number, r: number): Command => ({ type: 'addCurves', points: [{ x, y }], curves: [{ kind: 'circle', center: 0, r }] });
const bezier = (...p: [Vec, Vec, Vec, Vec]): Command => ({ type: 'addCurves', points: p.map(([x, y]) => ({ x, y })), curves: [{ kind: 'bezier', a: 0, c1: 1, c2: 2, b: 3 }] });

const draw = (...cmds: Command[]) => run(createDocument(), ...cmds);
const sizes = (rs: Region[]) => rs.map(regionArea).sort((a, b) => a - b);
const near = (got: number[], want: number[], digits = 2) => {
  expect(got).toHaveLength(want.length);
  want.forEach((w, i) => expect(got[i]!).toBeCloseTo(w, digits));
};
const pick = (doc: BilldDocument, p: Vec) => {
  const r = regionAt(findAreas(doc), p)!;
  return { kind: 'area' as const, key: r.key, holes: r.holes.map((h) => h.key) };
};
const extrude = (doc: BilldDocument, ...at: Vec[]) =>
  run(doc, { type: 'addStep', kind: 'extrude', profiles: at.map((p) => pick(doc, p)), start: { kind: 'sketch' }, go: { kind: 'distance', d: 5 } });
const stepError = (doc: BilldDocument) => buildModel(doc).steps[0]!.error;
const footArea = (doc: BilldDocument) => {
  const s = stepFootprint(doc, doc.steps[0]!.profiles);
  if (typeof s === 'string') throw new Error(s);
  const a = (p: readonly Vec[]) => Math.abs(p.reduce((t, q, i) => t + q[0] * p[(i + 1) % p.length]![1] - p[(i + 1) % p.length]![0] * q[1], 0) / 2);
  return s.reduce((t, x) => t + a(x.outer) - x.holes.reduce((h, y) => h + a(y), 0), 0);
};

describe('areas where lines cross', () => {
  it('two crossing lines cut a rectangle into four', () => {
    near(sizes(findAreas(draw(rect(0, 0, 10, 10), line(-5, 4, 15, 4), line(3, -5, 3, 15)))), [12, 18, 28, 42]);
  });

  it('four loose lines that cross make the space between them', () => {
    const doc = draw(line(-5, 0, 15, 0), line(-5, 10, 15, 10), line(0, -5, 0, 15), line(10, -5, 10, 15));
    expect(findLoops(doc)).toHaveLength(0);
    near(sizes(findAreas(doc)), [100]);
  });

  it('two overlapping circles make three areas', () => {
    const doc = draw(circle(0, 0, 10), circle(10, 0, 10));
    const lens = 2 * 100 * Math.acos(0.5) - 5 * Math.sqrt(300);
    near(sizes(findAreas(doc)), [lens, 100 * Math.PI - lens, 100 * Math.PI - lens].sort((a, b) => a - b), 0);
    expect(new Set(findAreas(doc).map((r) => r.key)).size).toBe(3);
  });

  it('a line drawn edge to edge splits a shape', () => {
    near(sizes(findAreas(draw(rect(0, 0, 10, 10), line(5, 0, 5, 10)))), [50, 50]);
    // A line that stops inside splits nothing.
    near(sizes(findAreas(draw(rect(0, 0, 10, 10), line(5, 0, 5, 7)))), [100]);
  });

  it('a smooth curve splits a shape, and a looped one closes on itself', () => {
    near(sizes(findAreas(draw(rect(0, 0, 30, 20), bezier([-5, 10], [10, 25], [20, -5], [35, 10])))), [300, 300], 1);
    expect(findAreas(draw(bezier([0, 0], [30, 20], [-20, 20], [10, 0])))).toHaveLength(1);
  });

  it('shapes that only touch stay whole', () => {
    near(sizes(findAreas(draw(circle(0, 0, 5), circle(8, 0, 3)))), [9 * Math.PI, 25 * Math.PI], 0);
    // Touching from inside: a disc and the crescent around it.
    near(sizes(findAreas(draw(circle(0, 0, 5), circle(2, 0, 3)))), [9 * Math.PI, 16 * Math.PI], 0);
    // Lines running smoothly into circles.
    const slot = draw(line(0, 0, 20, 0), line(0, 10, 20, 10), circle(0, 5, 5), circle(20, 5, 5));
    near(sizes(findAreas(slot)), [25 * Math.PI, 25 * Math.PI, 200 - 25 * Math.PI], 0);
  });

  it('two rectangles drawn against each other keep their own names', () => {
    const doc = draw(rect(0, 0, 10, 10), rect(10, 0, 30, 10));
    near(sizes(findAreas(doc)), [100, 200]);
    const part = draw(rect(0, 0, 10, 10), rect(10, 3, 30, 7));
    near(sizes(findAreas(part)), [80, 100]);
    // The same shape drawn twice is one area.
    near(sizes(findAreas(draw(circle(0, 0, 5), circle(0, 0, 5)))), [25 * Math.PI], 0);
    near(sizes(findAreas(draw(rect(0, 0, 10, 10), rect(0, 0, 10, 10)))), [100]);
  });

  it('a hole that crosses nothing is still a hole', () => {
    const doc = draw(rect(0, 0, 20, 10), line(10, -5, 10, 15), circle(5, 5, 2), circle(15, 5, 1));
    near(sizes(findAreas(doc)), [Math.PI, 4 * Math.PI, 100 - 4 * Math.PI, 100 - Math.PI], 1);
  });

  it('a line joining an inner shape to an outer one does not change either', () => {
    near(sizes(findAreas(draw(rect(0, 0, 20, 20), rect(8, 8, 12, 12), line(0, 10, 8, 10)))), [16, 384]);
  });

  it('gives what it gave before when nothing crosses', () => {
    const doc = draw(rect(0, 0, 100, 100), circle(50, 50, 40), rect(40, 40, 60, 60), circle(200, 0, 5), line(300, 0, 310, 0));
    const keys = (rs: Region[]) => rs.map((r) => `${r.key} - ${r.holes.map((h) => h.key).sort().join(' ')}`).sort();
    expect(keys(findAreas(doc))).toEqual(keys(findRegions(findLoops(doc))));
  });

  it('hidden lines split nothing on screen', () => {
    const doc = draw(rect(0, 0, 10, 10), { type: 'addLayer' }, line(5, -5, 5, 15));
    expect(findAreas(doc)).toHaveLength(2);
    const hidden = run(doc, { type: 'setLayerVisible', id: doc.activeLayerId, visible: false });
    expect(findAreas(hidden)).toHaveLength(1);
    expect(findAreas(hidden, true)).toHaveLength(2);
  });
});

describe('building on split areas', () => {
  const circles = () => draw(circle(0, 0, 10), circle(10, 0, 10));

  it('extrudes one side of two overlapping circles', () => {
    const doc = extrude(circles(), [-5, 0]);
    expect(stepError(doc)).toBeNull();
    const b = modelBounds(buildModel(doc))!;
    expect(b.min[0]).toBeCloseTo(-10, 1);
    expect(b.max[0]).toBeCloseTo(5, 1);
  });

  it('every split area can be found again by its key', () => {
    const doc = draw(rect(0, 0, 30, 20), circle(15, 10, 12), bezier([-5, 10], [10, 25], [20, -5], [35, 10]), line(0, 0, 30, 20));
    const table = loopTable(doc);
    const loops = splitLoops(doc);
    expect(loops.length).toBeGreaterThan(8);
    for (const l of loops) expect(table.get(l.key)?.area).toBeCloseTo(l.area, 6);
  });

  it('extrudes the crescent between two circles that touch', () => {
    const doc = extrude(draw(circle(0, 0, 5), circle(2, 0, 3)), [-4, 0]);
    expect(stepError(doc)).toBeNull();
    expect(footArea(doc)).toBeCloseTo(16 * Math.PI, 0);
  });

  it('an area follows its lines when they move, even past where a circle starts', () => {
    let doc = extrude(draw(circle(0, 0, 10), line(-20, -3, 20, -3)), [0, 5]);
    // The line's right crossing passes 3 o'clock on the way up; the area stays the top one.
    for (const y of [-1, 1, 3]) {
      doc = run(doc, { type: 'transformCurves', ids: ['C6'], m: [1, 0, 0, 1, 0, y - doc.sketch.points['P4']!.y] });
      expect(stepError(doc)).toBeNull();
      const want = 100 * Math.acos(y / 10) - y * Math.sqrt(100 - y * y);
      expect(footArea(doc)).toBeCloseTo(want, 0);
    }
  });

  it('a line drawn across a picked area later leaves the step as it was', () => {
    const one = extrude(circles(), [-5, 0]);
    const two = run(one, line(-20, 1, 20, 1), line(-6, -20, -6, 20));
    expect(findAreas(two).length).toBeGreaterThan(3);
    expect(stepError(two)).toBeNull();
    expect(footArea(two)).toBeCloseTo(footArea(one), 6);
    // The same for a whole shape split corner to corner.
    const square = extrude(draw(rect(0, 0, 10, 10)), [5, 5]);
    const cut = run(square, { type: 'addCurves', points: [{ id: 'P2' }, { id: 'P4' }], curves: [{ kind: 'line', a: 0, b: 1 }] });
    expect(stepError(cut)).toBeNull();
    expect(footArea(cut)).toBeCloseTo(100, 6);
  });

  it('turns red when the lines no longer meet, or one is deleted', () => {
    const doc = extrude(circles(), [-5, 0]);
    expect(stepError(run(doc, { type: 'transformCurves', ids: ['C5'], m: [1, 0, 0, 1, 50, 0] }))).toMatch(/pick again/);
    expect(stepError(run(doc, { type: 'deleteCurves', ids: ['C5'] }))).toMatch(/pick again/);
  });

  it('a step picked on screen still builds while another layer that crosses it is hidden', () => {
    let doc = draw(rect(0, 0, 10, 10), line(5, -5, 5, 15), { type: 'addLayer' }, line(-5, 5, 15, 5));
    doc = run(doc, { type: 'setLayerVisible', id: doc.activeLayerId, visible: false });
    doc = extrude(doc, [2, 2]);
    expect(stepError(doc)).toBeNull();
    expect(footArea(doc)).toBeCloseTo(50, 6);
  });
});

describe('random drawings', () => {
  // A repeatable random number source (mulberry32).
  const random = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  it('areas tile exactly what the shapes cover, checked with Clipper', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const rnd = random(seed);
      const at = (): Vec => [rnd() * 100, rnd() * 100];
      const cmds: Command[] = [];
      for (let i = 0; i < 7; i++) {
        const k = rnd();
        if (k < 0.4) cmds.push(circle(...at(), 5 + rnd() * 30));
        else if (k < 0.7) cmds.push(poly(at(), at(), at()));
        else {
          // A closed smooth curve.
          const [x, y] = at();
          cmds.push({ type: 'addCurves', points: [[x, y], [x + 40, y + 10], [x + 30, y + 45], [x, y + 30], [x - 40, y + 20], [x - 25, y - 10]].map(([px, py]) => ({ x: px!, y: py! })), curves: [{ kind: 'bezier', a: 0, c1: 1, c2: 2, b: 3 }, { kind: 'bezier', a: 3, c1: 4, c2: 5, b: 0 }] });
        }
      }
      // Each shape on its own, before any crossing.
      const alone = cmds.map((c) => findLoops(draw(c))[0]!);
      const doc = draw(...cmds);
      const areas = findAreas(doc);

      // Together the areas cover all shapes and any gap they enclose.
      const paths: Paths64 = alone.map((l) => l.polygon.map(([x, y]) => ({ x: Math.round(x * 1000), y: Math.round(y * 1000) })));
      const outside = union(paths, FillRule.NonZero).filter((p) => areaPaths([p]) > 0);
      const filled = areaPaths(union(outside, FillRule.NonZero)) / 1e6;
      const sum = areas.reduce((s, r) => s + regionArea(r), 0);
      expect(Math.abs(sum - filled), `seed ${seed}: total`).toBeLessThan(1);

      // No area is half in and half out of a shape: the areas inside a shape add up to it.
      const points: Vec[] = Array.from({ length: 400 }, at);
      const sampled = points.map((p) => areas.filter((r) => regionContains(r, p)));
      for (const hits of sampled) expect(hits.length, `seed ${seed}: overlap`).toBeLessThanOrEqual(1);
      const seen = new Map<Region, string>();
      points.forEach((p, i) => {
        const r = sampled[i]![0];
        // Outlines are drawn to 0.005 mm, so skip points right on a line.
        const eps = 0.02;
        const code = (q: Vec) => alone.map((l) => (pointInPolygon(q, l.polygon) ? 1 : 0)).join('');
        const own = code(p);
        if ([[eps, 0], [-eps, 0], [0, eps], [0, -eps]].some(([dx, dy]) => code([p[0] + dx!, p[1] + dy!]) !== own)) return;
        if (own.includes('1')) expect(r, `seed ${seed}: ${p} has no area`).toBeDefined();
        if (!r) return;
        if (seen.has(r)) expect(own, `seed ${seed}: area spans a line`).toBe(seen.get(r));
        seen.set(r, own);
      });

      // Every key finds the same place again.
      const table = loopTable(doc);
      for (const r of areas) expect(Math.abs((table.get(r.key)?.area ?? NaN) - r.outer.area), `seed ${seed}: ${r.key}`).toBeLessThan(0.02);
    }
  });
});
