import { DOMParser } from 'linkedom';
import { beforeAll, describe, expect, it } from 'vitest';
import { applyCommand } from '../core/commands';
import { createDocument, type BilldDocument } from '../core/model';
import { findLoops } from '../core/regions';
import { sketchBounds } from '../core/sketchQuery';
import { openShapeCount } from '../core/nodes';
import { importCommand, importedMessage } from './importFile';

beforeAll(() => {
  // The app runs in a browser; tests need a stand-in for its SVG reader.
  if (!globalThis.DOMParser) (globalThis as Record<string, unknown>).DOMParser = DOMParser;
});

function load(text: string, name: string): BilldDocument {
  const out = importCommand(text, name);
  if (typeof out === 'string') throw new Error(out);
  const r = applyCommand(createDocument(), out.cmd);
  if (!r.ok) throw new Error(r.error);
  return r.doc;
}
const kinds = (doc: BilldDocument) => Object.values(doc.sketch.curves).map((c) => c.kind).sort();

describe('SVG import', () => {
  it('a rectangle sized in inches, the right way up, on its own layer', () => {
    const doc = load('<svg xmlns="http://www.w3.org/2000/svg" width="2in" height="1in" viewBox="0 0 200 100"><rect x="0" y="50" width="100" height="50"/></svg>', 'plate.svg');
    expect(doc.layers[0]).toMatchObject({ name: 'plate.svg' });
    expect(doc.activeLayerId).toBe(doc.layers[0]!.id);
    expect(kinds(doc)).toEqual(['line', 'line', 'line', 'line']);
    const loops = findLoops(doc);
    expect(loops).toHaveLength(1);
    expect(loops[0]!.area).toBeCloseTo(25.4 * 12.7, 3);
    const b = sketchBounds(doc)!;
    expect(b.minY).toBeCloseTo(0, 9);
  });

  it('circles stay circles; paths with curves and arcs close into areas', () => {
    const doc = load(
      '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">' +
        '<circle cx="20" cy="20" r="10"/>' +
        '<path d="M 50 50 L 90 50 A 20 20 0 0 1 50 50 Z"/>' +
        '<path d="M 10 80 C 10 60, 40 60, 40 80 Z"/>' +
        '</svg>',
      'mixed.svg',
    );
    const k = kinds(doc);
    expect(k).toContain('circle');
    expect(k.filter((x) => x === 'arc').length + k.filter((x) => x === 'bezier').length).toBeGreaterThanOrEqual(2);
    expect(findLoops(doc)).toHaveLength(3);
    const circle = Object.values(doc.sketch.curves).find((c) => c.kind === 'circle')!;
    expect(circle.kind === 'circle' && circle.r).toBeCloseTo(10, 6);
  });

  const svg = (attrs: string, body: string) => `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${body}</svg>`;
  const size = (doc: BilldDocument) => {
    const b = sketchBounds(doc)!;
    return [b.maxX - b.minX, b.maxY - b.minY].map((v) => Number((v / 25.4).toFixed(4)));
  };

  it.each([
    ['width="8.50in" height="11.00in" viewBox="0 0 612 792"', 1 / 72],
    ['width="612pt" height="792pt" viewBox="0 0 612 792"', 1 / 72],
    ['width="100px" height="100px"', 1 / 96],
    ['viewBox="0 0 24 24"', 1 / 96],
    ['width="200" height="200" viewBox="0 0 100 100"', 2 / 96],
    ['width="10cm" height="10cm" viewBox="0 0 100 100"', 1 / 25.4],
  ])('reads the size of a file with %s', (attrs, inchesPerUnit) => {
    const doc = load(svg(attrs, '<rect x="5" y="5" width="72" height="36"/>'), 'a.svg');
    expect(size(doc)).toEqual([72, 36].map((v) => Number((v * inchesPerUnit).toFixed(4))));
    const b = sketchBounds(doc)!;
    expect(b.minX).toBeCloseTo(0, 9);
    expect(b.minY).toBeCloseTo(0, 9);
  });

  it('puts the corner of the curves, not of their handles, on X0 Y0', () => {
    const b = sketchBounds(load(svg('viewBox="0 0 99 99"', '<path d="M50 50C-20 20 -20 80 50 90Z"/>'), 'a.svg'))!;
    expect(b.minX).toBeCloseTo(0, 2);
    expect(b.minY).toBeCloseTo(0, 2);
  });

  it('leaves out what the file hides', () => {
    const doc = load(
      svg(
        'viewBox="0 0 24 24"',
        '<style>.guide{display:none} .cls-1,.cls-2{fill:none} .cls-2{stroke:#000}</style>' +
          '<path fill="none" d="M0 0h24v24H0z"/><rect class="guide" width="5" height="5"/><rect class="cls-1" width="6" height="6"/>' +
          '<defs><circle r="3"/></defs><g visibility="hidden"><circle r="2"/></g><path class="cls-2" d="M1 1L9 1L9 9"/>',
      ),
      'icon.svg',
    );
    // Only the stroked path, and it stays open because it has no fill.
    expect(kinds(doc)).toEqual(['line', 'line']);
    expect(openShapeCount(doc, Object.keys(doc.sketch.curves))).toBe(1);
  });

  it('keeps everything when nothing in the file is painted', () => {
    expect(kinds(load(svg('viewBox="0 0 9 9"', '<rect fill="none" width="5" height="5"/>'), 'a.svg'))).toHaveLength(4);
  });

  it('reads packed arc flags, clones, skews and squashed circles', () => {
    const packed = load(svg('viewBox="0 0 24 24"', '<path d="M4 12a8 8 0 1116 0 8 8 0 01-16 0z"/>'), 'a.svg');
    expect(size(packed)).toEqual([16 / 96, 16 / 96].map((v) => Number(v.toFixed(4))));
    const clones = load(svg('viewBox="0 0 99 99"', '<defs><rect id="r" width="4" height="4"/></defs><use href="#r"/><use href="#r" x="20" y="10"/>'), 'a.svg');
    expect(findLoops(clones)).toHaveLength(2);
    expect(size(clones)).toEqual([0.25, Number((14 / 96).toFixed(4))]);
    const oval = load(svg('viewBox="0 0 99 99"', '<circle r="12" transform="scale(2 1)"/>'), 'a.svg');
    expect(size(oval)[0]).toBeCloseTo(0.5, 3);
    expect(size(oval)[1]).toBeCloseTo(0.25, 3);
    expect(size(load(svg('viewBox="0 0 99 99"', '<rect width="12" height="12" transform="skewX(45)"/>'), 'a.svg'))).toEqual([0.25, 0.125]);
  });

  it('closes rounding gaps, and drops crumbs and doubled lines', () => {
    const doc = load(
      svg(
        'width="100mm" height="100mm" viewBox="0 0 100 100" fill="none" stroke="red"',
        '<path d="M0 0L10 0"/><path d="M10.0002 0L10 10"/><path d="M10 10L0 10L0.0001 0.0001"/>' + // three strokes that nearly touch
          '<path d="M20 0L30 0L30 10L20 0.00001Z"/>' + // closing line of almost no length
          '<rect x="40" width="5" height="5"/><rect x="40" width="5" height="5"/>',
      ),
      'a.svg',
    );
    expect(kinds(doc)).toHaveLength(4 + 3 + 4);
    expect(findLoops(doc)).toHaveLength(3);
  });

  it('never joins artwork to what is already drawn', () => {
    const base = load(svg('viewBox="0 0 9 9"', '<rect width="5" height="5"/>'), 'a.svg');
    const out = importCommand(svg('viewBox="0 0 9 9"', '<rect width="3" height="3"/>'), 'b.svg');
    if (typeof out === 'string') throw new Error(out);
    const r = applyCommand(base, out.cmd);
    expect(Object.keys(r.doc.sketch.points)).toHaveLength(8);
  });

  it('says what needs a look', () => {
    const out = importCommand(svg('viewBox="0 0 9 9"', '<path fill="none" stroke="red" d="M0 0L5 0L5 5"/>'), 'a.svg');
    if (typeof out === 'string') throw new Error(out);
    const doc = applyCommand(createDocument(), out.cmd).doc;
    expect(importedMessage(out, doc, Object.keys(doc.sketch.curves))).toBe('Imported 1 shape from a.svg. 1 open. No units in the file: check the size.');
  });

  it('refuses other files and empty drawings with a plain message', () => {
    expect(importCommand('hello', 'notes.txt')).toBe('Only SVG and DXF files can be imported');
    expect(importCommand('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'empty.svg')).toBe('Nothing to import in empty.svg');
  });
});

describe('DXF import', () => {
  const dxf = (units: number, entities: string) =>
    ['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', String(units), '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES', entities, '0', 'ENDSEC', '0', 'EOF'].join('\n');
  const line = (x1: number, y1: number, x2: number, y2: number) => ['0', 'LINE', '8', '0', '10', x1, '20', y1, '11', x2, '21', y2].join('\n');

  it('lines in inches join into a closed triangle in mm', () => {
    const doc = load(dxf(1, [line(0, 0, 4, 0), line(4, 0, 0, 3), line(0, 3, 0, 0)].join('\n')), 'tri.dxf');
    expect(kinds(doc)).toEqual(['line', 'line', 'line']);
    expect(Object.keys(doc.sketch.points)).toHaveLength(3);
    expect(findLoops(doc)[0]!.area).toBeCloseTo(6 * 25.4 * 25.4, 3);
  });

  it('circles and arcs in mm', () => {
    const circle = ['0', 'CIRCLE', '8', '0', '10', '50', '20', '50', '40', '25'].join('\n');
    const arc = ['0', 'ARC', '8', '0', '10', '0', '20', '0', '40', '10', '50', '0', '51', '90'].join('\n');
    const doc = load(dxf(4, [circle, arc].join('\n')), 'parts.dxf');
    expect(kinds(doc)).toEqual(['arc', 'circle']);
    const c = Object.values(doc.sketch.curves).find((x) => x.kind === 'circle')!;
    expect(c.kind === 'circle' && c.r).toBeCloseTo(25, 9);
  });

  /** One entity in mm: its type, then code, value, code, value... */
  const entity = (type: string, ...pairs: (string | number)[]) => ['0', type, '8', '0', ...pairs].join('\n');
  const box = (doc: BilldDocument) => {
    const b = sketchBounds(doc)!;
    return [b.minX, b.minY, b.maxX, b.maxY].map((v) => Number(v.toFixed(2)) + 0);
  };
  const oneOf = (...entities: string[]) => load(dxf(4, entities.join('\n')), 'a.dxf');

  it('the right way up, where the file has it', () => {
    const doc = oneOf(line(10, 20, 40, 20), line(40, 20, 40, 60), entity('ARC', 10, 0, 20, 100, 40, 5, 50, 0, 51, 90));
    expect(box(doc)).toEqual([0, 20, 40, 105]);
    const arc = Object.values(doc.sketch.curves).find((c) => c.kind === 'arc')!;
    expect(arc.kind === 'arc' && [doc.sketch.points[arc.start]!.x, doc.sketch.points[arc.end]!.y]).toEqual([5, 105]);
    // A half circle bulging to the right of a line going up.
    expect(box(oneOf(entity('LWPOLYLINE', 90, 2, 70, 0, 10, 0, 20, 0, 42, 1, 10, 0, 20, 10)))).toEqual([0, 0, 5, 10]);
  });

  it('ellipses, whole and in part', () => {
    const whole = oneOf(entity('ELLIPSE', 10, 50, 20, 20, 11, 0, 21, 30, 40, 0.5, 41, 0, 42, 6.283185307179586));
    expect(box(whole)).toEqual([35, -10, 65, 50]);
    expect(findLoops(whole)[0]!.area).toBeCloseTo(Math.PI * 30 * 15, 0);
    const part = entity('ELLIPSE', 10, 0, 20, 0, 11, 20, 21, 0, 40, 0.5, 41, 0, 42, Math.PI / 2);
    expect(box(oneOf(part))).toEqual([0, 0, 20, 10]);
    expect(box(oneOf(part + '\n230\n-1'))).toEqual([0, -10, 20, 0]);
  });

  it('splines as smooth curves, not short lines', () => {
    const spline = entity('SPLINE', 70, 8, 71, 3, ...[0, 0, 0, 0, 1, 1, 1, 1].flatMap((k) => [40, k]), 10, 0, 20, 0, 10, 0, 20, 80, 10, 100, 20, 80, 10, 100, 20, 0);
    const doc = oneOf(spline, line(100, 0, 0, 0));
    expect(kinds(doc)).toEqual(['bezier', 'line']);
    expect(box(doc)).toEqual([0, 0, 100, 60]);
    expect(findLoops(doc)).toHaveLength(1);
    // A quarter circle by weights.
    const w = Math.SQRT1_2;
    const round = oneOf(entity('SPLINE', 70, 4, 71, 2, ...[0, 0, 0, 1, 1, 1].flatMap((k) => [40, k]), 41, 1, 41, w, 41, 1, 10, 50, 20, 0, 10, 50, 20, 50, 10, 0, 20, 50));
    for (const p of Object.values(round.sketch.curves).flatMap((c) => (c.kind === 'bezier' ? [round.sketch.points[c.a]!, round.sketch.points[c.b]!] : []))) expect(Math.hypot(p.x, p.y)).toBeCloseTo(50, 3);
    // Only the points it goes through.
    expect(kinds(oneOf(entity('SPLINE', 70, 0, 71, 3, 11, 0, 21, 0, 11, 5, 21, 5, 11, 9, 21, 0)))).toEqual(['line', 'line']);
  });

  it('parts mirrored in the drawing program', () => {
    const back = [230, -1] as const;
    expect(box(oneOf(entity('CIRCLE', 10, 50, 20, 20, 40, 5, ...back)))).toEqual([-55, 15, -45, 25]);
    expect(box(oneOf(entity('ARC', 10, 0, 20, 0, 40, 10, 50, 0, 51, 90, ...back)))).toEqual([-10, 0, 0, 10]);
    expect(box(oneOf(entity('LWPOLYLINE', 90, 2, 70, 0, 10, 0, 20, 0, 42, 1, 10, 0, 20, 10, ...back)))).toEqual([-5, 0, 0, 10]);
  });

  const withBlock = (inside: string, insert: string) =>
    load(['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC', '0', 'SECTION', '2', 'BLOCKS', '0', 'BLOCK', '2', 'B', '10', '0', '20', '0', inside, '0', 'ENDBLK', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES', insert, '0', 'ENDSEC', '0', 'EOF'].join('\n'), 'a.dxf');

  it('blocks stretched one way, and in rows and columns', () => {
    const circle = entity('CIRCLE', 10, 0, 20, 0, 40, 10);
    const oval = withBlock(circle, entity('INSERT', 2, 'B', 10, 100, 20, 0, 41, 2, 42, 1));
    expect(box(oval)).toEqual([80, -10, 120, 10]);
    expect(findLoops(oval)[0]!.area).toBeCloseTo(Math.PI * 20 * 10, 0);
    const half = entity('ARC', 10, 0, 20, 0, 40, 10, 50, 0, 51, 180);
    expect(box(withBlock(half, entity('INSERT', 2, 'B', 10, 0, 20, 0, 41, 1, 42, 3)))).toEqual([-10, 0, 10, 30]);
    expect(box(withBlock(half, entity('INSERT', 2, 'B', 10, 0, 20, 0, 41, 1, 42, -3)))).toEqual([-10, -30, 10, 0]);
    const grid = withBlock(circle, entity('INSERT', 2, 'B', 10, 0, 20, 0, 70, 3, 71, 2, 44, 30, 45, 40));
    expect(kinds(grid)).toEqual(Array(6).fill('circle'));
    expect(box(grid)).toEqual([-10, -10, 70, 50]);
  });

  it('stops at a small file that asks for endless copies', () => {
    const many = entity('INSERT', 2, 'B', 10, 0, 20, 0, 70, 30000, 71, 30000, 44, 1, 45, 1);
    expect(() => withBlock(entity('CIRCLE', 10, 0, 20, 0, 40, 1), many)).toThrow('The drawing has too many shapes.');
    expect(() => withBlock([entity('CIRCLE', 10, 0, 20, 0, 40, 1), ...Array(20).fill(entity('INSERT', 2, 'B', 10, 1, 20, 0))].join('\n'), entity('INSERT', 2, 'B', 10, 0, 20, 0))).toThrow('The drawing has too many shapes.');
  });

  it('keeps two circles that touch where they start', () => {
    expect(kinds(oneOf(entity('CIRCLE', 10, 0, 20, 0, 40, 10), entity('CIRCLE', 10, 5, 20, 0, 40, 5), entity('CIRCLE', 10, 5, 20, 0, 40, 5)))).toEqual(['circle', 'circle']);
  });

  it('says what it left out, and when the file has no units', () => {
    const out = importCommand(dxf(0, [line(0, 0, 5, 0), entity('TEXT', 1, 'Lid'), entity('HATCH', 2, 'SOLID')].join('\n')), 'a.dxf');
    expect(typeof out !== 'string' && out.notes).toEqual(['No units in the file: read as mm. Check the size.', 'Left out: text, hatch.']);
  });
});
