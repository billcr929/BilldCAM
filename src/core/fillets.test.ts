import { describe, expect, it } from 'vitest';
import { applyCommand, type Command } from './commands';
import { measure } from './constraints';
import { parseDocument, serializeDocument } from './file';
import { finishedSketch } from './fillets';
import { cross, dist, dot, sub, type Vec } from './geometry';
import { createDocument, type BilldDocument } from './model';
import { offsetSelection, type Corners } from './offset';
import { findLoops, regionArea, findRegions } from './regions';
import { boundsOf, resolveCurve, visibleCurves, type ResolvedCurve } from './sketchQuery';
import { buildModel, modelBounds } from './solid';
import { loadSolver } from './solver';
import { deepFreeze } from './store';

await loadSolver();

function run(doc: BilldDocument, ...cmds: Command[]): BilldDocument {
  for (const cmd of cmds) {
    const r = applyCommand(deepFreeze(doc), cmd);
    if (!r.ok) throw new Error(`${cmd.type}: ${r.error}`);
    doc = r.doc;
  }
  return doc;
}
const errorOf = (doc: BilldDocument, cmd: Command): string | null => {
  const r = applyCommand(doc, cmd);
  return r.ok ? null : r.error;
};
const outline = (doc: BilldDocument) => findLoops(doc)[0]!;
const arcs = (doc: BilldDocument) => visibleCurves(doc).filter((c): c is Extract<ResolvedCurve, { kind: 'arc' }> => c.kind === 'arc');

/** A closed shape of straight lines: points P2.., lines after them. */
const shape = (...pts: [number, number][]): BilldDocument =>
  run(createDocument('mm'), {
    type: 'addCurves',
    points: pts.map(([x, y]) => ({ x, y })),
    curves: pts.map((_, i) => ({ kind: 'line', a: i, b: (i + 1) % pts.length })),
  });
// 100 x 60, corners P2..P5, lines C6..C9.
const box = shape([0, 0], [100, 0], [100, 60], [0, 60]);
const ALL = ['P2', 'P3', 'P4', 'P5'];
const fillet = (size: number, points = ALL): Command => ({ type: 'addFillet', kind: 'fillet', size, points });
/** Corner area a fillet takes off a square corner. */
const off = (r: number) => (1 - Math.PI / 4) * r * r;

/** Every join in the outline must be smooth where a fillet touches, and closed everywhere. */
function checkSmooth(doc: BilldDocument) {
  const { sketch, corners } = finishedSketch(doc);
  for (const id of corners.keys()) {
    const c = sketch.curves[id]!;
    if (c.kind !== 'arc') continue;
    const at = (p: string): Vec => [sketch.points[p]!.x, sketch.points[p]!.y];
    expect(dist(at(c.center), at(c.start))).toBeCloseTo(dist(at(c.center), at(c.end)), 6);
    for (const p of [c.start, c.end]) {
      const next = Object.values(sketch.curves).find((o) => o.id !== id && ((o.kind === 'line' && (o.a === p || o.b === p)) || (o.kind === 'arc' && (o.start === p || o.end === p))))!;
      const radius = sub(at(p), at(c.center));
      if (next.kind === 'line') expect(dot(radius, sub(at(next.b), at(next.a)))).toBeCloseTo(0, 6);
      else if (next.kind === 'arc') expect(cross(radius, sub(at(p), at(next.center)))).toBeCloseTo(0, 5);
    }
  }
}

describe('rounding corners', () => {
  it('rounds many corners at once, and the radius can change later', () => {
    let doc = run(box, fillet(10));
    expect(arcs(doc)).toHaveLength(4);
    expect(arcs(doc).every((a) => Math.abs(a.r - 10) < 1e-9)).toBe(true);
    expect(outline(doc).area).toBeCloseTo(6000 - 4 * off(10), 0);
    checkSmooth(doc);
    const id = doc.fillets[0]!.id;
    doc = run(doc, { type: 'setFillet', id, size: 3 });
    expect(outline(doc).area).toBeCloseTo(6000 - 4 * off(3), 0);
    doc = run(doc, { type: 'deleteFillet', id });
    expect(outline(doc).area).toBeCloseTo(6000, 9);
    expect(doc.sketch).toEqual(box.sketch);
  });

  it('corners can be added, dropped, or given a radius of their own', () => {
    let doc = run(box, fillet(10));
    const id = doc.fillets[0]!.id;
    doc = run(doc, fillet(4, ['P2']));
    expect(doc.fillets.map((f) => [f.size, f.points])).toEqual([[10, ['P3', 'P4', 'P5']], [4, ['P2']]]);
    expect(outline(doc).area).toBeCloseTo(6000 - 3 * off(10) - off(4), 0);
    doc = run(doc, { type: 'setFillet', id, points: ['P3', 'P2'] });
    expect(doc.fillets.map((f) => [f.size, f.points])).toEqual([[10, ['P3', 'P2']]]);
    doc = run(doc, { type: 'setFillet', id, points: [] });
    expect(doc.fillets).toEqual([]);
  });

  it('fillets the whole width: a slot with round ends', () => {
    const doc = run(box, fillet(30));
    expect(finishedSketch(doc).usedUp).toEqual(new Set(['C7', 'C9']));
    expect(findLoops(doc)).toHaveLength(1);
    expect(outline(doc).area).toBeCloseTo(40 * 60 + Math.PI * 900, -1);
    checkSmooth(doc);
    expect(errorOf(box, fillet(30.01))).toMatch(/Too big/);
  });

  it('works on sharp, blunt and inside corners', () => {
    const ell = shape([0, 0], [80, 0], [95, 40], [40, 35], [30, 90], [0, 70]);
    const doc = run(ell, fillet(5, ['P2', 'P3', 'P4', 'P5', 'P6', 'P7']));
    expect(arcs(doc)).toHaveLength(6);
    checkSmooth(doc);
    // The inside corner at P5 gains material, the rest lose some.
    const inside = run(ell, fillet(5, ['P5']));
    expect(outline(inside).area).toBeGreaterThan(outline(ell).area);
    checkSmooth(run(shape([0, 0], [100, 5], [0, 10]), fillet(2, ['P2', 'P3', 'P4'])));
  });

  it('works where a line meets an arc, and where two arcs meet', () => {
    // A D shape: a straight side and a bulge, meeting at two corners.
    const dee = run(createDocument('mm'), {
      type: 'addCurves',
      points: [{ x: 0, y: 0 }, { x: 0, y: -40 }, { x: 0, y: 40 }, { x: 30, y: 0 }],
      curves: [{ kind: 'line', a: 1, b: 2 }, { kind: 'arc', center: 3, start: 1, end: 2 }],
    });
    // The arc above runs counter-clockwise from the bottom, round the right-hand side.
    const doc = run(dee, fillet(6, ['P3', 'P4']));
    expect(arcs(doc)).toHaveLength(3);
    checkSmooth(doc);
    expect(outline(doc).area).toBeLessThan(outline(dee).area);

    // A lens: two arcs.
    const lens = run(createDocument('mm'), {
      type: 'addCurves',
      points: [{ x: 0, y: -30 }, { x: 0, y: 30 }, { x: -20, y: 0 }, { x: 20, y: 0 }],
      curves: [{ kind: 'arc', center: 2, start: 0, end: 1 }, { kind: 'arc', center: 3, start: 1, end: 0 }],
    });
    const round = run(lens, fillet(4, ['P2', 'P3']));
    expect(arcs(round)).toHaveLength(4);
    checkSmooth(round);
    expect(outline(round).area).toBeLessThan(outline(lens).area);
  });

  it('chamfers', () => {
    const doc = run(box, { type: 'addFillet', kind: 'chamfer', size: 10, points: ALL });
    expect(visibleCurves(doc)).toHaveLength(8);
    expect(outline(doc).area).toBeCloseTo(6000 - 4 * 50, 6);
    const round = run(doc, { type: 'setFillet', id: doc.fillets[0]!.id, kind: 'fillet' });
    expect(arcs(round)).toHaveLength(4);
  });

  it('says no when it can’t be done', () => {
    expect(errorOf(box, fillet(0))).toMatch(/more than zero/);
    expect(errorOf(box, fillet(Number.NaN))).toBeTruthy();
    expect(errorOf(box, fillet(5, []))).toBeTruthy();
    expect(errorOf(box, fillet(5, ['P99']))).toBeTruthy();
    expect(errorOf(box, fillet(500, ['P2']))).toMatch(/Too big/);
    const extra = run(box, { type: 'addCurves', points: [{ id: 'P2' }, { x: -20, y: -20 }], curves: [{ kind: 'line', a: 0, b: 1 }] });
    expect(errorOf(extra, fillet(5, ['P2']))).toMatch(/exactly two/);
    const open = run(box, { type: 'deleteCurves', ids: ['C6'] });
    expect(errorOf(open, fillet(5, ['P2']))).toMatch(/exactly two/);
    const straight = shape([0, 0], [50, 0], [100, 0], [100, 60], [0, 60]);
    expect(errorOf(straight, fillet(5, ['P3']))).toMatch(/smoothly/);
    expect(errorOf(run(box, { type: 'setLayerLocked', id: 'L1', locked: true }), fillet(5))).toBe('Layer 1 is locked');
  });
});

describe('fillets with everything else', () => {
  it('dimensions still measure to the true corners', () => {
    let doc = run(box, { type: 'addConstraint', kind: 'horizontal', refs: ['C6'] }, { type: 'addConstraint', kind: 'vertical', refs: ['C9'] }, { type: 'addConstraint', kind: 'vertical', refs: ['C7'] }, { type: 'addConstraint', kind: 'horizontal', refs: ['C8'] });
    doc = run(doc, { type: 'addDimension', kind: 'distance', refs: ['C6'] }, fillet(10));
    const w = Object.values(doc.constraints).find((c) => c.kind === 'distance')!;
    doc = run(doc, { type: 'setDimension', id: w.id, value: 200 });
    expect(measure(doc.sketch, { kind: 'distance', refs: ['C6'] })).toBeCloseTo(200, 6);
    const b = boundsOf(visibleCurves(doc))!;
    expect(b.maxX - b.minX).toBeCloseTo(200, 6);
    expect(arcs(doc).every((a) => Math.abs(a.r - 10) < 1e-9)).toBe(true);
    checkSmooth(doc);
  });

  it('a corner that stops fitting goes sharp and says so, then comes back', () => {
    const doc = run(box, fillet(10), { type: 'movePoints', moves: [{ id: 'P4', x: 100, y: 15 }, { id: 'P5', x: 0, y: 15 }] });
    const { problems } = finishedSketch(doc);
    expect(problems.map((p) => p.pointId)).toEqual(['P4', 'P5']);
    expect(findLoops(doc)).toHaveLength(1);
    // Making it smaller is allowed and fixes it.
    expect(finishedSketch(run(doc, { type: 'setFillet', id: doc.fillets[0]!.id, size: 5 })).problems).toEqual([]);
    const back = run(doc, { type: 'movePoints', moves: [{ id: 'P4', x: 100, y: 60 }, { id: 'P5', x: 0, y: 60 }] });
    expect(finishedSketch(back).problems).toEqual([]);
  });

  it('a part built on the shape stays built, at every radius', () => {
    const key = outline(box).key;
    const built = run(box, { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 12 } });
    for (const r of [10, 30, 2]) {
      const doc = run(built, fillet(r));
      expect(outline(doc).key).toBe(key);
      const model = buildModel(doc);
      expect([...model.steps.values()].every((s) => !s.error)).toBe(true);
      expect(modelBounds(model)).toMatchObject({ min: [0, 0, 0], max: [100, 60, 12] });
    }
  });

  it('holes keep their own fillets', () => {
    const doc = run(
      box,
      { type: 'addCurves', points: [{ x: 20, y: 20 }, { x: 40, y: 20 }, { x: 40, y: 40 }, { x: 20, y: 40 }], curves: [0, 1, 2, 3].map((i) => ({ kind: 'line', a: i, b: (i + 1) % 4 })) },
      fillet(5, ['P10', 'P11', 'P12', 'P13']),
    );
    const outer = findRegions(findLoops(doc)).find((r) => r.holes.length === 1)!;
    expect(regionArea(outer)).toBeCloseTo(6000 - (400 - 4 * off(5)), 0);
  });

  it('offset follows the rounded outline', () => {
    const doc = run(box, fillet(10));
    for (const corners of ['round', 'sharp'] as Corners[]) {
      const cmd = offsetSelection(doc, ['C6', 'C7', 'C8', 'C9'], findLoops(doc), -4, corners);
      if (typeof cmd === 'string') throw new Error(cmd);
      const next = run(run(doc), cmd);
      const inner = findLoops(next).sort((a, b) => a.area - b.area)[0]!;
      expect(inner.area).toBeCloseTo(92 * 52 - 4 * off(6), 0);
    }
    const slot = run(box, fillet(30));
    const cmd = offsetSelection(slot, findLoops(slot)[0]!.curveIds, findLoops(slot), 5, 'round');
    if (typeof cmd === 'string') throw new Error(cmd);
    expect(cmd.curves).toHaveLength(6);
  });

  it('deleting a side drops its corners; the rest stay', () => {
    const doc = run(box, fillet(10), { type: 'deleteCurves', ids: ['C6', 'C9'] });
    expect(doc.fillets[0]!.points).toEqual(['P3', 'P4', 'P5']);
    expect(finishedSketch(doc).problems.map((p) => p.pointId)).toEqual(['P3', 'P5']);
    expect(run(doc, { type: 'deleteCurves', ids: ['C7', 'C8'] }).fillets).toEqual([]);
  });

  it('saves and opens', () => {
    const doc = run(box, fillet(10));
    expect(parseDocument(serializeDocument(doc))).toEqual(doc);
    const raw = JSON.parse(serializeDocument(doc)) as { fillets: { size: number; points: string[] }[] };
    raw.fillets[0]!.points = ['P2', 'P2'];
    expect(() => parseDocument(JSON.stringify(raw))).toThrow(/Fillet 1/);
  });

  it('resolves the sharp curve too, for editing', () => {
    const doc = run(box, fillet(10));
    const c = resolveCurve(doc.sketch, doc.sketch.curves.C6!);
    expect(c.kind === 'line' && dist(c.a, c.b)).toBe(100);
  });
});
