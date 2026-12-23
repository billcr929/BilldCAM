import { describe, expect, it } from 'vitest';
import { applyCommand, type Command } from './commands';
import { createDocument, type BilldDocument } from './model';
import { connectedChain, findLoops, findRegions, regionArea, regionAt, shapeAndInside, wholeShapes } from './regions';

function run(doc: BilldDocument, ...cmds: Command[]): BilldDocument {
  for (const cmd of cmds) {
    const r = applyCommand(doc, cmd);
    if (!r.ok) throw new Error(r.error);
    doc = r.doc;
  }
  return doc;
}
const rect = (x0: number, y0: number, x1: number, y1: number): Command => ({
  type: 'addCurves',
  points: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }],
  curves: [0, 1, 2, 3].map((i) => ({ kind: 'line' as const, a: i, b: (i + 1) % 4 })),
});
const circle = (x: number, y: number, r: number): Command => ({ type: 'addCurves', points: [{ x, y }], curves: [{ kind: 'circle', center: 0, r }] });

describe('areas', () => {
  it('two rectangles snapped side by side are two shapes, not one', () => {
    for (const second of [rect(10, 0, 25, 10), rect(-15, 0, 0, 10), rect(0, 10, 10, 20), rect(0, -8, 10, 0)]) {
      const loops = findLoops(run(createDocument(), rect(0, 0, 10, 10), second));
      expect(loops).toHaveLength(2);
      expect(new Set(loops.flatMap((l) => l.curveIds)).size).toBe(8);
      expect(loops.map((l) => l.curveIds.length)).toEqual([4, 4]);
    }
  });

  it('the coaster: two circles make a ring and a disc', () => {
    const doc = run(createDocument(), circle(0, 0, 50.8), circle(0, 0, 41.275));
    const regions = findRegions(findLoops(doc));
    expect(regions).toHaveLength(2);
    const ring = regionAt(regions, [45, 0])!;
    const disc = regionAt(regions, [0, 0])!;
    expect(ring.holes).toHaveLength(1);
    expect(disc.holes).toHaveLength(0);
    expect(regionArea(ring)).toBeCloseTo(Math.PI * (50.8 ** 2 - 41.275 ** 2), -1);
    expect(regionArea(disc)).toBeCloseTo(Math.PI * 41.275 ** 2, -1);
    expect(regionAt(regions, [60, 0])).toBeNull();
  });

  it('rectangles drawn side by side are two areas, whichever way round they are drawn', () => {
    for (const second of [rect(10, 0, 20, 5), rect(20, 0, 10, 5), rect(0, 5, 10, 12), rect(-8, 0, 0, 5)]) {
      const loops = findLoops(run(createDocument(), rect(0, 0, 10, 5), second));
      expect(loops).toHaveLength(2);
      expect(Math.min(...loops.map((l) => l.area))).toBeGreaterThan(39);
    }
  });

  it('a rectangle is one area; open chains are none', () => {
    const doc = run(createDocument(), rect(0, 0, 10, 5));
    const loops = findLoops(doc);
    expect(loops).toHaveLength(1);
    expect(loops[0]!.area).toBeCloseTo(50);
    const open = run(createDocument(), {
      type: 'addCurves',
      points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }],
      curves: [
        { kind: 'line', a: 0, b: 1 },
        { kind: 'line', a: 1, b: 2 },
      ],
    });
    expect(findLoops(open)).toHaveLength(0);
  });

  it('a line across a rectangle splits it in two', () => {
    let doc = run(createDocument(), rect(0, 0, 10, 10));
    // Join the midpoints of the bottom and top edges? Corners only are shared, so go corner to corner.
    doc = run(doc, { type: 'addCurves', points: [{ id: 'P2' }, { id: 'P4' }], curves: [{ kind: 'line', a: 0, b: 1 }] });
    const regions = findRegions(findLoops(doc));
    expect(regions).toHaveLength(2);
    expect(regions.map((r) => r.outer.area).sort()).toEqual([50, 50]);
    expect(regionAt(regions, [8, 2])!.key).not.toBe(regionAt(regions, [2, 8])!.key);
  });

  it('a dead-end line inside a shape does not break it', () => {
    let doc = run(createDocument(), rect(0, 0, 10, 10));
    doc = run(doc, { type: 'addCurves', points: [{ id: 'P2' }, { x: 5, y: 5 }], curves: [{ kind: 'line', a: 0, b: 1 }] });
    const loops = findLoops(doc);
    expect(loops).toHaveLength(1);
    expect(loops[0]!.area).toBeCloseTo(100);
  });

  it('a D shape of a line and an arc', () => {
    const doc = run(createDocument(), {
      type: 'addCurves',
      points: [{ x: 0, y: 0 }, { x: 0, y: -10 }, { x: 0, y: 10 }],
      curves: [
        { kind: 'arc', center: 0, start: 1, end: 2 },
        { kind: 'line', a: 2, b: 1 },
      ],
    });
    const loops = findLoops(doc);
    expect(loops).toHaveLength(1);
    expect(loops[0]!.area).toBeCloseTo((Math.PI * 100) / 2, 0);
    expect(regionAt(findRegions(loops), [5, 0])).not.toBeNull();
    expect(regionAt(findRegions(loops), [-5, 0])).toBeNull();
  });

  it('nested shapes: holes are only the loops directly inside', () => {
    const doc = run(createDocument(), rect(0, 0, 100, 100), circle(50, 50, 40), rect(40, 40, 60, 60));
    const regions = findRegions(findLoops(doc));
    const outer = regionAt(regions, [5, 5])!;
    expect(outer.holes).toHaveLength(1);
    expect(outer.holes[0]!.curveIds).toHaveLength(1); // the circle, not the small square
    expect(regionAt(regions, [50, 50])!.outer.area).toBeCloseTo(400);
  });

  it('hidden layers make no areas', () => {
    const doc = run(createDocument(), circle(0, 0, 10), { type: 'setLayerVisible', id: 'L1', visible: false });
    expect(findLoops(doc)).toHaveLength(0);
  });
});

describe('double-click selection', () => {
  it('picks the whole shape and everything inside it', () => {
    const doc = run(createDocument(), rect(0, 0, 100, 100), circle(50, 50, 20), circle(200, 200, 5));
    const loops = findLoops(doc);
    const ids = shapeAndInside(doc, loops, 'C6');
    // The square and the circle inside it, not the circle outside.
    expect(ids.sort()).toEqual(['C11', 'C6', 'C7', 'C8', 'C9']);
  });

  it('an open chain brings its connected curves', () => {
    const doc = run(createDocument(), {
      type: 'addCurves',
      points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }],
      curves: [
        { kind: 'line', a: 0, b: 1 },
        { kind: 'line', a: 1, b: 2 },
      ],
    });
    expect(connectedChain(doc, 'C5').sort()).toEqual(['C5', 'C6']);
    expect(shapeAndInside(doc, findLoops(doc), 'C5').sort()).toEqual(['C5', 'C6']);
  });
});

describe('areas with curves', () => {
  it('a closed smooth curve is an area, and saves and opens', async () => {
    const { curveCommand } = await import('../views/tools');
    const { parseDocument, serializeDocument } = await import('./file');
    const cmd = curveCommand([[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]].map((p) => ({ p: p as [number, number] })));
    if (typeof cmd === 'string') throw new Error(cmd);
    const doc = run(createDocument(), cmd);
    const loops = findLoops(doc);
    expect(loops).toHaveLength(1);
    expect(loops[0]!.area).toBeGreaterThan(100);
    expect(regionAt(findRegions(loops), [5, 5])).not.toBeNull();
    expect(parseDocument(serializeDocument(doc))).toEqual(doc);
  });

  it('a chain stops where more than two curves meet, so one of two connected squares is picked alone', () => {
    const ids = (d: BilldDocument) => Object.keys(d.sketch.curves);
    const outer = run(createDocument(), rect(0, 0, 100, 100));
    const o = ids(outer);
    // Inner square sharing a corner with the outer one.
    const corner = run(outer, rect(0, 0, 40, 40));
    const ci = ids(corner).filter((id) => !o.includes(id));
    expect(connectedChain(corner, o[1]!).sort()).toEqual([...o].sort());
    expect(connectedChain(corner, ci[1]!).sort()).toEqual([...ci].sort());
    // Inner square joined to the outer one by a line.
    const inner = run(outer, rect(30, 30, 70, 70));
    const ii = ids(inner).filter((id) => !o.includes(id));
    const linked = run(inner, { type: 'addCurves', points: [{ x: 0, y: 0 }, { x: 30, y: 30 }], curves: [{ kind: 'line', a: 0, b: 1 }] });
    const link = ids(linked).filter((id) => !o.includes(id) && !ii.includes(id));
    expect(connectedChain(linked, o[2]!).sort()).toEqual([...o].sort());
    expect(connectedChain(linked, ii[0]!).sort()).toEqual([...ii].sort());
    expect(connectedChain(linked, link[0]!)).toEqual(link);
  });
});

describe('wholeShapes', () => {
  const doc = run(createDocument(), rect(0, 0, 10, 10), circle(30, 0, 5));
  const loops = findLoops(doc);
  const square = loops.find((l) => l.curveIds.length === 4)!.curveIds;
  const round = loops.find((l) => l.curveIds.length === 1)!.curveIds;
  const set = (...ids: readonly string[]) => new Set(ids);

  it('one line picks its shape, and taking one away takes the shape', () => {
    expect(wholeShapes(loops, set(), set(square[0]!))).toEqual(set(...square));
    expect(wholeShapes(loops, set(...square, ...round), set(...square.slice(1), ...round))).toEqual(set(...round));
  });
  it('a line two shapes share stays on its own', () => {
    const [a, b] = [set('C1', 'C2', 'C3'), set('C3', 'C4', 'C5')];
    const two = [{ ...loops[0]!, curveIds: [...a] }, { ...loops[0]!, curveIds: [...b] }];
    expect(wholeShapes(two, set(), set('C3'))).toEqual(set('C3'));
    expect(wholeShapes(two, set(), set('C1'))).toEqual(a);
  });
});
