import { describe, expect, it } from 'vitest';
import { evalLength } from './expr';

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
    expect(ev('Pocket9.depth')).toBe('No value called pocket9.depth');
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
