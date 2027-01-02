// Sizes typed while drawing, from the boxes through to the dimensions they leave.

import { beforeAll, describe, expect, it } from 'vitest';
import { applyCommand, type Command } from '../core/commands';
import { dimensionShape } from '../core/dimensionPlace';
import type { Vec } from '../core/geometry';
import { translate } from '../core/editCommands';
import { createDocument, type BilldDocument, type Dimension } from '../core/model';
import { resizeCommand, selectionSize } from '../core/shapeSize';
import { loadSolver } from '../core/solver';
import { deepFreeze, DocumentStore } from '../core/store';
import { buildCommand, drawnSizes, pickFromValues, type DrawTool, type FieldExprs, type FieldValues } from './tools';

beforeAll(() => loadSolver());

const start = deepFreeze(createDocument('mm'));

function run(doc: BilldDocument, cmd: Command | string): BilldDocument {
  if (typeof cmd === 'string') throw new Error(cmd);
  const r = applyCommand(doc, cmd);
  if (!r.ok) throw new Error(r.error);
  return deepFreeze(r.doc);
}

function command(tool: DrawTool, p0: Vec, toward: Vec, typed: FieldValues, exprs: FieldExprs = {}): Command {
  const pick = Object.keys(typed).length ? pickFromValues(tool, p0, toward, typed)! : { p: toward };
  const cmd = buildCommand(tool, [{ p: p0 }, pick]);
  if (typeof cmd === 'string') throw new Error(cmd);
  return { ...cmd, sizes: drawnSizes(tool, p0, pick.p, typed, exprs, 5) };
}
const draw = (doc: BilldDocument, ...a: Parameters<typeof command>) => run(doc, command(...a));

const all = (doc: BilldDocument) => Object.values(doc.constraints);
const dims = (doc: BilldDocument) => all(doc).filter((c): c is Dimension => 'value' in c);
const kinds = (doc: BilldDocument) => all(doc).map((c) => c.kind).sort();
/** Where a dimension's number is. */
const spot = (doc: BilldDocument, d: Dimension): Vec => {
  const a = dimensionShape(doc.sketch, d).anchor;
  return [a[0] + d.label![0], a[1] + d.label![1]];
};

describe('sizes typed while drawing', () => {
  it.each([
    [[50, 40], 'right and up'],
    [[-50, 40], 'left and up'],
    [[-50, -40], 'left and down'],
    [[50, -40], 'right and down'],
  ] as [Vec, string][])('keeps a rectangle’s width and height, under and left of it (%s: %s)', (toward) => {
    const doc = draw(start, 'rect', [0, 0], toward, { width: 30, height: 20 });
    const [w, h] = dims(doc) as [Dimension, Dimension];
    expect([w.value, h.value]).toEqual([30, 20]);
    const [x, y] = [Math.sign(toward[0]) * 15, Math.sign(toward[1]) * 10];
    expect(spot(doc, w)[0]).toBeCloseTo(x);
    expect(spot(doc, w)[1]).toBeCloseTo(y - 15);
    expect(spot(doc, h)[0]).toBeCloseTo(x - 20);
    expect(spot(doc, h)[1]).toBeCloseTo(y);
    expect(kinds(doc)).toEqual(['distance', 'distance', 'horizontal', 'horizontal', 'vertical', 'vertical']);
  });

  it('keeps only what was typed', () => {
    const doc = draw(start, 'rect', [0, 0], [50, 40], { width: 30 });
    expect(dims(doc).map((d) => d.value)).toEqual([30]);
    expect(selectionSize(doc, Object.keys(doc.sketch.curves))).toMatchObject({ width: 30, height: 40 });
  });

  it('leaves a shape with nothing typed free', () => {
    expect(all(draw(start, 'rect', [0, 0], [50, 40], {}))).toEqual([]);
    const cmd = command('rect', [0, 0], [50, 40], { width: 30 });
    if (cmd.type !== 'addCurves') throw new Error();
    const { sizes: _, ...plain } = cmd;
    expect(all(run(start, plain))).toEqual([]);
  });

  it('holds a dado to its width while its edge is moved', () => {
    // Bill's case: 3/4" typed, then the lower edge is placed from the origin.
    const doc = draw(start, 'rect', [0, 10], [200, 40], { width: 200, height: 19.05 });
    const bottom = Object.values(doc.sketch.curves)[0]!.id;
    const placed = run(doc, { type: 'addDimension', kind: 'distance', refs: [bottom, 'xAxis'], value: 30, infer: true });
    const size = selectionSize(placed, Object.keys(placed.sketch.curves));
    if (size?.kind !== 'box') throw new Error();
    expect(size.height).toBeCloseTo(19.05, 6);
  });

  it('keeps a circle’s diameter, and a size typed for it later changes that', () => {
    const doc = draw(start, 'circle', [10, 10], [20, 10], { diameter: 6.35 });
    expect(dims(doc)).toMatchObject([{ kind: 'diameter', value: 6.35 }]);
    const id = Object.keys(doc.sketch.curves);
    const bigger = run(doc, resizeCommand(doc, id, 'diameter', 8));
    expect(dims(bigger)).toMatchObject([{ value: 8 }]);
    expect(bigger.sketch.curves[id[0]!]).toMatchObject({ r: expect.closeTo(4, 9) });
  });

  it('keeps a line’s length and angle; a level line is held level instead', () => {
    const sloped = draw(start, 'line', [10, 10], [20, 20], { length: 30, angle: 30 });
    expect(dims(sloped).map((d) => [d.kind, d.value])).toEqual([['distance', 30], ['angle', 30]]);
    const down = draw(start, 'line', [10, 10], [20, 20], { angle: 210 });
    expect(dims(down).map((d) => [d.kind, d.value])).toEqual([['angle', 150]]);
    for (const angle of [0, 90, 180, 270, 360, -90]) expect(kinds(draw(start, 'line', [10, 10], [20, 20], { length: 30, angle })), String(angle)).toEqual(['distance', angle % 180 ? 'vertical' : 'horizontal']);
  });

  it('holds lines added to a dimensioned shape square, typed or not', () => {
    let doc = draw(start, 'line', [0, 0], [40, 0], { length: 40, angle: 0 });
    doc = draw(doc, 'line', [40, 0], [40, 20], {});
    doc = draw(doc, 'line', [40, 20], [0, 20], {});
    doc = draw(doc, 'line', [0, 20], [0, 0], {});
    expect(dims(doc)).toHaveLength(1);
    const wider = run(doc, { type: 'setDimension', id: dims(doc)[0]!.id, value: 60 });
    expect(selectionSize(wider, Object.keys(wider.sketch.curves))).toMatchObject({ width: expect.closeTo(60, 9), height: expect.closeTo(20, 9) });
    const xs = Object.values(wider.sketch.points).map((p) => Math.round(p.x * 1e6) / 1e6 + 0);
    expect([...new Set(xs)].sort((a, b) => a - b)).toEqual([0, 60]);
  });

  it('a size that the others already set becomes a reference', () => {
    let doc = draw(start, 'line', [0, 0], [40, 0], { length: 40, angle: 0 });
    doc = draw(doc, 'line', [40, 0], [40, 20], { length: 20, angle: 90 });
    doc = draw(doc, 'line', [40, 20], [0, 20], { length: 40, angle: 180 });
    doc = draw(doc, 'line', [0, 20], [0, 0], { length: 20, angle: 270 });
    expect(dims(doc).map((d) => d.value)).toEqual([40, 20, 40, null]);
  });

  it('follows a variable typed in the box', () => {
    const doc = run(start, { type: 'addVariable', name: 'Ply', kind: 'length', text: '18' });
    const drawn = draw(doc, 'rect', [0, 0], [50, 40], { width: 100, height: 18 }, { height: 'Ply' });
    expect(dims(drawn).map((d) => d.expr)).toEqual([undefined, 'Ply']);
    const v = drawn.variables[0]!;
    const thicker = run(drawn, { type: 'updateVariable', id: v.id, text: '19' });
    expect(dims(thicker).map((d) => d.value)).toEqual([100, 19]);
  });

  it('is one step to undo', () => {
    const store = new DocumentStore(start);
    expect(store.dispatch(command('rect', [0, 0], [50, 40], { width: 30, height: 20 }))).toBeNull();
    store.undo();
    expect(store.getDocument().sketch).toEqual(start.sketch);
    expect(store.canUndo()).toBe(false);
  });

  it('refuses a size for a curve that isn’t there', () => {
    const cmd = command('circle', [0, 0], [5, 0], { diameter: 10 });
    if (cmd.type !== 'addCurves') throw new Error();
    expect(applyCommand(start, { ...cmd, sizes: [{ ...cmd.sizes![0]!, curve: 3 }] }).ok).toBe(false);
  });
});

it('moves one of two typed circles on a centre by itself, sizes kept', () => {
  const one = draw(start, 'circle', [10, 10], [15, 10], { diameter: 20 });
  const [center] = Object.keys(one.sketch.points);
  const cmd = command('circle', [10, 10], [15, 10], { diameter: 12 }) as Extract<Command, { type: 'addCurves' }>;
  const two = run(one, { ...cmd, points: [{ id: center! }] });
  const ids = Object.keys(two.sketch.curves);
  const moved = run(two, { type: 'transformCurves', ids: [ids[1]!], m: translate(7, -2) });
  const where = ids.map((id) => {
    const c = moved.sketch.curves[id]!;
    if (c.kind !== 'circle') throw new Error('not a circle');
    return [c.r, moved.sketch.points[c.center]!.x, moved.sketch.points[c.center]!.y];
  });
  expect(where).toEqual([[10, 10, 10], [6, 17, 8]]);
  expect(dims(moved).map((d) => d.value)).toEqual([20, 12]);
});
