import { describe, expect, it } from 'vitest';
import { applyCommand, type Command } from './commands';
import { createDocument, type BilldDocument } from './model';
import { closedPath, offsetPath, offsetSelection } from './offset';
import { findLoops, findRegions, regionArea } from './regions';

function run(doc: BilldDocument, ...cmds: Command[]): BilldDocument {
  for (const cmd of cmds) {
    const r = applyCommand(doc, cmd);
    if (!r.ok) throw new Error(r.error);
    doc = r.doc;
  }
  return doc;
}
const rect = (x0: number, y0: number, x1: number, y1: number): Command => ({
  type: 'addCurves',
  points: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }],
  curves: [0, 1, 2, 3].map((i) => ({ kind: 'line' as const, a: i, b: (i + 1) % 4 })),
});

/** Offset the whole sketch and return the doc with the result added. */
function offsetAll(doc: BilldDocument, d: number, corners: 'round' | 'sharp' = 'round'): BilldDocument | string {
  const cmd = offsetSelection(doc, Object.keys(doc.sketch.curves), findLoops(doc), d, corners);
  if (typeof cmd === 'string') return cmd;
  return run(doc, cmd);
}
const areas = (doc: BilldDocument) => findLoops(doc).map((l) => l.area).sort((a, b) => a - b);

describe('offset', () => {
  it('circle in and out, sharing the centre', () => {
    const doc = run(createDocument(), { type: 'addCurves', points: [{ x: 0, y: 0 }], curves: [{ kind: 'circle', center: 0, r: 50.8 }] });
    const inner = offsetAll(doc, -9.525) as BilldDocument;
    const circles = Object.values(inner.sketch.curves);
    expect(circles[1]).toMatchObject({ kind: 'circle', r: 41.275, center: (circles[0] as { center: string }).center });
    expect(offsetAll(doc, -60)).toBe('Offset is too big for this shape');
  });

  it('rectangle outward with round corners', () => {
    const doc = offsetAll(run(createDocument(), rect(0, 0, 100, 50)), 10) as BilldDocument;
    const kinds = Object.values(doc.sketch.curves).map((c) => c.kind);
    expect(kinds.filter((k) => k === 'arc')).toHaveLength(4);
    // 100x50 plus a 10 band with round corners: 120*70 - (4 - π)*100.
    expect(areas(doc)[1]).toBeCloseTo(120 * 70 - (4 - Math.PI) * 100, 0);
  });

  it('rectangle outward with sharp corners, and inward', () => {
    const base = run(createDocument(), rect(0, 0, 100, 50));
    const sharp = offsetAll(base, 10, 'sharp') as BilldDocument;
    expect(areas(sharp)[1]).toBeCloseTo(120 * 70, 6);
    const inner = offsetAll(base, -10) as BilldDocument;
    expect(areas(inner)[0]).toBeCloseTo(80 * 30, 6);
    expect(offsetAll(base, -25)).toBe('Offset is too big for this shape');
  });

  it('the result makes a ring area with the original', () => {
    const doc = offsetAll(run(createDocument(), rect(0, 0, 100, 50)), -10) as BilldDocument;
    const ring = findRegions(findLoops(doc)).find((r) => r.holes.length === 1)!;
    expect(regionArea(ring)).toBeCloseTo(5000 - 2400, 6);
  });

  it('L shape: inside corner trims, outside corners round', () => {
    // An L: 0,0 -> 60,0 -> 60,20 -> 20,20 -> 20,60 -> 0,60
    const pts = [[0, 0], [60, 0], [60, 20], [20, 20], [20, 60], [0, 60]].map(([x, y]) => ({ x: x!, y: y! }));
    const doc = run(createDocument(), {
      type: 'addCurves',
      points: pts,
      curves: pts.map((_, i) => ({ kind: 'line' as const, a: i, b: (i + 1) % pts.length })),
    });
    const out = offsetAll(doc, 5, 'sharp') as BilldDocument;
    expect(areas(out)[1]).toBeCloseTo(70 * 30 + 30 * 40 - 0, 6); // L of 70x70 arms 30 wide = 2100 + 1200
    const inn = offsetAll(doc, -5, 'sharp') as BilldDocument;
    expect(areas(inn)[0]).toBeCloseTo(50 * 10 + 10 * 40, 6);
  });

  it('a shape with arcs: a slot (stadium) offset stays arc-true', () => {
    // Two half circles r=10 joined by lines, centres at (0,0) and (50,0).
    const doc = run(createDocument(), {
      type: 'addCurves',
      points: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 0, y: -10 }, { x: 50, y: -10 }, { x: 50, y: 10 }, { x: 0, y: 10 }],
      curves: [
        { kind: 'line', a: 2, b: 3 },
        { kind: 'arc', center: 1, start: 3, end: 4 },
        { kind: 'line', a: 4, b: 5 },
        { kind: 'arc', center: 0, start: 5, end: 2 },
      ],
    });
    const out = offsetAll(doc, 5) as BilldDocument;
    const big = areas(out)[1]!;
    expect(big).toBeCloseTo(50 * 30 + Math.PI * 15 * 15, 0);
    const inn = offsetAll(doc, -5) as BilldDocument;
    expect(areas(inn)[0]).toBeCloseTo(50 * 10 + Math.PI * 25, 0);
    expect(offsetAll(doc, -10)).toBe('Offset is too big for this shape');
  });

  it('finds a closed path in either direction', () => {
    const doc = run(createDocument(), rect(0, 0, 10, 10));
    const path = closedPath(doc, ['C9', 'C7', 'C6', 'C8'])!;
    expect(path).toHaveLength(4);
    expect(closedPath(doc, ['C6', 'C7'])).toBeNull();
    expect(offsetPath(path, 0, 'round')).toBe('Distance must not be zero');
  });

  it('refuses open chains', () => {
    const doc = run(createDocument(), { type: 'addCurves', points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], curves: [{ kind: 'line', a: 0, b: 1 }] });
    expect(offsetAll(doc, 2)).toBe('Offset needs closed shapes');
  });
});
