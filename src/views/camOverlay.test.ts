import { describe, expect, test } from 'vitest';
import type { Stock } from '../core/model';
import type { StockBox } from '../cam/stock';
import { zeroMarks } from './camOverlay';

const box = { minX: 0, minY: 0, maxX: 100, maxY: 60, bottom: -20, top: 0, zero: { x: 0, y: 0, z: 0 } } as StockBox;
const stock = { zZero: 'top', xyZero: { kind: 'anchor', fx: 0, fy: 0 } } as unknown as Stock;
const spot = (m: ReturnType<typeof zeroMarks>, fx: number, fy: number) => m.spots.find((s) => s.fx === fx && s.fy === fy)!;

describe('zero on a board being set up', () => {
  test('sits on the face cut, with a mark on each corner, edge middle and the centre', () => {
    const m = zeroMarks(stock, box, 'top');
    expect(m.zero).toEqual({ at: [0, 0, 0], dirs: [1, 1, 1] });
    expect(m.spots).toHaveLength(9);
    expect(m.spots.filter((s) => s.on)).toEqual([spot(m, 0, 0)]);
    expect(spot(m, 1, 0.5).at).toEqual([100, 30, 0]);
  });

  test('the bottom cut first: corners as the turned board shows them, on the underside', () => {
    const two = (turn: 'leftRight' | 'frontBack') => ({ ...stock, twoSided: { turn, first: 'bottom' } }) as Stock;
    const lr = zeroMarks(two('leftRight'), box, 'bottom');
    // Front left, once it is turned left to right, is the drawing's front right.
    expect(lr.zero).toEqual({ at: [100, 0, -20], dirs: [-1, 1, -1] });
    expect(spot(lr, 0, 0).at).toEqual(lr.zero!.at);
    expect(spot(lr, 1, 1).at).toEqual([0, 60, -20]);
    const fb = zeroMarks(two('frontBack'), box, 'bottom');
    expect(fb.zero).toEqual({ at: [0, 60, -20], dirs: [1, -1, -1] });
  });

  test('a zero on the drawing lights no mark', () => {
    const m = zeroMarks({ ...stock, xyZero: { kind: 'xy', x: 7, y: 8 } }, { ...box, zero: { x: 7, y: 8, z: -20 } }, 'top');
    expect(m.zero!.at).toEqual([7, 8, -20]);
    expect(m.spots.some((s) => s.on)).toBe(false);
    expect(spot(m, 1, 1).at).toEqual([100, 60, -20]);
  });
});
