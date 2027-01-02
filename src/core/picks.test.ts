import { describe, expect, it } from 'vitest';
import { applyCommand } from './commands';
import { createDocument, type BilldDocument, type OpKind } from './model';
import { AREA, toolpathShapes } from './picks';
import { findLoops, findRegions } from './regions';

/** Circles around 0,0 (or x), biggest first; returns their curve ids in order. */
function circles(...at: [r: number, x?: number][]): { doc: BilldDocument; ids: string[] } {
  let doc = createDocument();
  const ids: string[] = [];
  for (const [r, x = 0] of at) {
    const before = new Set(Object.keys(doc.sketch.curves));
    const res = applyCommand(doc, { type: 'addCurves', points: [{ x, y: 0 }], curves: [{ kind: 'circle', center: 0, r }] });
    if (!res.ok) throw new Error(res.error);
    doc = res.doc;
    ids.push(Object.keys(doc.sketch.curves).find((k) => !before.has(k))!);
  }
  return { doc, ids };
}
const shapes = (doc: BilldDocument, sel: string[], op: OpKind) => {
  const loops = findLoops(doc, true);
  return toolpathShapes(new Set(sel), loops, findRegions(loops), op).sort();
};

describe('toolpathShapes', () => {
  const { doc, ids } = circles([50], [30], [10], [5, 200]);
  const [big, mid, small, apart] = ids as [string, string, string, string];

  it('takes picked outlines as they are', () => {
    expect(shapes(doc, [mid], 'pocket')).toEqual([mid]);
    expect(shapes(doc, [big, mid], 'pocket')).toEqual([big, mid].sort());
  });
  it('a picked area pockets only that area: its holes stay standing', () => {
    expect(shapes(doc, [AREA + big], 'pocket')).toEqual([big, mid].sort());
  });
  it('a ring and the area inside it pocket as one', () => {
    expect(shapes(doc, [AREA + mid, AREA + small], 'pocket')).toEqual([mid]);
  });
  it('an area picked together with its own outline is still that area', () => {
    expect(shapes(doc, [AREA + big, big], 'pocket')).toEqual([big, mid].sort());
  });
  it('profiles follow an area’s outer edge', () => {
    expect(shapes(doc, [AREA + big], 'profileOutside')).toEqual([big]);
    expect(shapes(doc, [AREA + mid], 'profileInside')).toEqual([mid]);
  });
  it('an outside profile leaves out shapes inside another', () => {
    expect(shapes(doc, [big, mid, small, apart], 'profileOutside')).toEqual([big, apart].sort());
  });
  it('a V-carve takes what is inside a picked shape, but only the area when an area is picked', () => {
    expect(shapes(doc, [big], 'vcarve')).toEqual([big, mid, small].sort());
    expect(shapes(doc, [AREA + big], 'vcarve')).toEqual([big, mid].sort());
  });
  it('gives nothing when no closed shape is picked', () => {
    expect(shapes(doc, [], 'pocket')).toEqual([]);
  });
});
