// Made-up cabinet jobs for the nesting tests: plain and curved parts with
// pockets and holes, a few of each, stock already set up.

import type { BilldDocument } from '../core/model';
import { createDocument } from '../core/model';
import { findLoops, pointInPolygon } from '../core/regions';
import { IN, centredStock, rectCommand, run } from '../cam/testJobs';
import { findParts, nestCommand, nestInput, type NestSettings } from './parts';
import { checkLayout, nest } from './engine';
import { planCam } from '../cam/plan';
import { rekeyHoles } from '../cam/sheets';

/** The key of the smallest closed shape around a point. */
export function shapeAt(doc: BilldDocument, x: number, y: number): string {
  const l = findLoops(doc, true).filter((q) => pointInPolygon([x, y], q.polygon)).sort((a, b) => a.area - b.area)[0];
  if (!l) throw new Error('No shape there');
  return l.key;
}

/** A side panel with a dado and two holes, a disc, and an L bracket; all 1/2" thick. Drawn apart, in the first quadrant. */
export function cabinet(): BilldDocument {
  let doc = run(
    createDocument('in'),
    rectCommand(0, 0, 10 * IN, 6 * IN),
    rectCommand(1 * IN, 2 * IN, 9 * IN, 3 * IN),
    { type: 'addCurves', points: [{ x: 2 * IN, y: 5 * IN }], curves: [{ kind: 'circle', center: 0, r: 0.5 * IN }] },
    { type: 'addCurves', points: [{ x: 8 * IN, y: 5 * IN }], curves: [{ kind: 'circle', center: 0, r: 0.5 * IN }] },
    { type: 'addCurves', points: [{ x: 15 * IN, y: 3 * IN }], curves: [{ kind: 'circle', center: 0, r: 2 * IN }] },
    {
      type: 'addCurves',
      points: [[20, 0], [27, 0], [27, 2], [22, 2], [22, 7], [20, 7]].map(([x, y]) => ({ x: x! * IN, y: y! * IN })),
      curves: [0, 1, 2, 3, 4, 5].map((i) => ({ kind: 'line' as const, a: i, b: (i + 1) % 6 })),
    },
  );
  const shape = (x: number, y: number) => ({ kind: 'shape' as const, key: shapeAt(doc, x * IN, y * IN) });
  doc = run(
    doc,
    { type: 'addStep', kind: 'extrude', profiles: [shape(0.5, 0.5), shape(15, 3), shape(21, 1)], start: { kind: 'sketch' }, go: { kind: 'distance', d: 0.5 * IN } },
    { type: 'addStep', kind: 'cut', profiles: [shape(5, 2.5)], start: { kind: 'top' }, go: { kind: 'distance', d: 0.25 * IN } },
    { type: 'addStep', kind: 'cut', profiles: [shape(2, 5), shape(8, 5)], start: { kind: 'top' }, go: { kind: 'through' } },
    { type: 'setStock', stock: centredStock(60 * IN) },
  );
  return doc;
}

export const settings = (w: number, l: number, over: Partial<NestSettings> = {}): NestSettings => ({
  box: { minX: 0, minY: 0, maxX: w * IN, maxY: l * IN },
  gap: 0.375 * IN,
  edge: 0.5 * IN,
  angles: [0, 90, 180, 270],
  ...over,
});

/** Nest a job as the panel does: search, check the layout, put it in the job. */
export function nested(doc: BilldDocument, qty: readonly number[], s: NestSettings, picked: ReadonlySet<string> = new Set(), tries = 40): BilldDocument {
  const found = findParts(doc, picked);
  const input = nestInput(doc, found, qty, s);
  if (typeof input === 'string') throw new Error(input);
  const r = nest(input, () => tries-- <= 0);
  const bad = checkLayout(input, r);
  if (bad) throw new Error(bad);
  if (r.unplaced.length) throw new Error('Not every part fits');
  return run(doc, nestCommand(doc, found, r, s.box, rekeyHoles(planCam(doc), doc.toolpaths)));
}
