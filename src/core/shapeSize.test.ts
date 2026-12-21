import { describe, expect, it } from 'vitest';
import { applyCommand, type Command } from './commands';
import { stretchAbout } from './editCommands';
import { createDocument, type BilldDocument } from './model';
import { resizeCommand, selectionSize, type SizeField } from './shapeSize';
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

// Square P2..P5 (0,0)-(10,20) with lines C6..C9, circle C11 at P10 (50,50) r 5,
// half arc C15 centre P12 (30,0) from P13 (40,0) to P14 (20,0).
const base = deepFreeze(
  run(
    createDocument(),
    {
      type: 'addCurves',
      points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 20 }, { x: 0, y: 20 }],
      curves: [
        { kind: 'line', a: 0, b: 1 },
        { kind: 'line', a: 1, b: 2 },
        { kind: 'line', a: 2, b: 3 },
        { kind: 'line', a: 3, b: 0 },
      ],
    },
    { type: 'addCurves', points: [{ x: 50, y: 50 }], curves: [{ kind: 'circle', center: 0, r: 5 }] },
    { type: 'addCurves', points: [{ x: 30, y: 0 }, { x: 40, y: 0 }, { x: 20, y: 0 }], curves: [{ kind: 'arc', center: 0, start: 1, end: 2 }] },
  ),
);
const square = ['C6', 'C7', 'C8', 'C9'];

function resize(doc: BilldDocument, ids: string[], field: SizeField, mm: number): BilldDocument {
  const cmd = resizeCommand(doc, ids, field, mm);
  if (typeof cmd === 'string') throw new Error(cmd);
  return run(doc, cmd);
}

describe('selection size', () => {
  it('reads a circle, an arc, a line and a box', () => {
    expect(selectionSize(base, ['C11'])).toMatchObject({ kind: 'circle', diameter: 10 });
    expect(selectionSize(base, ['C15'])).toMatchObject({ kind: 'arc', radius: 10 });
    expect(selectionSize(base, ['C7'])).toMatchObject({ kind: 'line', length: 20 });
    expect(selectionSize(base, square)).toEqual({ kind: 'box', width: 10, height: 20, even: false });
    expect(selectionSize(base, ['C11', 'C6'])).toMatchObject({ kind: 'box', even: true });
    expect(selectionSize(base, [])).toBeNull();
  });

  it('sets a circle diameter about its centre', () => {
    const doc = resize(base, ['C11'], 'diameter', 25.4);
    expect(doc.sketch.curves.C11).toMatchObject({ r: 12.7 });
    expect(xy(doc, 'P10')).toEqual([50, 50]);
  });

  it('sets an arc radius about its centre', () => {
    const doc = resize(base, ['C15'], 'radius', 5);
    expect(xy(doc, 'P13')).toEqual([35, 0]);
    expect(xy(doc, 'P14')).toEqual([25, 0]);
  });

  it('sets a line length from its first end, stretching joined lines', () => {
    const doc = resize(base, ['C7'], 'length', 30);
    expect(xy(doc, 'P3')).toEqual([10, 0]);
    expect(xy(doc, 'P4')).toEqual([10, 30]);
  });

  it('stretches a box of lines one way only', () => {
    const doc = resize(base, square, 'width', 30);
    expect(xy(doc, 'P2')).toEqual([-10, 0]);
    expect(xy(doc, 'P4')).toEqual([20, 20]);
    expect(selectionSize(doc, square)).toMatchObject({ width: 30, height: 20 });
  });

  it('scales evenly when circles are in the box', () => {
    const doc = resize(base, ['C11', 'C6'], 'width', 2 * (55 - 0));
    expect(doc.sketch.curves.C11).toMatchObject({ r: 10 });
  });

  it('refuses zero sizes and missing fields', () => {
    expect(resizeCommand(base, ['C11'], 'diameter', 0)).toBe('Size must be more than zero');
    expect(resizeCommand(base, ['C6'], 'height', 5)).toMatch(/No height/);
    expect(resizeCommand(base, [], 'width', 5)).toBe('Nothing selected');
  });

  it('refuses to stretch a circle out of round', () => {
    const r = applyCommand(base, { type: 'transformCurves', ids: ['C11'], m: stretchAbout([50, 50], 2, 1) });
    expect(r.ok).toBe(false);
  });
});
