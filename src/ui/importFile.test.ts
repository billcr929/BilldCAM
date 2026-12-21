import { DOMParser } from 'linkedom';
import { beforeAll, describe, expect, it } from 'vitest';
import { applyCommand } from '../core/commands';
import { createDocument, type BilldDocument } from '../core/model';
import { findLoops } from '../core/regions';
import { sketchBounds } from '../core/sketchQuery';
import { importCommand } from './importFile';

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
});
