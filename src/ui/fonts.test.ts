import { describe, expect, it } from 'vitest';
import type { FontFace } from '../text/font';
import { families, openFont, pickStyle, type FontEntry } from './fonts';

const entry = (family: string, style: string, weight: number, italic = false): FontEntry => ({ family, style, weight, italic, index: 0, from: { path: `${family}-${style}` }, css: family });
const FONTS = [entry('Arial', 'Bold', 700), entry('Arial', 'Italic', 400, true), entry('Arial', 'Regular', 400), entry('Slab', 'Thin', 100), entry('Impact', 'Regular', 400)];

/** Stands in for reading a font: 'Slab' is one file that holds weights 100 to 700. */
const read = (e: FontEntry) => {
  const font = (weight: number): object => ({
    weight,
    axes: e.family === 'Slab' ? [{ tag: 'wght', min: 100, default: 100, max: 700 }] : [],
    withAxes: (s: { wght: number }) => font(s.wght),
  });
  return Promise.resolve(font(e.family === 'Slab' ? 400 : e.weight) as FontFace);
};

describe('font list', () => {
  it('shows each family once, by its plainest style', () => {
    expect(families(FONTS).map((f) => `${f.family} ${f.style}`)).toEqual(['Arial Regular', 'Impact Regular', 'Slab Thin']);
  });

  it('keeps the style when the family changes, if it has it', () => {
    expect(pickStyle(FONTS, 'Arial', 'Bold')).toEqual({ family: 'Arial', style: 'Bold' });
    expect(pickStyle(FONTS, 'Impact', 'Bold')).toEqual({ family: 'Impact', style: 'Regular' });
  });

  it('opens a font by name and lists its styles light to heavy', async () => {
    const got = (await openFont(FONTS, { family: 'arial', style: 'Bold' }, read))!;
    expect(got.font.weight).toBe(700);
    expect(got.styles).toEqual(['Regular', 'Italic', 'Bold']);
  });

  it('offers every weight a variable font holds, and opens the one named', async () => {
    const thin = (await openFont(FONTS, { family: 'Slab', style: 'Thin' }, read))!;
    expect(thin.font.weight).toBe(100);
    expect(thin.styles).toEqual(['Thin', 'Extra Light', 'Light', 'Regular', 'Medium', 'Semi Bold', 'Bold']);
    expect((await openFont(FONTS, { family: 'Slab', style: 'Semi Bold' }, read))!.font.weight).toBe(600);
  });

  it('says when a font or style is not there', async () => {
    expect(await openFont(FONTS, { family: 'Gone', style: 'Regular' }, read)).toBeNull();
    expect(await openFont(FONTS, { family: 'Impact', style: 'Bold' }, read)).toBeNull();
    expect(await openFont(FONTS, { family: 'Slab', style: 'Black' }, read)).toBeNull();
  });
});
