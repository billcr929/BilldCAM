import { describe, expect, it } from 'vitest';
import { formatLength, fromMm, toMm } from './units';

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
