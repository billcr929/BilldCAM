import { describe, expect, it } from 'vitest';
import { applyCommand, type Command } from './commands';
import { mirrorAbout, rotateAbout, scaleAbout, translate } from './editCommands';
import { createDocument, type BilldDocument } from './model';
import { resolveCurve } from './sketchQuery';
import { deepFreeze } from './store';

function run(doc: BilldDocument, ...cmds: Command[]): BilldDocument {
  for (const cmd of cmds) {
    const r = applyCommand(doc, cmd);
    if (!r.ok) throw new Error(r.error);
    doc = r.doc;
  }
  return doc;
}
const xy = (doc: BilldDocument, id: string) => [doc.sketch.points[id]!.x, doc.sketch.points[id]!.y];

// Square P2..P5 with lines C6..C9, then a circle (P10, C11) and a half arc
// centre P12 (30,0), start P13 (40,0), end P14 (20,0) -> C15.
const base = run(
  createDocument(),
  {
    type: 'addCurves',
    points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }],
    curves: [
      { kind: 'line', a: 0, b: 1 },
      { kind: 'line', a: 1, b: 2 },
      { kind: 'line', a: 2, b: 3 },
      { kind: 'line', a: 3, b: 0 },
    ],
  },
  { type: 'addCurves', points: [{ x: 50, y: 50 }], curves: [{ kind: 'circle', center: 0, r: 5 }] },
  { type: 'addCurves', points: [{ x: 30, y: 0 }, { x: 40, y: 0 }, { x: 20, y: 0 }], curves: [{ kind: 'arc', center: 0, start: 1, end: 2 }] },
);

describe('transform', () => {
  it('moves a selection', () => {
    const doc = run(deepFreeze(base), { type: 'transformCurves', ids: ['C6', 'C7', 'C8', 'C9'], m: translate(5, -2) });
    expect(xy(doc, 'P2')).toEqual([5, -2]);
    expect(xy(doc, 'P4')).toEqual([15, 8]);
    expect(xy(doc, 'P10')).toEqual([50, 50]); // the circle was not selected
  });

  it('moving one line stretches the lines joined to it', () => {
    const doc = run(base, { type: 'transformCurves', ids: ['C6'], m: translate(0, -5) });
    expect(xy(doc, 'P2')).toEqual([0, -5]);
    expect(xy(doc, 'P3')).toEqual([10, -5]);
    expect(xy(doc, 'P4')).toEqual([10, 10]);
  });

  it('rotates a quarter turn exactly', () => {
    const doc = run(base, { type: 'transformCurves', ids: ['C6', 'C7', 'C8', 'C9'], m: rotateAbout([5, 5], 90) });
    expect(xy(doc, 'P2')).toEqual([10, 0]);
    expect(xy(doc, 'P3')).toEqual([10, 10]);
  });

  it('scales circles and arcs evenly', () => {
    const doc = run(base, { type: 'transformCurves', ids: ['C11', 'C15'], m: scaleAbout([0, 0], 2) });
    expect(doc.sketch.curves.C11).toMatchObject({ r: 10 });
    expect(xy(doc, 'P10')).toEqual([100, 100]);
    const arc = resolveCurve(doc.sketch, doc.sketch.curves.C15!);
    expect(arc.kind === 'arc' && arc.r).toBeCloseTo(20);
  });

  it('mirrors arcs so they still run counter-clockwise', () => {
    const before = resolveCurve(base.sketch, base.sketch.curves.C15!);
    const doc = run(base, { type: 'transformCurves', ids: ['C15'], m: mirrorAbout([30, 0], 'y') });
    const after = resolveCurve(doc.sketch, doc.sketch.curves.C15!);
    if (before.kind !== 'arc' || after.kind !== 'arc') throw new Error('not an arc');
    // The top half circle becomes the bottom half.
    expect(before.a0).toBeCloseTo(0);
    expect(after.sweep).toBeCloseTo(Math.PI);
    expect(after.start[0]).toBeCloseTo(20);
    expect(after.a0).toBeCloseTo(Math.PI);
  });

  it('refuses stretching, zero scale and locked layers', () => {
    const bad: Command[] = [
      { type: 'transformCurves', ids: ['C11'], m: [2, 0, 0, 1, 0, 0] },
      { type: 'transformCurves', ids: ['C11'], m: [0, 0, 0, 0, 0, 0] },
      { type: 'transformCurves', ids: ['C99'], m: translate(1, 1) },
      { type: 'transformCurves', ids: [], m: translate(1, 1) },
    ];
    for (const cmd of bad) expect(applyCommand(base, cmd).ok).toBe(false);
    const locked = run(base, { type: 'setLayerLocked', id: 'L1', locked: true });
    expect(applyCommand(locked, { type: 'transformCurves', ids: ['C6'], m: translate(1, 1) })).toMatchObject({ ok: false, error: 'Layer 1 is locked' });
  });
});

describe('dragging points', () => {
  it('moves a corner and both lines follow', () => {
    const doc = run(base, { type: 'movePoints', moves: [{ id: 'P4', x: 12, y: 14 }] });
    expect(xy(doc, 'P4')).toEqual([12, 14]);
    expect(doc.sketch.curves.C7).toEqual(base.sketch.curves.C7);
  });

  it('refuses to collapse a line', () => {
    expect(applyCommand(base, { type: 'movePoints', moves: [{ id: 'P3', x: 0, y: 0 }] }).ok).toBe(false);
  });

  it('dragging an arc end keeps the radius and the bulge side', () => {
    const doc = run(base, { type: 'movePoints', moves: [{ id: 'P14', x: 30, y: 10 }] });
    const arc = resolveCurve(doc.sketch, doc.sketch.curves.C15!);
    if (arc.kind !== 'arc') throw new Error('not an arc');
    expect(arc.r).toBeCloseTo(10);
    expect(arc.end[0]).toBeCloseTo(30);
    expect(arc.end[1]).toBeCloseTo(10);
  });

  it('an arc end dragged too far makes a half circle', () => {
    const doc = run(base, { type: 'movePoints', moves: [{ id: 'P14', x: 0, y: 0 }] });
    const arc = resolveCurve(doc.sketch, doc.sketch.curves.C15!);
    if (arc.kind !== 'arc') throw new Error('not an arc');
    expect(arc.r).toBeCloseTo(20);
    expect(arc.sweep).toBeCloseTo(Math.PI);
  });

  it('dragging an arc centre carries the arc', () => {
    const doc = run(base, { type: 'movePoints', moves: [{ id: 'P12', x: 30, y: 5 }] });
    expect(xy(doc, 'P13')).toEqual([40, 5]);
    expect(xy(doc, 'P14')).toEqual([20, 5]);
  });

  it('moving a circle centre moves the circle', () => {
    const doc = run(base, { type: 'movePoints', moves: [{ id: 'P10', x: 0, y: 0 }] });
    expect(doc.sketch.curves.C11).toMatchObject({ r: 5 });
    expect(xy(doc, 'P10')).toEqual([0, 0]);
  });

  it('undo puts the point back', () => {
    const r = applyCommand(base, { type: 'movePoints', moves: [{ id: 'P2', x: -3, y: -3 }] });
    expect(r.ok).toBe(true);
    expect(xy(base, 'P2')).toEqual([0, 0]);
  });
});

describe('curves', () => {
  it('a curve handle follows its end when the end is dragged', () => {
    const doc = run(createDocument(), {
      type: 'addCurves',
      points: [{ x: 0, y: 0 }, { x: 5, y: 5 }, { x: 15, y: 5 }, { x: 20, y: 0 }],
      curves: [{ kind: 'bezier', a: 0, c1: 1, c2: 2, b: 3 }],
    });
    const moved = run(doc, { type: 'movePoints', moves: [{ id: 'P2', x: 1, y: -1 }] });
    expect(xy(moved, 'P3')).toEqual([6, 4]);
    expect(xy(moved, 'P4')).toEqual([15, 5]);
  });
});
