import { describe, expect, it } from 'vitest';
import { applyCommand, type Command } from './commands';
import { isDimension, measure, placementOf, ruleFor } from './constraints';
import { DEFINED } from './constraintCommands';
import { scaleAbout, translate } from './editCommands';
import { parseDocument, serializeDocument } from './file';
import { createDocument, type BilldDocument, type Dimension } from './model';
import { findLoops } from './regions';
import { CONFLICT, HELD, sketchStatus } from './settle';
import { resolveCurve } from './sketchQuery';
import { loadSolver } from './solver';
import { deepFreeze, DocumentStore } from './store';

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
const at = (doc: BilldDocument, id: string): [number, number] => [doc.sketch.points[id]!.x, doc.sketch.points[id]!.y];
const near = (doc: BilldDocument, id: string, x: number, y: number, digits = 6) => {
  expect(at(doc, id)[0], `${id} x`).toBeCloseTo(x, digits);
  expect(at(doc, id)[1], `${id} y`).toBeCloseTo(y, digits);
};
const con = (kind: string, ...refs: string[]) => ({ type: 'addConstraint', kind, refs }) as Command;
const dim = (kind: string, refs: string[], value?: number) => ({ type: 'addDimension', kind, refs, ...(value === undefined ? {} : { value }) }) as Command;
const last = (doc: BilldDocument) => Object.values(doc.constraints).at(-1)!;
const size = (doc: BilldDocument, kind: Dimension['kind'], ...refs: string[]) => measure(doc.sketch, { kind, refs });

// A wonky four-sided shape: corners P2..P5, lines C6 bottom, C7 right, C8 top, C9 left.
const quad = run(createDocument('mm'), {
  type: 'addCurves',
  points: [{ x: 10, y: 10 }, { x: 52, y: 12 }, { x: 49, y: 41 }, { x: 11, y: 38 }],
  curves: [
    { kind: 'line', a: 0, b: 1 },
    { kind: 'line', a: 1, b: 2 },
    { kind: 'line', a: 2, b: 3 },
    { kind: 'line', a: 3, b: 0 },
  ],
});
const rect = run(quad, con('horizontal', 'C6'), con('horizontal', 'C8'), con('vertical', 'C7'), con('vertical', 'C9'));
const lines = (...segs: [number, number, number, number][]): BilldDocument =>
  run(
    createDocument('mm'),
    ...segs.map(([x1, y1, x2, y2]): Command => ({ type: 'addCurves', points: [{ x: x1, y: y1 }, { x: x2, y: y2 }], curves: [{ kind: 'line', a: 0, b: 1 }] })),
  );

describe('squaring up a shape', () => {
  it('horizontal and vertical make it a rectangle', () => {
    const [a, b, c, d] = ['P2', 'P3', 'P4', 'P5'].map((p) => at(rect, p)) as [number, number][];
    expect(a![1]).toBeCloseTo(b![1], 6);
    expect(c![1]).toBeCloseTo(d![1], 6);
    expect(b![0]).toBeCloseTo(c![0], 6);
    expect(a![0]).toBeCloseTo(d![0], 6);
    expect(findLoops(rect)).toHaveLength(1);
  });

  it('a width grows to the right and leaves the left side alone', () => {
    const left = at(rect, 'P2');
    const doc = run(rect, dim('distance', ['C6'], 100));
    near(doc, 'P2', left[0], left[1], 4);
    expect(size(doc, 'distance', 'C6')).toBeCloseTo(100, 6);
    expect(size(doc, 'distance', 'C8')).toBeCloseTo(100, 6);
  });

  it('a dimension can be changed again and again, by a lot, without turning inside out', () => {
    let doc = run(rect, dim('distance', ['C6'], 40), dim('distance', ['C7'], 30));
    const [w, h] = Object.values(doc.constraints).slice(-2).map((c) => c.id) as [string, string];
    for (const [nw, nh] of [[1000, 5], [3, 800], [0.5, 0.25], [609.6, 1219.2]] as const) {
      doc = run(doc, { type: 'setDimension', id: w, value: nw }, { type: 'setDimension', id: h, value: nh });
      const [p, q] = [at(doc, 'P2'), at(doc, 'P4')];
      expect(q[0] - p[0]).toBeCloseTo(nw, 6);
      expect(q[1] - p[1]).toBeCloseTo(nh, 6);
    }
  });

  it('goes from free to fully defined', () => {
    expect(sketchStatus(quad)).toMatchObject({ dof: 8 });
    expect(sketchStatus(rect).dof).toBe(4);
    let doc = run(rect, dim('distance', ['C6'], 40), dim('distance', ['C7'], 30));
    expect(sketchStatus(doc).dof).toBe(2);
    expect(sketchStatus(doc).defined.size).toBe(0);
    doc = run(doc, con('coincident', 'P2', 'origin'));
    expect(sketchStatus(doc).dof).toBe(0);
    expect([...sketchStatus(doc).defined].sort()).toEqual(['C6', 'C7', 'C8', 'C9']);
    near(doc, 'P2', 0, 0);
    near(doc, 'P4', 40, 30);
  });

  it('shows which lines are defined while others are still free', () => {
    const doc = run(rect, dim('distance', ['C6'], 40), con('fix', 'P2'));
    const s = sketchStatus(doc);
    expect(s.dof).toBe(1);
    expect([...s.defined]).toEqual(['C6']);
  });
});

describe('dragging and moving', () => {
  const sized = run(rect, dim('distance', ['C6'], 40), dim('distance', ['C7'], 30));

  it('a dragged corner takes a sized rectangle with it', () => {
    const doc = run(sized, { type: 'movePoints', moves: [{ id: 'P4', x: 200, y: -50 }] });
    near(doc, 'P4', 200, -50, 4);
    near(doc, 'P2', 160, -80, 4);
  });

  it('a dragged corner reshapes a rectangle that has no sizes yet, and it stays square', () => {
    const p = at(rect, 'P2');
    const doc = run(rect, { type: 'movePoints', moves: [{ id: 'P4', x: 90, y: 70 }] });
    near(doc, 'P4', 90, 70, 4);
    near(doc, 'P2', p[0], p[1], 3);
    expect(at(doc, 'P3')[0]).toBeCloseTo(90, 4);
    expect(at(doc, 'P5')[1]).toBeCloseTo(70, 4);
  });

  it('something fully defined says it is held', () => {
    const doc = run(sized, con('coincident', 'P2', 'origin'));
    expect(errorOf(doc, { type: 'movePoints', moves: [{ id: 'P4', x: 90, y: 70 }] })).toBe(HELD);
    expect(errorOf(doc, { type: 'transformCurves', ids: ['C6', 'C7', 'C8', 'C9'], m: translate(5, 5) })).toBe(HELD);
  });

  it('moving the whole shape works, scaling a sized one is held', () => {
    const p = at(sized, 'P2');
    const ids = ['C6', 'C7', 'C8', 'C9'];
    near(run(sized, { type: 'transformCurves', ids, m: translate(5, 6) }), 'P2', p[0] + 5, p[1] + 6);
    expect(errorOf(sized, { type: 'transformCurves', ids, m: scaleAbout([p[0] + 20, p[1] + 15], 2) })).toBe(HELD);
  });

  it('a fixed point stays put', () => {
    const doc = run(rect, con('fix', 'P2'));
    const p = at(doc, 'P2');
    const next = run(doc, { type: 'movePoints', moves: [{ id: 'P4', x: 90, y: 70 }] });
    expect(at(next, 'P2')).toEqual(p);
    expect(errorOf(doc, { type: 'movePoints', moves: [{ id: 'P2', x: 0, y: 0 }] })).toBe(HELD);
  });

  it('geometry with no constraints is never touched', () => {
    const mixed = run(sized, { type: 'addCurves', points: [{ x: 300, y: 300 }, { x: 310.123456789, y: 317 }], curves: [{ kind: 'line', a: 0, b: 1 }] });
    const id = Object.keys(mixed.sketch.curves).at(-1)!;
    const line = mixed.sketch.curves[id]!;
    if (line.kind !== 'line') throw new Error('not a line');
    const next = run(mixed, { type: 'setDimension', id: last(mixed).id, value: 77 });
    expect(next.sketch.points[line.b]).toBe(mixed.sketch.points[line.b]);
  });

  it('a locked layer does not move', () => {
    // A line on layer 1 (locked), one on layer 2, 10 apart.
    let doc = lines([0, 0, 50, 0]);
    doc = run(doc, { type: 'addLayer' }, { type: 'addCurves', points: [{ x: 0, y: 8 }, { x: 50, y: 8 }], curves: [{ kind: 'line', a: 0, b: 1 }] });
    const [lo, hi] = Object.keys(doc.sketch.curves) as [string, string];
    doc = run(doc, { type: 'setLayerLocked', id: 'L1', locked: true }, dim('distance', [hi, lo], 20));
    const low = resolveCurve(doc.sketch, doc.sketch.curves[lo]!);
    const high = resolveCurve(doc.sketch, doc.sketch.curves[hi]!);
    if (low.kind !== 'line' || high.kind !== 'line') throw new Error('not lines');
    expect([low.a, low.b]).toEqual([[0, 0], [50, 0]]);
    expect(high.a[1]).toBeCloseTo(20, 6);
    expect(high.b[1]).toBeCloseTo(20, 6);
  });
});

describe('dimensions that clash or repeat', () => {
  const sized = run(rect, dim('distance', ['C6'], 40), dim('distance', ['C7'], 30));

  it('refuses one that is already set', () => {
    expect(errorOf(sized, dim('distance', ['C8']))).toBe(DEFINED);
    expect(errorOf(sized, con('parallel', 'C6', 'C8'))).toBe(DEFINED);
    expect(errorOf(sized, con('horizontal', 'C6'))).toBe(DEFINED);
  });

  it('refuses one that can’t be true', () => {
    expect(errorOf(sized, dim('distance', ['C8'], 55))).toBe(CONFLICT);
    expect(errorOf(sized, con('equal', 'C6', 'C7'))).toBe(CONFLICT);
  });

  it('or adds it as a reference that follows along', () => {
    let doc = run(sized, { type: 'addDimension', kind: 'distance', refs: ['P2', 'P4'], orReference: true });
    const ref = last(doc) as Dimension;
    expect(ref.value).toBeNull();
    expect(measure(doc.sketch, ref)).toBeCloseTo(50, 6);
    const w = Object.values(doc.constraints).find((c) => c.kind === 'distance')!;
    doc = run(doc, { type: 'setDimension', id: w.id, value: 72 });
    expect(measure(doc.sketch, ref)).toBeCloseTo(78, 1);
    expect(errorOf(doc, { type: 'setDimension', id: ref.id, value: 10 })).toMatch(/reference/);
    expect(errorOf(doc, { type: 'setDimensionReference', id: ref.id, reference: false })).toBe(DEFINED);
    // Free the width, and the diagonal can take over.
    doc = run(doc, { type: 'setDimensionReference', id: w.id, reference: true }, { type: 'setDimensionReference', id: ref.id, reference: false }, { type: 'setDimension', id: ref.id, value: 50 });
    expect(size(doc, 'distance', 'C6')).toBeCloseTo(40, 5);
  });

  it('refuses sizes and picks that make no sense', () => {
    const w = last(sized).id;
    for (const value of [0, -5, Number.NaN]) expect(errorOf(sized, { type: 'setDimension', id: w, value })).toBeTruthy();
    expect(errorOf(sized, dim('radius', ['C6']))).toMatch(/radius/);
    expect(errorOf(sized, con('horizontal', 'C6', 'C7'))).toMatch(/horizontal/);
    expect(errorOf(sized, con('fix', 'origin'))).toBeTruthy();
    expect(errorOf(sized, con('fix', 'nope'))).toBeTruthy();
    expect(errorOf(sized, dim('angle', ['C6', 'C8']))).toMatch(/parallel/);
    expect(errorOf(sized, dim('distance', ['C6', 'C7']))).toMatch(/not parallel/);
  });
});

describe('each kind does what it says', () => {
  // Lines C4 and C7, 'P2'-'P3' and 'P5'-'P6'.
  const two = lines([0, 0, 40, 3], [5, 20, 48, 31]);
  const dirs = (doc: BilldDocument) =>
    ['C4', 'C7'].map((id) => {
      const c = resolveCurve(doc.sketch, doc.sketch.curves[id]!);
      if (c.kind !== 'line') throw new Error('not a line');
      return Math.atan2(c.b[1] - c.a[1], c.b[0] - c.a[0]);
    }) as [number, number];

  it('parallel, perpendicular, collinear, equal', () => {
    let [a, b] = dirs(run(two, con('parallel', 'C4', 'C7')));
    expect(a - b).toBeCloseTo(0, 6);
    expect(a).toBeCloseTo(dirs(two)[0], 4); // the first pick stays, the second follows
    [a, b] = dirs(run(two, con('perpendicular', 'C4', 'C7')));
    expect(Math.abs(a - b)).toBeCloseTo(Math.PI / 2, 6);
    const col = run(two, con('collinear', 'C4', 'C7'));
    expect(size(col, 'distance', 'P5', 'C4')).toBeCloseTo(0, 6);
    expect(size(col, 'distance', 'P6', 'C4')).toBeCloseTo(0, 6);
    const eq = run(two, con('equal', 'C4', 'C7'));
    expect(size(eq, 'distance', 'C7')).toBeCloseTo(size(two, 'distance', 'C4'), 3);
  });

  it('turning a line keeps its length, even from square', () => {
    const doc = lines([0, 0, 40, 0], [50, 10, 50, 45]);
    const turned = run(doc, con('parallel', 'C4', 'C7'));
    expect(size(turned, 'distance', 'C7') / 35).toBeCloseTo(1, 1);
    expect(size(run(doc, con('vertical', 'C4')), 'distance', 'C4') / 40).toBeCloseTo(1, 1);
    expect(size(run(two, con('perpendicular', 'C4', 'C7')), 'distance', 'C7') / size(two, 'distance', 'C7')).toBeCloseTo(1, 1);
  });

  it('point on line, midpoint, symmetric', () => {
    expect(size(run(two, con('pointOn', 'P5', 'C4')), 'distance', 'P5', 'C4')).toBeCloseTo(0, 6);
    const mid = run(two, con('midpoint', 'C4', 'P5'));
    expect(at(mid, 'P5')[0]).toBeCloseTo((at(mid, 'P2')[0] + at(mid, 'P3')[0]) / 2, 6);
    const sym = run(two, con('symmetric', 'yAxis', 'P2', 'P6'));
    expect(at(sym, 'P2')[0]).toBeCloseTo(-at(sym, 'P6')[0], 6);
    expect(at(sym, 'P2')[1]).toBeCloseTo(at(sym, 'P6')[1], 6);
  });

  it('angles read the corner the lines make, either way round', () => {
    for (const [x, y] of [[30, 30], [-30, 30], [-30, -30], [30, -30]] as const) {
      let doc = run(createDocument('mm'), {
        type: 'addCurves',
        points: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x, y }],
        curves: [{ kind: 'line', a: 1, b: 0 }, { kind: 'line', a: 0, b: 2 }],
      });
      doc = run(doc, dim('angle', ['C5', 'C6']));
      const d = last(doc) as Dimension;
      expect(d.value).toBeCloseTo(x > 0 ? 45 : 135, 6);
      doc = run(doc, { type: 'setDimension', id: d.id, value: 60 });
      expect(measure(doc.sketch, d)).toBeCloseTo(60, 6);
      expect(Math.sign(at(doc, 'P4')[1])).toBe(Math.sign(y)); // stays on its own side
      near(doc, 'P3', 50, 0, 4);
    }
  });

  it('horizontal and vertical distances, and distance from the origin', () => {
    const doc = run(two, dim('distanceX', ['P2', 'P6'], 60), dim('distanceY', ['origin', 'P6'], 25), dim('distance', ['P5', 'C4'], 12));
    expect(at(doc, 'P6')[0] - at(doc, 'P2')[0]).toBeCloseTo(60, 6);
    expect(at(doc, 'P6')[1]).toBeCloseTo(25, 6);
    expect(size(doc, 'distance', 'P5', 'C4')).toBeCloseTo(12, 6);
  });

  it('two lines a set distance apart stay parallel', () => {
    let doc = lines([0, 0, 40, 0], [5, 20, 48, 20]);
    doc = run(doc, dim('distance', ['C7', 'C4'], 35));
    expect(Object.values(doc.constraints).map((c) => c.kind)).toEqual(['parallel', 'distance']);
    near(doc, 'P2', 0, 0, 4); // the lower one stays
    near(doc, 'P5', 5, 35, 2); // straight up
    doc = run(doc, { type: 'movePoints', moves: [{ id: 'P6', x: 48, y: 60 }] });
    const [a, b] = dirs(doc);
    expect(a - b).toBeCloseTo(0, 6);
    expect(size(doc, 'distance', 'C4', 'C7')).toBeCloseTo(35, 6);
  });
});

describe('circles and arcs', () => {
  // Circle C3 (centre P2, r 5), circle C5 (P4, r 8), line C8 (P6-P7).
  const base = run(
    createDocument('mm'),
    { type: 'addCurves', points: [{ x: 0, y: 0 }], curves: [{ kind: 'circle', center: 0, r: 5 }] },
    { type: 'addCurves', points: [{ x: 20, y: 3 }], curves: [{ kind: 'circle', center: 0, r: 8 }] },
    { type: 'addCurves', points: [{ x: -10, y: -9 }, { x: 40, y: -11 }], curves: [{ kind: 'line', a: 0, b: 1 }] },
  );
  const r = (doc: BilldDocument, id: string) => size(doc, 'radius', id);

  it('radius, diameter, equal, concentric', () => {
    let doc = run(base, dim('diameter', ['C3'], 25.4));
    expect(r(doc, 'C3')).toBeCloseTo(12.7, 8);
    near(doc, 'P2', 0, 0);
    doc = run(doc, con('equal', 'C3', 'C5'));
    expect(r(doc, 'C5')).toBeCloseTo(12.7, 6);
    doc = run(doc, { type: 'setDimension', id: Object.keys(doc.constraints)[0]!, value: 10 });
    expect(r(doc, 'C5')).toBeCloseTo(5, 6);
    doc = run(base, con('concentric', 'C3', 'C5'));
    expect(size(doc, 'distance', 'P2', 'P4')).toBeCloseTo(0, 6);
  });

  it('tangent to a line, outside another circle, and inside one', () => {
    const line = run(base, con('tangent', 'C5', 'C8'));
    expect(size(line, 'distance', 'P4', 'C8')).toBeCloseTo(r(line, 'C5'), 6);
    const out = run(base, con('tangent', 'C3', 'C5'));
    expect(size(out, 'distance', 'P2', 'P4')).toBeCloseTo(r(out, 'C3') + r(out, 'C5'), 6);
    const nested = run(
      createDocument('mm'),
      { type: 'addCurves', points: [{ x: 0, y: 0 }], curves: [{ kind: 'circle', center: 0, r: 30 }] },
      { type: 'addCurves', points: [{ x: 20, y: 0 }], curves: [{ kind: 'circle', center: 0, r: 8 }] },
      con('tangent', 'C3', 'C5'),
    );
    expect(size(nested, 'distance', 'P2', 'P4')).toBeCloseTo(r(nested, 'C3') - r(nested, 'C5'), 6);
  });

  // A slot: two half circles joined by two lines, drawn a little off.
  const slot = run(createDocument('mm'), {
    type: 'addCurves',
    points: [{ x: 0, y: 0 }, { x: 0, y: 10 }, { x: 0, y: -10 }, { x: 50, y: 1 }, { x: 50, y: -9 }, { x: 50, y: 11 }],
    curves: [
      { kind: 'arc', center: 0, start: 1, end: 2 },
      { kind: 'arc', center: 3, start: 4, end: 5 },
      { kind: 'line', a: 2, b: 4 },
      { kind: 'line', a: 5, b: 1 },
    ],
  });

  it('a slot made of tangent arcs keeps its shape at any size', () => {
    let doc = run(slot, con('tangent', 'C8', 'C10'), con('tangent', 'C10', 'C9'), con('tangent', 'C9', 'C11'), con('tangent', 'C11', 'C8'), con('horizontal', 'C10'));
    expect(sketchStatus(doc).dof).toBe(5); // it can still taper
    doc = run(doc, con('equal', 'C8', 'C9'), dim('radius', ['C8'], 6.35), dim('distance', ['P2', 'P5'], 101.6), con('coincident', 'P2', 'origin'));
    expect(sketchStatus(doc).dof).toBe(0);
    near(doc, 'P5', 101.6, 0);
    expect(r(doc, 'C9')).toBeCloseTo(6.35, 6);
    expect(findLoops(doc)[0]!.area).toBeCloseTo(101.6 * 12.7 + Math.PI * 6.35 ** 2, 0);
    const rad = Object.values(doc.constraints).find((c) => c.kind === 'radius')!;
    doc = run(doc, { type: 'setDimension', id: rad.id, value: 20 });
    expect(findLoops(doc)[0]!.area).toBeCloseTo(101.6 * 40 + Math.PI * 400, -1);
    expect(() => parseDocument(serializeDocument(doc))).not.toThrow();
  });

  it('arcs stay arcs when dragged', () => {
    const doc = run(slot, con('horizontal', 'C10'), { type: 'movePoints', moves: [{ id: 'P5', x: 70, y: 15 }] });
    for (const id of ['C8', 'C9']) {
      const c = doc.sketch.curves[id]!;
      if (c.kind !== 'arc') throw new Error('not an arc');
      expect(size(doc, 'distance', c.center, c.start)).toBeCloseTo(size(doc, 'distance', c.center, c.end), 6);
    }
    expect(at(doc, 'P4')[1]).toBeCloseTo(at(doc, 'P6')[1], 6);
  });

  it('a Bézier curve runs smoothly into a line', () => {
    let doc = run(createDocument('mm'), {
      type: 'addCurves',
      points: [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 40, y: 9 }, { x: 60, y: 20 }, { x: 60, y: 40 }],
      curves: [{ kind: 'line', a: 0, b: 1 }, { kind: 'bezier', a: 1, c1: 2, c2: 3, b: 4 }],
    });
    doc = run(doc, con('tangent', 'C7', 'C8'));
    expect(size(doc, 'distance', 'P4', 'C7')).toBeCloseTo(0, 6);
  });
});

describe('joining points', () => {
  it('makes one point, so the shape closes', () => {
    const open = run(createDocument('mm'), {
      type: 'addCurves',
      points: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 30 }, { x: 1, y: 2 }],
      curves: [{ kind: 'line', a: 0, b: 1 }, { kind: 'line', a: 1, b: 2 }, { kind: 'line', a: 2, b: 3 }],
    });
    expect(findLoops(open)).toHaveLength(0);
    const doc = run(open, con('coincident', 'P2', 'P5'));
    expect(findLoops(doc)).toHaveLength(1);
    expect(doc.sketch.points.P5).toBeUndefined();
    expect(at(doc, 'P2')).toEqual([0, 0]);
    // With a dimension in the way, the rest moves to let them meet.
    const sized = run(open, dim('distance', ['C6'], 40), dim('distance', ['P5', 'P4'], 35), con('coincident', 'P2', 'P5'));
    expect(findLoops(sized)).toHaveLength(1);
    expect(size(sized, 'distance', 'P2', 'P4')).toBeCloseTo(35, 6);
  });

  it('refuses to fold a line onto itself', () => {
    expect(errorOf(quad, con('coincident', 'P2', 'P3'))).toBeTruthy();
  });
});

describe('living with the rest of the app', () => {
  const sized = run(rect, dim('distance', ['C6'], 40), dim('distance', ['C7'], 30));

  it('deleting a line drops its constraints and keeps the rest', () => {
    const doc = run(sized, { type: 'deleteCurves', ids: ['C6'] });
    expect(Object.values(doc.constraints).every((c) => !c.refs.includes('C6'))).toBe(true);
    expect(Object.values(doc.constraints).filter((c) => c.kind === 'distance')).toHaveLength(1);
  });

  it('undo and redo bring back size and constraint together', () => {
    const store = new DocumentStore(sized);
    const w = Object.values(sized.constraints).find((c) => c.kind === 'distance')!.id;
    expect(store.dispatch({ type: 'setDimension', id: w, value: 90 })).toBeNull();
    store.undo();
    expect(store.getDocument()).toEqual(sized);
    store.redo();
    expect(size(store.getDocument(), 'distance', 'C6')).toBeCloseTo(90, 6);
  });

  it('saves, opens and carries on', () => {
    const open = parseDocument(serializeDocument(sized));
    expect(open).toEqual(sized);
    const doc = run(open, { type: 'setDimension', id: last(open).id, value: 12 });
    expect(size(doc, 'distance', 'C9')).toBeCloseTo(12, 6);
    const old = JSON.parse(serializeDocument(quad)) as Record<string, unknown>;
    delete old.constraints;
    delete old.fillets;
    expect(parseDocument(JSON.stringify(old))).toEqual(quad);
  });

  it('refuses a file with damaged constraints', () => {
    const raw = JSON.parse(serializeDocument(sized)) as { constraints: Record<string, { refs: string[]; value?: number }> };
    const id = last(sized).id;
    raw.constraints[id]!.value = -4;
    expect(() => parseDocument(JSON.stringify(raw))).toThrow(new RegExp(id));
    raw.constraints[id]!.value = 4;
    raw.constraints[id]!.refs = ['C99'];
    expect(() => parseDocument(JSON.stringify(raw))).toThrow(new RegExp(id));
  });

  it('gives exactly the same answer every time', () => {
    const cmd: Command = { type: 'movePoints', moves: [{ id: 'P4', x: 123, y: 45 }] };
    expect(run(sized, cmd)).toEqual(run(sized, cmd));
  });

  it('keeps up while dragging a big sketch', () => {
    // 100 rectangles in a chain, each 10 wide and tied to the next.
    let doc = createDocument('mm');
    const n = 100;
    doc = run(doc, {
      type: 'addCurves',
      points: Array.from({ length: n + 1 }, (_, i) => [{ x: i * 10, y: 0 }, { x: i * 10, y: 10 }]).flat(),
      curves: Array.from({ length: n }, (_, i) => [
        { kind: 'line' as const, a: 2 * i, b: 2 * i + 2 },
        { kind: 'line' as const, a: 2 * i + 1, b: 2 * i + 3 },
        { kind: 'line' as const, a: 2 * i, b: 2 * i + 1 },
      ]).flat(),
    });
    const constraints = Object.fromEntries(
      Object.values(doc.sketch.curves).map((c, i) => [`K${9000 + i}`, { id: `K${9000 + i}`, kind: i % 3 === 2 ? ('vertical' as const) : ('horizontal' as const), refs: [c.id] }]),
    );
    doc = { ...doc, constraints };
    const t = performance.now();
    const next = run(doc, { type: 'movePoints', moves: [{ id: 'P2', x: -5, y: -5 }] });
    const ms = performance.now() - t;
    near(next, 'P2', -5, -5, 3);
    expect(ms).toBeLessThan(5000);
  });

  it('random edits: each one either holds every constraint or is refused, and nothing breaks', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const pick = <T,>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)]!;
    const KINDS = ['pointOn', 'midpoint', 'horizontal', 'vertical', 'parallel', 'perpendicular', 'collinear', 'equal', 'tangent', 'symmetric', 'fix', 'coincident'];
    let done = 0;
    for (let round = 0; round < 20; round++) {
      const n = 3 + Math.floor(rnd() * 4);
      let doc = run(
        createDocument('mm'),
        {
          type: 'addCurves',
          points: Array.from({ length: n }, (_, i) => ({ x: 100 * Math.cos((i / n) * 6.283) + rnd() * 20, y: 100 * Math.sin((i / n) * 6.283) + rnd() * 20 })),
          curves: Array.from({ length: n }, (_, i) => ({ kind: 'line' as const, a: i, b: (i + 1) % n })),
        },
        { type: 'addCurves', points: [{ x: rnd() * 50, y: rnd() * 50 }], curves: [{ kind: 'circle', center: 0, r: 5 + rnd() * 20 }] },
        { type: 'addCurves', points: [{ x: 0, y: 200 }, { x: 30, y: 200 }, { x: 0, y: 230 }], curves: [{ kind: 'arc', center: 0, start: 1, end: 2 }] },
      );
      const all = Object.values(doc.sketch.curves).map((c) => c.id);
      const [L, R] = [all.slice(0, n), all.slice(n)];
      for (let i = 0; i < 12; i++) {
        const P = Object.keys(doc.sketch.points);
        const kind = pick([...KINDS, 'drag', 'drag', 'distance', 'distance', 'angle', 'radius', 'set', 'set']);
        const sized = Object.values(doc.constraints).find((c) => c.kind === 'distance') as Dimension | undefined;
        const cmd: Command =
          kind === 'drag' || (kind === 'set' && !sized)
            ? { type: 'movePoints', moves: [{ id: pick(P), x: rnd() * 300 - 150, y: rnd() * 300 - 150 }] }
            : kind === 'set'
              ? { type: 'setDimension', id: sized!.id, value: sized!.value! * (0.6 + rnd()) }
              : kind === 'distance' || kind === 'angle' || kind === 'radius'
                ? dim(kind, kind === 'distance' ? [pick(L)] : kind === 'angle' ? [pick(L), pick(L)] : [pick(R)])
                : con(
                    kind,
                    ...(kind === 'fix'
                      ? [pick(P)]
                      : kind === 'horizontal' || kind === 'vertical'
                        ? [pick(L)]
                        : kind === 'symmetric'
                          ? [pick(P), pick(P), pick(L)]
                          : kind === 'coincident'
                            ? [pick(P), pick(P)]
                            : [kind === 'pointOn' || kind === 'midpoint' ? pick(P) : kind === 'tangent' ? pick(R) : pick(L), kind === 'pointOn' ? pick(all) : pick(L)]),
                  );
        const r = applyCommand(deepFreeze(doc), cmd);
        if (!r.ok) continue;
        doc = r.doc;
        done++;
        for (const c of Object.values(doc.constraints)) {
          const at = placementOf(doc.sketch);
          for (const e of ruleFor(doc.sketch, c, at, at, Object.values(doc.constraints)).errors(at)) expect(Math.abs(e), `${c.kind} ${c.refs}`).toBeLessThan(1e-6);
          if (isDimension(c)) expect(measure(doc.sketch, c)).toBeCloseTo(c.value!, 5);
        }
      }
      expect(sketchStatus(doc).dof).toBeGreaterThanOrEqual(0);
      expect(parseDocument(serializeDocument(doc))).toEqual(doc);
    }
    expect(done).toBeGreaterThan(120);
  });
});

describe('constraints worked out from the drawing', () => {
  const lines = (pts: [number, number][]): Command => ({ type: 'addCurves', points: pts.map(([x, y]) => ({ x, y })), curves: pts.map((_, i) => ({ kind: 'line', a: i, b: (i + 1) % pts.length })) });
  const kinds = (doc: BilldDocument) => Object.values(doc.constraints).map((c) => c.kind).sort();

  it('a rectangle stays a rectangle when its width is typed', () => {
    let doc = run(createDocument('mm'), lines([[10, 10], [110, 10], [110, 70], [10, 70]]));
    doc = run(doc, { type: 'addDimension', kind: 'distance', refs: ['C6'], infer: true, label: [0, -12] });
    expect(kinds(doc)).toEqual(['distance', 'horizontal', 'horizontal', 'vertical', 'vertical']);
    const d = Object.values(doc.constraints).find(isDimension)!;
    expect(d.label).toEqual([0, -12]);
    doc = run(doc, { type: 'setDimension', id: d.id, value: 150 });
    expect(Object.values(doc.sketch.points).map((p) => [Math.round(p.x * 1e6) / 1e6, Math.round(p.y * 1e6) / 1e6])).toEqual([[10, 10], [160, 10], [160, 70], [10, 70]]);
    // Only the first time: a constraint taken off stays off.
    const h = Object.values(doc.constraints).find((c) => c.kind === 'horizontal')!;
    doc = run(doc, { type: 'deleteConstraints', ids: [h.id] }, { type: 'addDimension', kind: 'distance', refs: ['C7'], infer: true });
    expect(kinds(doc)).toEqual(['distance', 'distance', 'horizontal', 'vertical', 'vertical']);
  });

  it('a turned rectangle keeps its square corners; a freehand shape gets nothing', () => {
    const [c, s] = [Math.cos(0.3), Math.sin(0.3)];
    const turned = run(createDocument('mm'), lines(([[0, 0], [80, 0], [80, 40], [0, 40]] as [number, number][]).map(([x, y]) => [x * c - y * s, x * s + y * c])));
    expect(kinds(run(turned, { type: 'addDimension', kind: 'distance', refs: ['C6'], infer: true }))).toEqual(['distance', 'perpendicular', 'perpendicular', 'perpendicular']);
    const loose = run(createDocument('mm'), lines([[0, 0], [80, 3], [60, 50]]));
    expect(kinds(run(loose, { type: 'addDimension', kind: 'distance', refs: ['C5'], infer: true }))).toEqual(['distance']);
  });

  it('a slot keeps its round ends smooth', () => {
    const slot = run(createDocument('mm'), {
      type: 'addCurves',
      points: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 20 }, { x: 0, y: 20 }, { x: 50, y: 10 }, { x: 0, y: 10 }],
      curves: [{ kind: 'line', a: 0, b: 1 }, { kind: 'arc', center: 4, start: 1, end: 2 }, { kind: 'line', a: 2, b: 3 }, { kind: 'arc', center: 5, start: 3, end: 0 }],
    });
    const doc = run(slot, { type: 'addDimension', kind: 'radius', refs: ['C9'], infer: true });
    const d = Object.values(doc.constraints).find(isDimension)!;
    const wide = run(doc, { type: 'setDimension', id: d.id, value: 14 });
    expect(measure(wide.sketch, { kind: 'radius', refs: ['C11'] })).toBeCloseTo(14, 6);
  });

  it('the joints of a dimensioned slot can be broken, and get nodes', () => {
    const slot = run(createDocument('mm'), {
      type: 'addCurves',
      points: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 20 }, { x: 0, y: 20 }, { x: 50, y: 10 }, { x: 0, y: 10 }],
      curves: [{ kind: 'line', a: 0, b: 1 }, { kind: 'arc', center: 4, start: 1, end: 2 }, { kind: 'line', a: 2, b: 3 }, { kind: 'arc', center: 5, start: 3, end: 0 }],
    });
    const doc = run(slot, { type: 'addDimension', kind: 'distance', refs: ['C8'], infer: true });
    for (const id of ['P2', 'P3', 'P4', 'P5']) expect(Object.keys(run(doc, { type: 'breakNodes', ids: [id] }).sketch.points)).toHaveLength(7);
    for (const curveId of ['C8', 'C9', 'C10', 'C11']) expect(Object.keys(run(doc, { type: 'insertNodes', at: [{ curveId, t: 0.5 }] }).sketch.curves)).toHaveLength(5);
  });

  it('putting on a constraint the drawing already has is fine', () => {
    const doc = run(createDocument('mm'), lines([[0, 0], [80, 0], [80, 40], [0, 40]]), { type: 'addConstraint', kind: 'horizontal', refs: ['C6'], infer: true });
    expect(kinds(doc)).toEqual(['horizontal', 'horizontal', 'vertical', 'vertical']);
  });

  it('moves a label, and saves it', () => {
    let doc = run(createDocument('mm'), lines([[0, 0], [80, 0], [80, 40], [0, 40]]), { type: 'addDimension', kind: 'distance', refs: ['C6'] });
    const id = Object.values(doc.constraints).find(isDimension)!.id;
    const { sketch } = doc;
    doc = run(doc, { type: 'moveDimension', id, label: [5, -20] });
    expect(doc.sketch).toBe(sketch);
    expect(parseDocument(serializeDocument(doc))).toEqual(doc);
    expect(applyCommand(doc, { type: 'moveDimension', id, label: [Number.NaN, 0] }).ok).toBe(false);
    const raw = JSON.parse(serializeDocument(doc)) as { constraints: Record<string, { label: unknown }> };
    raw.constraints[id]!.label = 'left';
    expect(() => parseDocument(JSON.stringify(raw))).toThrow(/damaged/);
  });
});
