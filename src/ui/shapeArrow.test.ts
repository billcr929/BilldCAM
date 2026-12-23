import { describe, expect, it } from 'vitest';
import { applyCommand, type Command } from '../core/commands';
import { createDocument, type BilldDocument } from '../core/model';
import { findLoops } from '../core/regions';
import { buildModel, standsOn } from '../core/solid';
import { draggedTo } from './ShapeArrow';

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
