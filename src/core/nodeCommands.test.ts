import { describe, expect, it } from 'vitest';
import { centredStock } from '../cam/testJobs';
import { loopTable, splitLoops } from './areas';
import { applyCommand, type Command } from './commands';
import { dist, type Vec } from './geometry';
import { createDocument, type BilldDocument } from './model';
import { curvesAtPoints, handleMoves, isSmooth, openEnds, openShapeCount, planGaps } from './nodes';
import { findLoops } from './regions';
import type { AddCurves } from './sketchCommands';
import { curvePolyline, distToCurve, resolveCurve } from './sketchQuery';

function run(doc: BilldDocument, ...cmds: Command[]): BilldDocument {
  for (const c of cmds) {
    const r = applyCommand(doc, c);
    if (!r.ok) throw new Error(r.error);
    doc = r.doc;
  }
  return doc;
}
const refuse = (doc: BilldDocument, cmd: Command) => {
  const r = applyCommand(doc, cmd);
  expect(r.doc).toBe(doc);
  return r.ok ? null : r.error;
};
/** Lines through these points. */
const path = (...ps: Vec[]): AddCurves => ({
  type: 'addCurves',
  points: ps.map(([x, y]) => ({ x, y })),
  curves: ps.slice(1).map((_, i) => ({ kind: 'line', a: i, b: i + 1 })),
});
const bezier = (a: Vec, c1: Vec, c2: Vec, b: Vec): AddCurves => ({
  type: 'addCurves',
  points: [a, c1, c2, b].map(([x, y]) => ({ x, y })),
  curves: [{ kind: 'bezier', a: 0, c1: 1, c2: 2, b: 3 }],
});
const arc = (center: Vec, start: Vec, end: Vec): AddCurves => ({
  type: 'addCurves',
  points: [center, start, end].map(([x, y]) => ({ x, y })),
  curves: [{ kind: 'arc', center: 0, start: 1, end: 2 }],
});
const all = (doc: BilldDocument) => Object.keys(doc.sketch.curves);
const nodeAt = (doc: BilldDocument, x: number, y: number) => {
  const at = curvesAtPoints(doc.sketch);
  const p = Object.values(doc.sketch.points).find((q) => at.has(q.id) && dist([q.x, q.y], [x, y]) < 1e-6);
  if (!p) throw new Error(`No node at ${x}, ${y}`);
  return p.id;
};
/** Furthest any part of `after`'s curves is from `before`'s. */
const drift = (before: BilldDocument, after: BilldDocument) => {
  const old = Object.values(before.sketch.curves).map((c) => resolveCurve(before.sketch, c));
  let worst = 0;
  for (const c of Object.values(after.sketch.curves))
    for (const p of curvePolyline(resolveCurve(after.sketch, c), 0.01)) worst = Math.max(worst, Math.min(...old.map((o) => distToCurve(o, p))));
  return worst;
};

describe('open ends and gaps', () => {
  const gappy = run(createDocument(), path([0, 0], [10, 0], [10, 10], [0, 10], [0, 0.3]));

  it('finds what keeps a shape open', () => {
    expect(openEnds(gappy, all(gappy)).map((e) => e.p)).toEqual([[0, 0], [0, 0.3]]);
    expect(openShapeCount(gappy, all(gappy))).toBe(1);
    const closed = run(createDocument(), path([0, 0], [10, 0], [10, 10], [0, 0]));
    expect(openEnds(closed, all(closed))).toEqual([]);
  });

  it('says how big a gap must be allowed to close the next one', () => {
    const p = planGaps(gappy, all(gappy), 0.1);
    expect(p.pairs).toHaveLength(0);
    expect(p.next).toBeCloseTo(0.3);
    expect(refuse(gappy, { type: 'closeGaps', ids: all(gappy), gap: 0.1, how: 'join' })).toBe('No gaps that small');
  });

  it('moving the ends makes one area with no extra line', () => {
    const doc = run(gappy, { type: 'closeGaps', ids: all(gappy), gap: 0.5, how: 'join' });
    expect(all(doc)).toHaveLength(4);
    expect(findLoops(doc)).toHaveLength(1);
    nodeAt(doc, 0, 0.15);
  });

  it('adding a line leaves the ends where they are', () => {
    const doc = run(gappy, { type: 'closeGaps', ids: all(gappy), gap: 0.5, how: 'line' });
    expect(all(doc)).toHaveLength(5);
    expect(findLoops(doc)[0]!.area).toBeCloseTo(100);
  });

  it('joins loose pieces to their nearest neighbours', () => {
    const doc = run(createDocument(), path([0, 0], [10, 0]), path([10.1, 0], [10, 10]), path([9.9, 10], [0, 10]), path([0, 9.9], [0, 0.1]));
    expect(openShapeCount(doc, all(doc))).toBe(4);
    const done = run(doc, { type: 'closeGaps', ids: all(doc), gap: 0.5, how: 'join' });
    expect(findLoops(done)).toHaveLength(1);
    expect(openEnds(done, all(done))).toEqual([]);
  });

  it('only touches the picked curves', () => {
    const doc = run(createDocument(), path([0, 0], [10, 0]), path([10.1, 0], [10, 10]));
    expect(refuse(doc, { type: 'closeGaps', ids: [all(doc)[0]!], gap: 1, how: 'join' })).toBe('No gaps that small');
  });

  it('closes a gap at an arc, keeping it a true arc', () => {
    const doc = run(createDocument(), arc([0, 0], [10, 0], [-10, 0]), path([-10, -0.2], [10, -0.2]));
    const done = run(doc, { type: 'closeGaps', ids: all(doc), gap: 0.5, how: 'join' });
    expect(findLoops(done)).toHaveLength(1);
    expect(Object.values(done.sketch.curves).some((c) => c.kind === 'arc')).toBe(true);
  });

  it('closes a chain with a line however far apart its ends are', () => {
    const u = run(createDocument(), path([0, 0], [0, 20], [30, 20], [30, 0]));
    const doc = run(u, { type: 'closeChain', ids: all(u) });
    expect(findLoops(doc)[0]!.area).toBeCloseTo(600);
    expect(refuse(doc, { type: 'closeChain', ids: all(doc) })).toBe('Already closed');
    const one = run(createDocument(), path([0, 0], [5, 0]));
    expect(refuse(one, { type: 'closeChain', ids: all(one) })).toBe('One line can’t close');
  });

  it('refuses locked layers', () => {
    const doc = run(gappy, { type: 'setLayerLocked', id: 'L1', locked: true });
    expect(refuse(doc, { type: 'closeGaps', ids: all(doc), gap: 1, how: 'join' })).toContain('locked');
    expect(refuse(doc, { type: 'closeGaps', ids: all(doc), gap: 1, how: 'line' })).toContain('locked');
    expect(refuse(doc, { type: 'deleteNodes', ids: [nodeAt(doc, 10, 0)] })).toContain('locked');
  });
});

describe('adding and deleting nodes', () => {
  const s = run(createDocument(), bezier([0, 0], [10, 30], [30, -20], [40, 10]));

  it('adding a node keeps the shape exactly', () => {
    const doc = run(s, { type: 'insertNodes', at: [{ curveId: all(s)[0]!, t: 0.35 }] });
    expect(all(doc)).toHaveLength(2);
    expect(drift(s, doc)).toBeLessThan(0.002);
  });

  it('deleting that node gives the curve back', () => {
    const doc = run(s, { type: 'insertNodes', at: [{ curveId: all(s)[0]!, t: 0.35 }] });
    const mid = [...curvesAtPoints(doc.sketch)].find(([, cs]) => cs.length === 2)![0];
    const back = run(doc, { type: 'deleteNodes', ids: [mid] });
    expect(all(back)).toHaveLength(1);
    expect(Object.keys(back.sketch.points)).toHaveLength(4);
    expect(drift(s, back)).toBeLessThan(0.02);
  });

  it('works on arcs and circles', () => {
    const a = run(createDocument(), arc([0, 0], [10, 0], [0, 10]));
    const two = run(a, { type: 'insertNodes', at: [{ curveId: all(a)[0]!, t: 0.5 }] });
    expect(Object.values(two.sketch.curves).map((c) => c.kind)).toEqual(['arc', 'arc']);
    expect(drift(a, two)).toBeLessThan(1e-3);
    const o = run(createDocument(), { type: 'addCurves', points: [{ x: 5, y: 5 }], curves: [{ kind: 'circle', center: 0, r: 25 }] });
    const four = run(o, { type: 'insertNodes', at: [{ curveId: all(o)[0]!, t: 0.1 }] });
    expect(all(four)).toHaveLength(4);
    expect(findLoops(four)).toHaveLength(1);
    expect(drift(o, four)).toBeLessThan(0.01);
  });

  it('deleting a corner between lines leaves one line', () => {
    const sq = run(createDocument(), path([0, 0], [10, 0], [10, 10], [0, 10], [0, 0]));
    const tri = run(sq, { type: 'deleteNodes', ids: [nodeAt(sq, 10, 10)] });
    expect(findLoops(tri)[0]!.area).toBeCloseTo(50);
    expect(refuse(tri, { type: 'deleteNodes', ids: [nodeAt(tri, 0, 0)] })).toBe('Too few nodes left to make a shape');
    const none = run(tri, { type: 'deleteNodes', ids: [nodeAt(tri, 0, 0), nodeAt(tri, 10, 0), nodeAt(tri, 0, 10)] });
    expect(all(none)).toHaveLength(0);
  });

  it('a pocket built on the shape keeps it', () => {
    let doc = run(createDocument(), path([0, 0], [10, 0], [10, 10], [0, 10], [0, 0]));
    doc = run(doc, {
      type: 'addStep',
      kind: 'extrude', profiles: [{ kind: 'shape', key: findLoops(doc)[0]!.key }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 5 },
    });
    const same = (d: BilldDocument) => expect(d.steps[0]!.profiles[0]!.key).toBe(findLoops(d)[0]!.key);
    same(doc);
    const line = Object.values(doc.sketch.curves)[1]!.id;
    const more = run(doc, { type: 'insertNodes', at: [{ curveId: line, t: 0.5 }] });
    same(more);
    const less = run(more, { type: 'deleteNodes', ids: [nodeAt(more, 0, 0)] });
    same(less);
    same(run(less, { type: 'convertCurves', ids: all(less), to: 'curve' }));
  });
});

describe('toolpaths and stock on an edited shape', () => {
  it('hand-picked shapes, the stock shape and X/Y zero stay with it', () => {
    let doc = run(createDocument(), path([0, 0], [10, 0], [10, 10], [0, 10], [0, 0]));
    const key = findLoops(doc)[0]!.key;
    const zero = nodeAt(doc, 0, 0);
    doc = run(
      doc,
      { type: 'setStock', stock: centredStock(50, { size: { kind: 'shape', key, margin: 5 }, thickness: { kind: 'custom', t: 10 }, xyZero: { kind: 'point', pointId: zero } }) },
      { type: 'addToolpath', toolpath: { name: 'Cut', op: 'pocket', toolId: 'em250', direction: 'climb', tabs: 0, enabled: true, shapes: [key], cutDepth: 2 } },
    );
    const check = (d: BilldDocument) => {
      const now = findLoops(d)[0]!.key;
      expect(d.toolpaths[0]!.shapes).toEqual([now]);
      expect(d.stock!.size).toMatchObject({ key: now });
      expect(d.sketch.points[(d.stock!.xyZero as { pointId: string }).pointId]).toBeDefined();
    };
    const more = run(doc, { type: 'insertNodes', at: [{ curveId: key.split(',')[0]!, t: 0.5 }] });
    expect(findLoops(more)[0]!.key).not.toBe(key);
    check(more);
    const open = run(more, { type: 'breakNodes', ids: [zero] });
    const [a, b] = openEnds(open, all(open));
    // Whichever of the two ends is kept, X/Y zero is on it.
    check(run(open, { type: 'joinEnds', a: a!.pointId, b: b!.pointId, how: 'join' }));
    check(run(open, { type: 'joinEnds', a: b!.pointId, b: a!.pointId, how: 'join' }));
  });
});

describe('breaking and joining', () => {
  const sq = run(createDocument(), path([0, 0], [10, 0], [10, 10], [0, 10], [0, 0]));

  it('a break opens the shape and joining closes it again', () => {
    const open = run(sq, { type: 'breakNodes', ids: [nodeAt(sq, 0, 0)] });
    expect(findLoops(open)).toHaveLength(0);
    const [a, b] = openEnds(open, all(open));
    expect(a!.p).toEqual(b!.p);
    const shut = run(open, { type: 'joinEnds', a: a!.pointId, b: b!.pointId, how: 'join' });
    expect(findLoops(shut)[0]!.area).toBeCloseTo(100);
    expect(refuse(open, { type: 'breakNodes', ids: [a!.pointId] })).toBe('Nothing is joined here');
  });

  it('only open ends join', () => {
    expect(refuse(sq, { type: 'joinEnds', a: nodeAt(sq, 0, 0), b: nodeAt(sq, 10, 10), how: 'line' })).toBe('Pick two open ends');
  });
});

describe('smooth, corner, line and curve', () => {
  const v = run(createDocument(), path([0, 0], [10, 10], [20, 0]));

  it('smooths a corner between lines and turns it back', () => {
    const n = nodeAt(v, 10, 10);
    const doc = run(v, { type: 'shapeNodes', ids: [n], to: 'smooth' });
    expect(isSmooth(doc.sketch, curvesAtPoints(doc.sketch).get(n)!, n)).toBe(true);
    const back = run(doc, { type: 'shapeNodes', ids: [n], to: 'corner' });
    expect(isSmooth(back.sketch, curvesAtPoints(back.sketch).get(n)!, n)).toBe(false);
  });

  it('a line beside a curve stays put and the curve lines up with it', () => {
    let doc = run(createDocument(), path([0, 0], [10, 0]));
    doc = run(doc, bezier([10, 0], [10, 5], [20, 15], [20, 20]));
    const n = nodeAt(doc, 10, 0);
    doc = run(doc, { type: 'shapeNodes', ids: [n], to: 'smooth' });
    expect(Object.values(doc.sketch.curves).map((c) => c.kind)).toEqual(['line', 'bezier']);
    const c = Object.values(doc.sketch.curves)[1]!;
    expect(c.kind === 'bezier' && doc.sketch.points[c.c1]).toMatchObject({ x: 15, y: 0 });
  });

  it('dragging a handle at a smooth node turns the other side too, unless told not to', () => {
    const n = nodeAt(v, 10, 10);
    const doc = run(v, { type: 'shapeNodes', ids: [n], to: 'smooth' });
    const at = curvesAtPoints(doc.sketch);
    const c = Object.values(doc.sketch.curves)[0]!;
    if (c.kind !== 'bezier') throw new Error('not a curve');
    const moves = handleMoves(doc.sketch, at, c.c2, [10, 20], false);
    expect(moves).toHaveLength(2);
    expect(moves[1]!.x).toBeCloseTo(10);
    expect(moves[1]!.y).toBeLessThan(10);
    expect(handleMoves(doc.sketch, at, c.c2, [10, 20], true)).toHaveLength(1);
  });

  it('straightens a curve and curves a line', () => {
    const s = run(createDocument(), bezier([0, 0], [0, 10], [10, 10], [10, 0]));
    const line = run(s, { type: 'convertCurves', ids: all(s), to: 'line' });
    expect(Object.values(line.sketch.curves)[0]).toMatchObject({ kind: 'line' });
    expect(Object.keys(line.sketch.points)).toHaveLength(2);
    const curve = run(line, { type: 'convertCurves', ids: all(line), to: 'curve' });
    expect(drift(line, curve)).toBeLessThan(1e-9);
  });
});

describe('handles', () => {
  it('a handle resting on its end is still its own point', () => {
    const doc = run(createDocument(), bezier([0, 0], [0, 0], [10, 10], [10, 0]));
    const c = Object.values(doc.sketch.curves)[0]!;
    expect(c.kind === 'bezier' && c.c1 !== c.a).toBe(true);
    // A new line from there joins the end, not the handle.
    const more = run(doc, path([0, 0], [-5, 0]));
    const l = Object.values(more.sketch.curves)[1]!;
    expect(l.kind === 'line' && c.kind === 'bezier' && l.a === c.a).toBe(true);
  });
});

describe('an area with a line drawn across it later', () => {
  const doc = run(
    createDocument(),
    path([0, 0], [100, 0], [100, 60], [0, 60], [0, 0]),
    path([50, -10], [50, 70]),
  );
  const left = splitLoops(doc).find((l) => l.polygon.every((p) => p[0] < 50.001))!;
  const cut = run(
    doc,
    { type: 'setStock', stock: centredStock(50, { thickness: { kind: 'custom', t: 10 } }) },
    { type: 'addToolpath', toolpath: { name: 'Cut', op: 'pocket', toolId: 'em250', direction: 'climb', tabs: 0, enabled: true, shapes: [left.key], cutDepth: 2 } },
    // Across a corner of the area, less than a tenth of it.
    path([-10, 40], [25, 70]),
  );
  const area = (d: BilldDocument) => loopTable(d).get(d.toolpaths[0]!.shapes![0]!)?.area;

  it.each(Object.keys(doc.sketch.curves))('stays whole when %s gets a node or becomes a curve', (id) => {
    expect(area(cut)).toBeCloseTo(3000);
    expect(area(run(cut, { type: 'insertNodes', at: [{ curveId: id, t: 0.3 }] }))).toBeCloseTo(3000);
    expect(area(run(cut, { type: 'convertCurves', ids: [id], to: 'curve' }))).toBeCloseTo(3000);
  });
});
