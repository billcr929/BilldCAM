import { describe, expect, it } from 'vitest';
import { BIT_TYPES, bitOutline, checkBit, readBit, sameShape, tidyBit, wrongBit } from './bits';
import type { Tool, ToolType } from './model';

const make = (type: ToolType, more: Partial<Tool> = {}) => tidyBit({ id: 'b', name: 'Bit', type, diameter: 6, flutes: 2, number: 1, ...more });

describe('bit types', () => {
  it('starts every type with sizes that work, and reads it back the same', () => {
    for (const { type } of BIT_TYPES) {
      const b = make(type);
      expect(checkBit(b), type).toBeNull();
      expect(readBit(JSON.parse(JSON.stringify(b))), type).toEqual(b);
      const edge = bitOutline(b);
      expect(edge.flat().every(Number.isFinite), type).toBe(true);
      expect(Math.max(...edge.map(([r]) => r)), type).toBeCloseTo(b.diameter / 2, 6);
    }
  });

  it('lets only end mills cut pockets and profiles, and only pointed V-bits carve', () => {
    for (const op of ['pocket', 'profileInside', 'profileOutside'] as const) expect(BIT_TYPES.filter(({ type }) => !wrongBit(op, make(type))).map((t) => t.type)).toEqual(['flat']);
    expect(BIT_TYPES.filter(({ type }) => !wrongBit('vcarve', make(type))).map((t) => t.type)).toEqual(['vbit']);
    expect(wrongBit('vcarve', make('flatv'))).toBe('This needs a V-bit. Bit is a flat-tip V-bit.');
    expect(wrongBit('pocket', make('roundover'))).toBe('This needs an end mill. Bit is a round-over.');
  });

  it('refuses sizes that don’t make a bit', () => {
    expect(checkBit(make('taperball', { tip: 6 }))).toMatch(/Tip diameter/);
    expect(checkBit(make('taperball', { taper: 0 }))).toMatch(/Taper/);
    expect(checkBit(make('flatv', { tip: 7 }))).toMatch(/Tip width/);
    expect(checkBit(make('bullnose', { radius: 3.1 }))).toMatch(/Corner radius/);
    expect(checkBit(make('drill', { angle: 181 }))).toMatch(/Point angle/);
    expect(checkBit({ ...make('roundover'), diameter: 40 })).toMatch(/match/);
    expect(checkBit(make('custom', { shape: [{ h: 0, d: 1 }, { h: 3, d: 2 }, { h: 2, d: 4 }] }))).toMatch(/go up/);
    expect(checkBit(make('custom', { shape: [{ h: 1, d: 1 }, { h: 3, d: 2 }] }))).toMatch(/must be 0/);
    expect(readBit({ ...make('flat'), type: 'laser' })).toBeNull();
  });

  it('draws the edges where they are', () => {
    // A tapered ball: tangent where ball meets taper, then out at the taper angle.
    const t = make('taperball', { tip: 2, taper: 10 });
    const edge = bitOutline(t);
    const [a, b] = edge.slice(-2) as [[number, number], [number, number]];
    expect(a[0]).toBeCloseTo(Math.cos((10 * Math.PI) / 180), 6);
    expect((Math.atan2(b[0] - a[0], b[1] - a[1]) * 180) / Math.PI).toBeCloseTo(10, 6);
    // A round-over: hollow, radius high, and as wide as the tip plus two radii.
    const r = make('roundover', { tip: 4, radius: 3 });
    expect(r.diameter).toBe(10);
    expect(bitOutline(r).at(-1)![1]).toBeCloseTo(3, 6);
    for (const [x, h] of bitOutline(r).slice(1)) expect(Math.hypot(x - 5, h)).toBeCloseTo(3, 6);
    // A 60° V is as deep as 0.866 of its width.
    expect(bitOutline(make('vbit')).at(-1)![1]).toBeCloseTo(3 / Math.tan(Math.PI / 6), 6);
  });

  it('compares only the sizes the type uses', () => {
    expect(sameShape(make('flat'), { ...make('flat'), angle: 60 })).toBe(true);
    expect(sameShape(make('flatv', { tip: 1 }), make('flatv', { tip: 2 }))).toBe(false);
    expect(sameShape(make('custom'), make('custom', { shape: [{ h: 0, d: 3 }, { h: 4, d: 6 }] }))).toBe(false);
  });
});
