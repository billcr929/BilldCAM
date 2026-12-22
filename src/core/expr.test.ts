import { describe, expect, it } from 'vitest';
import { evalBox, evalLength, readBox, renameIn, withUnits, type BoxKind, type Named } from './expr';

const values: Record<string, number> = { 'pocket1.depth': 5, 'pocket1.top': 12.7, 'stock.thickness': 12.7, extrude1: 12.7 };
const ev = (t: string, u: 'in' | 'mm' = 'in') => evalLength(t, u, (n) => values[n]);

describe('length equations', () => {
  it('reads plain lengths in the job units or their own', () => {
    expect(ev('0.5')).toBeCloseTo(12.7);
    expect(ev('3mm')).toBe(3);
    expect(ev('1"', 'mm')).toBeCloseTo(25.4);
    expect(ev('2', 'mm')).toBe(2);
  });
  it('uses named values, ignoring spaces and capitals', () => {
    expect(ev('Pocket1.depth')).toBe(5);
    expect(ev('Pocket 1.depth + 1mm')).toBe(6);
    expect(ev('Stock.thickness - 0.1')).toBeCloseTo(12.7 - 2.54);
    expect(ev('Extrude1 / 2')).toBeCloseTo(6.35);
    expect(ev('2 * Pocket1.depth')).toBe(10);
    expect(ev('(Pocket1.top - Pocket1.depth) * 1')).toBeCloseTo(7.7);
    expect(ev('1/2')).toBeCloseTo(12.7);
  });
  it('says what is wrong', () => {
    expect(ev('Pocket9.depth')).toBe('No value called Pocket9.depth');
    expect(ev('(1 + 2')).toBe('A bracket is not closed');
    expect(ev('Pocket1.depth * Pocket1.top')).toBe('Can’t multiply two lengths');
    expect(ev('1 +')).toBe('The equation ends too soon');
    expect(ev('1 $')).toBe('Can’t read “$”');
  });
  it('reads 1-1/2 as one and a half, as every other box does', () => {
    expect(ev('1-1/2 + 0')).toBeCloseTo(1.5 * 25.4);
    expect(ev('1 1/2 + 0')).toBeCloseTo(1.5 * 25.4);
    expect(ev('1-1/2in + 0', 'mm')).toBeCloseTo(1.5 * 25.4);
    expect(ev('0.25 + 1-1/2')).toBeCloseTo(1.75 * 25.4);
    expect(ev('2 * 1-1/2')).toBeCloseTo(3 * 25.4);
  });
  it('still subtracts fractions', () => {
    expect(ev('1 - 1/2')).toBeCloseTo(0.5 * 25.4);
    expect(ev('3/4-1/2')).toBeCloseTo(0.25 * 25.4);
    expect(ev('0.75-1/2')).toBeCloseTo(0.25 * 25.4);
    expect(ev('3-4/2')).toBeCloseTo(25.4);
    expect(ev('Pocket1.depth-1/2', 'mm')).toBeCloseTo(4.5);
  });
});

describe('variables in boxes', () => {
  const names: Record<string, Named> = { wall: 9.525, parts: { n: 3 }, 'stock.thickness': 19.05 };
  const box = (t: string, kind: BoxKind = 'length', u: 'in' | 'mm' = 'in') => readBox(t, kind, u, (n) => names[n]);
  const worth = (t: string, kind: BoxKind = 'length', u: 'in' | 'mm' = 'in') => {
    const v = box(t, kind, u);
    return typeof v === 'string' ? v : v.value;
  };
  it('keeps an equation only when it uses a name', () => {
    expect(box('wall * 2')).toEqual({ value: 19.05, expr: 'wall * 2' });
    expect(box('= Wall')).toEqual({ value: 9.525, expr: 'Wall' });
    expect(box('1/4 + 1/8')).toEqual({ value: expect.closeTo(9.525) });
    expect(box('1-1/2')).toEqual({ value: expect.closeTo(38.1) });
  });
  it('reads mixed fractions and fractions with a unit', () => {
    expect(worth('wall + 1 1/2')).toBeCloseTo(9.525 + 38.1);
    expect(worth('wall + 3/4"')).toBeCloseTo(9.525 + 19.05);
    expect(worth('wall + (1/2 + 1/4) in', 'length', 'mm')).toBeCloseTo(9.525 + 19.05);
  });
  it('tells lengths from plain numbers', () => {
    expect(worth('wall * parts')).toBeCloseTo(28.575);
    expect(worth('parts')).toBe('That gives a plain number, not a length');
    expect(worth('Stock.thickness / wall')).toBe('That gives a plain number, not a length');
    expect(worth('Stock.thickness / wall', 'number')).toBeCloseTo(2);
    expect(worth('0.1 * parts')).toBeCloseTo(7.62);
    expect(worth('wall', 'number')).toBe('That gives a length, not a plain number');
    expect(worth('wall * wall')).toBe('Can’t multiply two lengths');
    expect(worth('1 / wall')).toBe('Can’t divide a number by a length');
    expect(worth('wall / 0')).toBe('Divides by zero');
    expect(worth('wall +')).toBe('The equation ends too soon');
  });
  it('reads feeds in the job units per minute', () => {
    expect(worth('100', 'rate')).toBeCloseTo(2540);
    expect(worth('parts * 20', 'rate')).toBeCloseTo(1524);
    expect(worth('parts * 20', 'rate', 'mm')).toBeCloseTo(60);
  });
  it('means the same after its units are written out', () => {
    const lookup = (n: string) => names[n];
    for (const [text, kind, want] of [
      ['wall + 0.25', 'length', 'wall + 0.25in'],
      ['2 * wall', 'length', '2 * wall'],
      ['wall - 1/2 * 3', 'length', 'wall - (1/2 * 3)in'],
      ['wall + 1 1/2', 'length', 'wall + (1 1/2)in'],
      ['(wall + 0.5) / 2 + .25', 'length', '(wall + 0.5in) / 2 + .25in'],
      ['0.1 * parts', 'length', '(0.1 * parts)in'],
      ['parts', 'rate', '(parts)in'],
      ['parts * 2', 'number', 'parts * 2'],
      ['wall + 3mm', 'length', 'wall + 3mm'],
    ] as const) {
      const out = withUnits(text, kind, 'in', lookup);
      expect(out).toBe(want);
      const before = evalBox(text, kind, 'in', lookup);
      expect(typeof before).toBe('number');
      expect(evalBox(out, kind, 'mm', lookup)).toBeCloseTo(before as number, 9);
    }
    // A value that can't be looked up here is taken for a length, even where it would divide by zero.
    expect(withUnits('Pocket1.depth / (Pocket1.top - Pocket1.bottom) * wall + 0.1', 'length', 'in', lookup)).toMatch(/\+ 0\.1in$/);
  });
  it('renames whole names only', () => {
    expect(renameIn('wall * 2 + wall2 + Wall', 'wall', 'side')).toBe('side * 2 + wall2 + side');
    expect(renameIn('Pocket 1.depth - Pocket1.top', 'Pocket1', 'My Recess')).toBe('MyRecess.depth - MyRecess.top');
  });
});
