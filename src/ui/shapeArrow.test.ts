import { describe, expect, it } from 'vitest';
import { applyCommand, type Command } from '../core/commands';
import { createDocument, type BilldDocument } from '../core/model';
import type { Box } from '../core/geometry';
import { findLoops } from '../core/regions';
import { buildModel, standsOn } from '../core/solid';
import { boxSpot, draggedTo } from './ShapeArrow';

const run = (doc: BilldDocument, ...cmds: Command[]) =>
  cmds.reduce((d, c) => {
    const r = applyCommand(d, c);
    if (!r.ok) throw new Error(r.error);
    return r.doc;
  }, doc);

describe('dragging the arrow', () => {
  it('follows the way up is on the screen, in whole steps', () => {
    expect(draggedTo(0, [0, -100], [0, -4], 'mm')).toBe(25);
    expect(draggedTo(0, [0, 100], [0, -4], 'mm')).toBe(-25);
    expect(draggedTo(0, [0, -100], [0, -4], 'in') / 25.4).toBeCloseTo(1);
    // Only the part along a slanted arrow counts.
    expect(draggedTo(10, [30, 0], [3, -3], 'mm')).toBe(15);
    expect(draggedTo(0, [30, 30], [3, -3], 'mm')).toBe(0);
  });
});

describe('where the boxes go', () => {
  const view = { w: 1000, h: 700 };
  const shape: Box = { minX: 400, minY: 300, maxX: 500, maxY: 400 };
  const inWay = (...lines: Box[]) => (b: Box) => lines.filter((l) => l.minX < b.maxX && l.maxX > b.minX && l.minY < b.maxY && l.maxY > b.minY);

  it('is by the top right corner when nothing is there', () => {
    expect(boxSpot(shape, view, inWay())).toEqual([516, 300]);
  });
  it('is past a shape close by', () => {
    expect(boxSpot(shape, view, inWay({ minX: 520, minY: 250, maxX: 560, maxY: 450 }))).toEqual([576, 300]);
  });
  it('is further down the side when only the corner is taken', () => {
    const [x, y] = boxSpot(shape, view, inWay({ minX: 600, minY: 200, maxX: 700, maxY: 290 }));
    expect(x).toBe(516);
    expect(y).toBeGreaterThan(300);
  });
  it('is above when the shape in the way reaches far', () => {
    const [, y] = boxSpot(shape, view, inWay({ minX: 510, minY: 290, maxX: 900, maxY: 450 }));
    expect(y).toBeLessThan(300);
  });
  it('is by the corner, inside the view, when no spot is clear', () => {
    expect(boxSpot(shape, view, () => [{ minX: 0, minY: 0, maxX: 1000, maxY: 700 }])).toEqual([516, 300]);
    expect(boxSpot({ ...shape, maxX: 950 }, view, () => [])).toEqual([730, 330]);
  });
});

describe('what a shape stands on', () => {
  const circle = (x: number, r: number): Command => ({ type: 'addCurves', points: [{ x, y: 0 }], curves: [{ kind: 'circle', center: 0, r }] });
  const doc = run(createDocument(), circle(0, 50), circle(0, 10), circle(50, 10));
  const keyOf = (i: number) => findLoops(doc).find((l) => l.curveIds.includes(Object.keys(doc.sketch.curves)[i]!))!.key;
  const shape = (i: number) => [{ kind: 'shape' as const, key: keyOf(i) }];
  const built = run(doc, { type: 'addStep', kind: 'extrude', profiles: shape(0), start: { kind: 'sketch' }, go: { kind: 'distance', d: 12 } });
  const on = (d: BilldDocument, i: number) => standsOn(d, shape(i), buildModel(d));

  it('is nothing, the top of a block, or a pocket floor', () => {
    expect(on(doc, 1)).toBeNull();
    expect(on(built, 1)).toBe(12);
    const pocket = run(built, { type: 'addStep', kind: 'cut', profiles: shape(1), start: { kind: 'top' }, go: { kind: 'distance', d: 5 } });
    expect(on(pocket, 1)).toBe(7);
  });
  it('is nothing when part of it hangs over the edge or a smaller block stands inside it', () => {
    expect(on(built, 2)).toBeNull();
    const boss = run(doc, { type: 'addStep', kind: 'extrude', profiles: shape(1), start: { kind: 'sketch' }, go: { kind: 'distance', d: 12 } });
    expect(on(boss, 0)).toBeNull();
  });
});
