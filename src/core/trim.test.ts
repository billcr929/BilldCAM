import { describe, expect, it } from 'vitest';
import { findAreas } from './areas';
import { applyCommand, type Command } from './commands';
import { dist, type Vec } from './geometry';
import { parseDocument, serializeDocument } from './file';
import { curvePoint } from './intersect';
import { createDocument, type BilldDocument } from './model';
import { findLoops, regionArea, regionAt } from './regions';
import { buildModel, modelBounds } from './solid';
import { distToCurve, resolveCurve } from './sketchQuery';
import { trimPreview } from './trim';

function run(doc: BilldDocument, ...cmds: Command[]): BilldDocument {
  for (const cmd of cmds) {
    const r = applyCommand(doc, cmd);
    if (!r.ok) throw new Error(r.error);
    doc = r.doc;
  }
  return doc;
}
const draw = (...cmds: Command[]) => run(createDocument(), ...cmds);
const rect = (x0: number, y0: number, x1: number, y1: number): Command => ({
  type: 'addCurves',
  points: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }],
  curves: [0, 1, 2, 3].map((i) => ({ kind: 'line' as const, a: i, b: (i + 1) % 4 })),
});
const line = (x0: number, y0: number, x1: number, y1: number): Command => ({ type: 'addCurves', points: [{ x: x0, y: y0 }, { x: x1, y: y1 }], curves: [{ kind: 'line', a: 0, b: 1 }] });
const circle = (x: number, y: number, r: number): Command => ({ type: 'addCurves', points: [{ x, y }], curves: [{ kind: 'circle', center: 0, r }] });
/** Click the line under a point, as the tool will. */
const trim = (doc: BilldDocument, x: number, y: number): Command => {
  const near = Object.values(doc.sketch.curves)
    .map((c) => ({ id: c.id, d: distToCurve(resolveCurve(doc.sketch, c), [x, y]) }))
    .sort((a, b) => a.d - b.d)[0]!;
  return { type: 'trimCurve', id: near.id, x, y };
};
const trimAt = (doc: BilldDocument, ...at: Vec[]) => at.reduce((d, [x, y]) => run(d, trim(d, x, y)), doc);
const curves = (doc: BilldDocument) => Object.values(doc.sketch.curves).map((c) => resolveCurve(doc.sketch, c));

describe('trim', () => {
  it('takes the end off a line, back to where another crosses it', () => {
    const doc = trimAt(draw(line(0, 0, 10, 0), line(6, -5, 6, 5)), [9, 0]);
    const c = curves(doc)[0]!;
    expect(c).toMatchObject({ kind: 'line', a: [0, 0], b: [6, 0] });
    expect(curves(doc)).toHaveLength(2);
    // The dropped end is gone from the sketch.
    expect(Object.keys(doc.sketch.points)).toHaveLength(4);
  });

  it('takes the middle out of a line, leaving two', () => {
    const doc = trimAt(draw(line(0, 0, 10, 0), line(3, -5, 3, 5), line(6, -5, 6, 5)), [4, 0]);
    expect(curves(doc).map((c) => c.id)).toEqual(['C4', 'C12', 'C7', 'C10']);
    expect(curves(doc).slice(0, 2)).toMatchObject([{ a: [0, 0], b: [3, 0] }, { a: [6, 0], b: [10, 0] }]);
  });

  it('removes a line nothing crosses', () => {
    expect(curves(trimAt(draw(line(0, 0, 10, 0), line(0, 5, 10, 5)), [4, 0]))).toHaveLength(1);
    expect(curves(trimAt(draw(circle(0, 0, 5)), [5, 0]))).toHaveLength(0);
  });

  it('a circle becomes an arc, whichever piece is clicked', () => {
    const start = draw(circle(0, 0, 5), line(-10, 3, 10, 3));
    const noTop = trimAt(start, [0, 5]);
    expect(curves(noTop)[0]).toMatchObject({ kind: 'arc', id: 'C3', r: 5 });
    expect(distToCurve(curves(noTop)[0]!, [0, -5])).toBeCloseTo(0);
    expect(distToCurve(curves(noTop)[0]!, [0, 5])).toBeGreaterThan(1);
    const noBottom = trimAt(start, [5, 0]);
    expect(distToCurve(curves(noBottom)[0]!, [0, 5])).toBeCloseTo(0);
    expect(distToCurve(curves(noBottom)[0]!, [0, -5])).toBeGreaterThan(1);
  });

  it('two overlapping circles trim to one joined outline', () => {
    const doc = trimAt(draw(circle(0, 0, 10), circle(10, 0, 10)), [10, 0], [0, 0]);
    // Joined at shared points, so it is one shape for offsets and double-click too.
    const loops = findLoops(doc);
    expect(loops).toHaveLength(1);
    const lens = 2 * 100 * Math.acos(0.5) - 5 * Math.sqrt(300);
    expect(Math.abs(loops[0]!.area - (200 * Math.PI - lens))).toBeLessThan(0.5);
    expect(Object.keys(doc.sketch.points)).toHaveLength(4);
  });

  it('two overlapping rectangles trim to an L, a plus of lines to a square', () => {
    const l = trimAt(draw(rect(0, 0, 10, 10), rect(5, 5, 20, 20)), [10, 7], [7, 10], [5, 7], [7, 5]);
    const loops = findLoops(l);
    expect(loops).toHaveLength(1);
    expect(loops[0]!.area).toBeCloseTo(100 + 225 - 25);
    const grid = draw(line(-5, 0, 15, 0), line(-5, 10, 15, 10), line(0, -5, 0, 15), line(10, -5, 10, 15));
    const square = trimAt(grid, [-3, 0], [13, 0], [-3, 10], [13, 10], [0, -3], [0, 13], [10, -3], [10, 13]);
    expect(findLoops(square)).toHaveLength(1);
    expect(findLoops(square)[0]!.area).toBeCloseTo(100);
  });

  it('cuts smooth curves without changing the part that stays', () => {
    const start = draw({ type: 'addCurves', points: [[0, 0], [10, 20], [20, -20], [30, 0]].map(([x, y]) => ({ x: x!, y: y! })), curves: [{ kind: 'bezier', a: 0, c1: 1, c2: 2, b: 3 }] }, line(10, -20, 10, 20));
    const before = curves(start)[0]!;
    const doc = trimAt(start, [25, -4]);
    const after = curves(doc)[0]!;
    expect(after.kind).toBe('bezier');
    if (after.kind !== 'bezier') return;
    expect(after.b[0]).toBeCloseTo(10, 6);
    for (const t of [0, 0.3, 0.6, 1]) expect(distToCurve(before, curvePoint(after, t))).toBeLessThan(1e-3);
    expect(parseDocument(serializeDocument(doc))).toEqual(doc);
  });

  it('only lines that are shown cut', () => {
    let doc = draw(line(0, 0, 10, 0), { type: 'addLayer' }, line(6, -5, 6, 5));
    doc = run(doc, { type: 'setLayerVisible', id: doc.activeLayerId, visible: false });
    const cut = run(doc, { type: 'trimCurve', id: 'C4', x: 9, y: 0 });
    expect(cut.sketch.curves['C4']).toBeUndefined();
  });

  it('refuses locked layers, missing lines and bad numbers, and changes nothing', () => {
    const doc = draw(line(0, 0, 10, 0), { type: 'setLayerLocked', id: 'L1', locked: true });
    for (const cmd of [{ type: 'trimCurve', id: 'C4', x: 1, y: 0 }, { type: 'trimCurve', id: 'C99', x: 1, y: 0 }, { type: 'trimCurve', id: 'C4', x: NaN, y: 0 }] as Command[]) {
      const r = applyCommand(doc, cmd);
      expect(r.ok).toBe(false);
      expect(r.doc).toBe(doc);
    }
  });

  it('shows the piece that will go', () => {
    const doc = draw(line(0, 0, 10, 0), line(6, -5, 6, 5));
    expect(trimPreview(doc, 'C4', [9, 0], 0.01)).toEqual([[6, 0], [10, 0]]);
    const all = trimPreview(draw(circle(0, 0, 5)), 'C3', [5, 0], 0.01)!;
    expect(dist(all[0]!, all[all.length - 1]!)).toBeLessThan(1e-9);
    expect(trimPreview(doc, 'C99', [9, 0], 0.01)).toBeNull();
  });

  it('what is built on an area stays put when the leftovers are trimmed', () => {
    let doc = draw(circle(0, 0, 10), circle(10, 0, 10));
    const r = regionAt(findAreas(doc), [-5, 0])!;
    doc = run(doc, { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'area', key: r.key, holes: [] }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 5 } });
    const before = modelBounds(buildModel(doc));
    const after = buildModel(trimAt(doc, [10, 0], [20, 0]));
    expect(after.steps[0]!.error).toBeNull();
    expect(modelBounds(after)).toEqual(before);
    // Trimming away a line that bounds it does turn it red.
    expect(buildModel(trimAt(doc, [-10, 0])).steps[0]!.error).toMatch(/pick again/);
  });

  it('areas after a trim are the ones left standing', () => {
    const doc = trimAt(draw(rect(0, 0, 10, 10), line(5, -5, 5, 15)), [5, -3], [5, 13]);
    expect(findAreas(doc).map(regionArea).map(Math.round)).toEqual([50, 50]);
    expect(curves(doc)).toHaveLength(5);
  });
});
