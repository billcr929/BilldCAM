import { describe, expect, it } from 'vitest';
import { formatLength, fromMm, parseNumber, toMm } from './units';

describe('units', () => {
  it('converts inches to mm and back', () => {
    expect(toMm(1, 'in')).toBe(25.4);
    expect(fromMm(25.4, 'in')).toBe(1);
    expect(toMm(12.7, 'mm')).toBe(12.7);
  });

  it('formats like the approved screens', () => {
    expect(formatLength(127, 'in')).toBe('5.000"');
    expect(formatLength(12.7, 'mm')).toBe('12.70 mm');
    expect(formatLength(5.08, 'in', false)).toBe('0.200');
  });

  it('never shows negative zero', () => {
    expect(formatLength(-0.0001, 'in')).toBe('0.000"');
    expect(formatLength(-0.001, 'mm')).toBe('0.00 mm');
  });
});

describe('typed lengths', () => {
  it('reads decimals, fractions and units', async () => {
    const { parseLength, parseNumber } = await import('./units');
    expect(parseLength('1.5', 'in')).toBeCloseTo(38.1);
    expect(parseLength('3/4', 'in')).toBeCloseTo(19.05);
    expect(parseLength('1 1/2', 'in')).toBeCloseTo(38.1);
    expect(parseLength('1-1/2"', 'mm')).toBeCloseTo(38.1);
    expect(parseLength('50mm', 'in')).toBe(50);
    expect(parseLength('5 cm', 'in')).toBe(50);
    expect(parseLength('.25', 'in')).toBeCloseTo(6.35);
    expect(parseLength('abc', 'in')).toBeNull();
    expect(parseLength('1/0', 'in')).toBeNull();
    expect(parseLength('', 'in')).toBeNull();
    expect(parseNumber('-45')).toBe(-45);
    expect(parseNumber('-1/2')).toBe(-0.5);
  });
});

describe('a hyphen between a number and a fraction', () => {
  it('joins them when typed tight, and is a minus otherwise', () => {
    expect(parseNumber('1-1/2')).toBe(1.5);
    expect(parseNumber('-1-1/2')).toBe(-1.5);
    // A sum, for boxes that take equations; the others refuse it.
    expect(parseNumber('1 - 1/2')).toBeNull();
    expect(parseNumber('3-4/2')).toBeNull();
  });
});
