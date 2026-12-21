import { describe, expect, it } from 'vitest';
import { applyCommand, type Command } from './commands';
import { createDocument, type BilldDocument } from './model';
import { curveAt, curvesInBox, pickableCurves, pointAt, sketchBounds, snap, snapTargets, visibleCurves } from './sketchQuery';

function run(doc: BilldDocument, ...cmds: Command[]): BilldDocument {
  for (const cmd of cmds) {
    const r = applyCommand(doc, cmd);
    if (!r.ok) throw new Error(r.error);
    doc = r.doc;
  }
  return doc;
}

// A line (0,0)-(10,0), a circle r=5 at (30,0), a quarter arc r=10 at (0,30).
const doc = run(createDocument(), {
  type: 'addCurves',
  points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 30, y: 0 }, { x: 0, y: 30 }, { x: 10, y: 30 }, { x: 0, y: 40 }],
  curves: [
    { kind: 'line', a: 0, b: 1 },
    { kind: 'circle', center: 2, r: 5 },
    { kind: 'arc', center: 3, start: 4, end: 5 },
  ],
});
const [line, circle, arc] = Object.keys(doc.sketch.curves);

describe('sketch queries', () => {
  it('picks the nearest curve within reach', () => {
    const curves = pickableCurves(doc);
    expect(curveAt(curves, [5, 0.5], 1)?.id).toBe(line);
    expect(curveAt(curves, [30, 5.4], 1)?.id).toBe(circle);
    expect(curveAt(curves, [30, 0], 1)).toBeNull(); // circle centre is not on the circle
    expect(curveAt(curves, [7.07, 37.07], 0.1)?.id).toBe(arc);
    expect(curveAt(curves, [-7.07, 22.93], 1)).toBeNull(); // other side of the arc's circle
  });

  it('box-selects inside (window) or touching (crossing)', () => {
    const curves = pickableCurves(doc);
    expect(curvesInBox(curves, [-1, -1], [11, 1], true, 0.01)).toEqual([line]);
    expect(curvesInBox(curves, [-1, -1], [28, 1], true, 0.01)).toEqual([line]);
    expect(curvesInBox(curves, [-1, -1], [28, 1], false, 0.01)).toEqual([line, circle]);
    expect(curvesInBox(curves, [20, -20], [40, 20], true, 0.01)).toEqual([circle]);
  });

  it('skips hidden layers and does not pick locked ones', () => {
    const hidden = run(doc, { type: 'setLayerVisible', id: 'L1', visible: false });
    expect(visibleCurves(hidden)).toHaveLength(0);
    expect(snapTargets(hidden)).toEqual([{ kind: 'origin', p: [0, 0] }]);
    const locked = run(doc, { type: 'setLayerLocked', id: 'L1', locked: true });
    expect(visibleCurves(locked)).toHaveLength(3);
    expect(pickableCurves(locked)).toHaveLength(0);
    expect(snapTargets(locked).length).toBeGreaterThan(0);
  });

  it('snaps to ends, middles, centres and quadrants, then the grid', () => {
    const t = snapTargets(doc);
    expect(snap(t, [9.6, 0.3], 1, null)).toMatchObject({ kind: 'end', pointId: 'P3' });
    expect(snap(t, [5.2, 0.1], 1, null)).toMatchObject({ kind: 'mid', p: [5, 0] });
    expect(snap(t, [30.3, 0.2], 1, null)).toMatchObject({ kind: 'center', pointId: 'P4' });
    expect(snap(t, [35.2, 0.2], 1, null).kind).toBe('quad');
    expect(snap(t, [52.4, 13.1], 1, 6.35)).toEqual({ kind: 'grid', p: [50.8, 12.7] });
    expect(snap(t, [52.4, 13.1], 1, null)).toEqual({ kind: 'grid', p: [52.4, 13.1] });
    // The origin, even with nothing drawn there.
    expect(snap(snapTargets(createDocument()), [0.4, -0.3], 1, 6.35)).toEqual({ kind: 'origin', p: [0, 0] });
  });

  it('prefers a sketch point over a midpoint at the same spot', () => {
    // Line (0,0)-(10,0) has its midpoint at (5,0); add a point exactly there.
    const d = run(doc, { type: 'addCurves', points: [{ x: 5, y: 0 }, { x: 5, y: 5 }], curves: [{ kind: 'line', a: 0, b: 1 }] });
    expect(snap(snapTargets(d), [5.1, 0.1], 1, null)).toMatchObject({ kind: 'end', pointId: 'P11' });
  });

  it('finds points and bounds', () => {
    expect(pointAt(doc.sketch, [10, 0])).toBe('P3');
    expect(pointAt(doc.sketch, [10.001, 0])).toBeUndefined();
    const b = sketchBounds(doc)!;
    expect(b.minX).toBeCloseTo(0);
    expect(b.maxX).toBeCloseTo(35);
    expect(b.minY).toBeCloseTo(-5);
    expect(b.maxY).toBeCloseTo(40);
    expect(sketchBounds(createDocument())).toBeNull();
  });
});
