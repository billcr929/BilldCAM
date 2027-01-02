import { describe, expect, it } from 'vitest';
import { offsetAreas } from './areaOffset';
import { findAreas, shapePicker } from './areas';
import { applyCommand, type Command } from './commands';
import type { Vec } from './geometry';
import { createDocument, type BilldDocument } from './model';
import { findLoops, regionAt } from './regions';

const draw = (...cmds: Command[]) =>
  cmds.reduce<BilldDocument>((doc, cmd) => {
    const r = applyCommand(doc, cmd);
    if (!r.ok) throw new Error(r.error);
    return r.doc;
  }, createDocument());
const line = (x0: number, y0: number, x1: number, y1: number): Command => ({ type: 'addCurves', points: [{ x: x0, y: y0 }, { x: x1, y: y1 }], curves: [{ kind: 'line', a: 0, b: 1 }] });
const circle = (x: number, y: number, r: number): Command => ({ type: 'addCurves', points: [{ x, y }], curves: [{ kind: 'circle', center: 0, r }] });
const keyAt = (doc: BilldDocument, p: Vec) => regionAt(findAreas(doc), p)!.key;

/** The size of the shape an offset makes, on its own. */
function offsetSize(doc: BilldDocument, at: Vec, d: number, corners: 'round' | 'sharp' = 'sharp'): number {
  const cmd = offsetAreas(doc, [keyAt(doc, at)], d, corners);
  if (typeof cmd === 'string') throw new Error(cmd);
  const loops = findLoops(draw(cmd));
  expect(loops).toHaveLength(1);
  return loops[0]!.area;
}

describe('offsetting an area between crossing lines', () => {
  const grid = draw(line(-5, 0, 15, 0), line(15, 10, -5, 10), line(0, 15, 0, -5), line(10, -5, 10, 15));

  it('a square between four loose lines', () => {
    expect(offsetSize(grid, [5, 5], 1)).toBeCloseTo(144, 6);
    expect(offsetSize(grid, [5, 5], -1)).toBeCloseTo(64, 6);
    expect(offsetSize(grid, [5, 5], 1, 'round')).toBeCloseTo(140 + Math.PI, 1);
  });

  it('where two circles overlap, and one side of them', () => {
    const doc = draw(circle(0, 0, 10), circle(10, 0, 10));
    const lens = (r: number, d: number) => 2 * r * r * Math.acos(d / (2 * r)) - (d / 2) * Math.sqrt(4 * r * r - d * d);
    // Moving both sides in is the overlap of two smaller circles.
    expect(Math.abs(offsetSize(doc, [5, 0], -1) - lens(9, 10))).toBeLessThan(0.3);
    // The crescent loses 1 mm from the outside and 1 mm from the hollow side.
    expect(Math.abs(offsetSize(doc, [-5, 0], -1) - (Math.PI * 81 - crescentCut(9, 11, 10)))).toBeLessThan(0.3);
  });

  it('says why when it can’t', () => {
    const wavy = draw(circle(0, 0, 10), { type: 'addCurves', points: [[-20, 0], [-5, 8], [5, -8], [20, 0]].map(([x, y]) => ({ x: x!, y: y! })), curves: [{ kind: 'bezier', a: 0, c1: 1, c2: 2, b: 3 }] });
    expect(offsetAreas(wavy, [keyAt(wavy, [0, 8])], 1, 'round')).toMatch(/lines and arcs only/);
    expect(offsetAreas(grid, [keyAt(grid, [5, 5])], -6, 'round')).toMatch(/too big/);
    expect(offsetAreas(grid, ['C1[C2+|C3+]'], 1, 'round')).toMatch(/closed shapes/);
  });
});

/** Overlap of circles r and R with centres d apart. */
function crescentCut(r: number, R: number, d: number): number {
  const a = (d * d + r * r - R * R) / (2 * d);
  const b = d - a;
  return r * r * Math.acos(a / r) - a * Math.sqrt(r * r - a * a) + R * R * Math.acos(b / R) - b * Math.sqrt(R * R - b * b);
}

describe('clicking a shape for a toolpath', () => {
  const pick = shapePicker(draw(circle(0, 0, 10), circle(10, 0, 10)));

  it('inside picks the split area, on the line picks the whole shape', () => {
    expect(pick([5, 0], 0.5)!.area).toBeCloseTo(2 * 100 * Math.acos(0.5) - 5 * Math.sqrt(300), 0);
    expect(pick([-10, 0], 0.5)!.key).toBe('C3');
    // The line of one circle inside the other still means that circle.
    expect(pick([0, 0.1], 0.5)!.key).toBe('C5');
    expect(pick([40, 0], 0.5)).toBeUndefined();
  });
});
