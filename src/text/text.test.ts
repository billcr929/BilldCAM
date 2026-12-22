import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { applyCommand } from '../core/commands';
import type { Vec } from '../core/geometry';
import { createDocument } from '../core/model';
import { findLoops } from '../core/regions';
import { loadTextEngine, openFonts, type FontFace } from './font';
import { contourArea, contourBounds, contourPoints, type Contour } from './outline';
import { placeText, sketchInput, textOutline, type TextOptions, type TextOutline } from './text';

const read = (file: string) => new Uint8Array(readFileSync(`node_modules/@expo-google-fonts/${file}`));
let pacifico: FontFace;
let vibes: FontFace;
let slab: FontFace;

beforeAll(async () => {
  await loadTextEngine();
  pacifico = openFonts(read('pacifico/400Regular/Pacifico_400Regular.ttf'))[0]!;
  vibes = openFonts(read('great-vibes/400Regular/GreatVibes_400Regular.ttf'))[0]!;
  slab = openFonts(read('roboto-slab/700Bold/RobotoSlab_700Bold.ttf'))[0]!;
});

function outline(font: FontFace, text: string, o: Partial<TextOptions> = {}): TextOutline {
  const r = textOutline(font, text, { height: 25.4, ...o });
  if (typeof r === 'string') throw new Error(r);
  return r;
}
const area = (t: TextOutline) => t.contours.reduce((s, c) => s + contourArea(c), 0);
const width = (t: TextOutline) => t.bounds.maxX - t.bounds.minX;

/** How many times the outlines go round a point. */
function winding(polys: readonly (readonly Vec[])[], [x, y]: Vec): number {
  let w = 0;
  for (const p of polys)
    p.forEach((b, i) => {
      const a = p[(i + p.length - 1) % p.length]!;
      if (a[1] <= y !== b[1] <= y && ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0] > x) w += b[1] > a[1] ? 1 : -1;
    });
  return w;
}

describe('font files', () => {
  it('reads names, weight and slant', () => {
    expect([slab.family, slab.style, slab.weight, slab.italic]).toEqual(['Roboto Slab', 'Bold', 700, false]);
  });

  it('says what is wrong with a file it cannot use', () => {
    expect(() => openFonts(new Uint8Array(4))).toThrow('Not a font file');
    expect(() => openFonts(new TextEncoder().encode('wOF2 and then some'))).toThrow('web font');
    expect(() => openFonts(read('pacifico/400Regular/Pacifico_400Regular.ttf').slice(0, 400))).toThrow('no outlines');
  });

  it('opens every font in a collection', () => {
    // Two copies of one font behind a collection header.
    const font = read('pacifico/400Regular/Pacifico_400Regular.ttf');
    const shift = 20;
    const data = new Uint8Array(shift + font.length);
    data.set(font, shift);
    const v = new DataView(data.buffer);
    [0x74746366, 0x00010000, 2, shift, shift].forEach((n, i) => v.setUint32(i * 4, n));
    const tables = v.getUint16(shift + 4);
    for (let i = 0; i < tables; i++) {
      const at = shift + 12 + i * 16 + 8;
      v.setUint32(at, v.getUint32(at) + shift);
    }
    const faces = openFonts(data);
    expect(faces.map((f) => f.family)).toEqual(['Pacifico', 'Pacifico']);
    expect(faces[1]!.capHeight).toBe(pacifico.capHeight);
    expect(openFonts(data, 1)).toHaveLength(1);
  });
});

describe('layout', () => {
  it('height is the height of a capital letter', () => {
    const { bounds } = outline(slab, 'H');
    expect(bounds.minY).toBeCloseTo(0, 6);
    expect(bounds.maxY).toBeCloseTo(25.4, 6);
  });

  it('twice the height is twice the size', () => {
    expect(area(outline(vibes, 'Shop', { height: 50.8 })) / area(outline(vibes, 'Shop'))).toBeCloseTo(4, 3);
  });

  it('kerns: V tucks under A', () => {
    const apart = width(outline(slab, 'AHV')) - width(outline(slab, 'H'));
    expect(width(outline(slab, 'AV'))).toBeLessThan(apart);
  });

  it('letter spacing goes between letters, not after the last', () => {
    const [plain, spaced] = [outline(slab, 'HHH'), outline(slab, 'HHH', { letterSpacing: 3 })];
    expect(width(spaced) - width(plain)).toBeCloseTo(6, 3);
  });

  it('stacks lines downward and lines them up', () => {
    const lines = outline(slab, 'H\nH', { lineSpacing: 1.5 });
    const step = (slab.lineHeight * 1.5 * 25.4) / slab.capHeight;
    expect(lines.bounds.minY).toBeCloseTo(-step, 2);

    const mid = (t: TextOutline) => (t.bounds.minX + t.bounds.maxX) / 2;
    // H is symmetric in this font, so its middle is the middle of the line.
    expect(mid(outline(slab, 'H', { align: 'center' }))).toBeCloseTo(0, 1);
    expect(mid(outline(slab, 'H   ', { align: 'center' }))).toBe(mid(outline(slab, 'H', { align: 'center' })));
    const right = outline(slab, 'H\nHHH', { align: 'right' });
    expect(right.bounds.maxX).toBeCloseTo(outline(slab, 'H', { align: 'right' }).bounds.maxX, 3);
  });

  it('puts any corner or the middle where asked, and turns about it', () => {
    const t = outline(slab, 'H');
    const middle = contourBounds(placeText(t, [100, 50], { fx: 0.5, fy: 0.5 }, 90))!;
    expect([middle.minX, middle.maxX]).toEqual([expect.closeTo(100 - 12.7, 3), expect.closeTo(100 + 12.7, 3)]);
    expect((middle.minY + middle.maxY) / 2).toBeCloseTo(50, 3);
    const corner = contourBounds(placeText(t, [100, 50], { fx: 0, fy: 0 }, 90))!;
    expect([corner.maxX, corner.minY]).toEqual([expect.closeTo(100, 3), expect.closeTo(50, 3)]);
  });

  it('gives outlines in reading order, the same at any size', () => {
    const lefts = (t: TextOutline) => t.contours.map((c) => contourBounds([c])!.minX);
    const word = lefts(outline(slab, 'SIGN'));
    expect(word).toEqual([...word].sort((a, b) => a - b));
    const big = lefts(outline(slab, 'i8:%\nB', { height: 254 }));
    lefts(outline(slab, 'i8:%\nB')).forEach((x, i) => expect(big[i]! / 10).toBeCloseTo(x, 1));
  });

  it('reports letters the font lacks, and draws the rest', () => {
    const t = outline(slab, 'A日B');
    expect(t.missing).toEqual(['日']);
    expect(t.contours).toHaveLength(outline(slab, 'AB').contours.length);
    expect(textOutline(slab, '日', { height: 10 })).toBe('The font has no 日');
  });

  it('refuses what it cannot make', () => {
    expect(textOutline(slab, ' \n ', { height: 10 })).toBe('No text');
    expect(textOutline(slab, 'A', { height: 0 })).toBe('Text height must be more than zero');
    expect(textOutline(slab, 'A', { height: 10, lineSpacing: 0 })).toBe('Line spacing must be more than zero');
    expect(textOutline(slab, 'A', { height: 10, letterSpacing: NaN })).toBe('Not a number');
  });
});

describe('clean outlines', () => {
  const samples = (): [string, TextOutline][] => [
    ['joined script', outline(pacifico, 'Welcome')],
    ['fine script', outline(vibes, 'Billd This & Co.', { height: 12 })],
    ['fine strokes', outline(vibes, 'minimum')],
    ['letters run together', outline(slab, 'SHOP 86%', { letterSpacing: -4 })],
    ['tiny', outline(pacifico, 'affix', { height: 2 })],
    ['huge', outline(pacifico, 'affix', { height: 600 })],
  ];

  it('joins the letters of a script font', () => {
    // One outer edge for the whole word: the holes are the eyes of e, o and so on.
    expect(outline(pacifico, 'mmm').contours.filter((c) => contourArea(c) > 0)).toHaveLength(1);
    expect(outline(slab, 'mmm').contours.filter((c) => contourArea(c) > 0)).toHaveLength(3);
  });

  it('never overlaps itself: every spot is inside once or not at all', () => {
    for (const [name, t] of samples()) {
      const size = t.bounds.maxY - t.bounds.minY;
      const polys = t.contours.map((c) => contourPoints(c, size / 20000));
      const seen = new Set<number>();
      for (let i = 0; i < 60; i++)
        for (let j = 0; j < 25; j++) {
          // Uneven steps, so no spot lands exactly on a straight edge.
          const p: Vec = [t.bounds.minX + (width(t) * (i + 0.4871)) / 60, t.bounds.minY + (size * (j + 0.5237)) / 25];
          seen.add(winding(polys, p));
        }
      expect([...seen].sort(), name).toEqual([0, 1]);
    }
  });

  it('closes every outline exactly', () => {
    for (const [name, t] of samples())
      for (const c of t.contours) c.forEach((s, i) => expect(s.b, name).toEqual(c[(i + 1) % c.length]!.a));
  });

  it('keeps the font curves: letters that overlap nothing keep their nodes', () => {
    const raw = slab.outline(slab.shape('o', { letterSpacing: 0, features: [] }).glyphs[0]!.id);
    const o = outline(slab, 'o').contours;
    expect(o.map((c: Contour) => c.length).sort()).toEqual(raw.map((c) => c.length).sort());
  });

  it('goes into the sketch as closed areas of the right size', () => {
    for (const [name, t] of samples()) {
      const r = applyCommand(createDocument(), { type: 'addCurves', ...sketchInput(t.contours) });
      if (!r.ok) throw new Error(`${name}: ${r.error}`);
      const loops = findLoops(r.doc);
      expect(loops.length, name).toBe(t.contours.length);
      const sizes = (list: number[]) => list.sort((a, b) => b - a);
      const want = sizes(t.contours.map((c) => Math.abs(contourArea(c))));
      sizes(loops.map((l) => l.area)).forEach((a, i) => expect(Math.abs(a - want[i]!) / want[i]!, name).toBeLessThan(0.02));
    }
  });
});
