// Jobs the CAM tests cut. Kept apart from the tests so the golden G-code
// script and the browser tests build exactly the same jobs.

import { applyCommand, type Command } from '../core/commands';
import { createDocument, type BilldDocument, type Material, type Stock } from '../core/model';
import { MATERIALS } from './materials';

export const IN = 25.4;

export function run(doc: BilldDocument, ...cmds: Command[]): BilldDocument {
  for (const cmd of cmds) {
    const r = applyCommand(doc, cmd);
    if (!r.ok) throw new Error(r.error);
    doc = r.doc;
  }
  return doc;
}

/**
 * Hard maple with numbers typed in, as a user would in stock setup (BilldCAM
 * ships none). The same numbers as the test discs Bill cut.
 */
export const HARD_MAPLE: Material = {
  ...MATERIALS.find((m) => m.id === 'hard-maple')!,
  cuts: [
    { toolId: 'em250', rpm: 18000, feed: 60 * IN, plunge: 20 * IN, stepdown: 0.125 * IN, stepover: 0.4 },
    { toolId: 'em125', rpm: 18000, feed: 40 * IN, plunge: 12 * IN, stepdown: 0.0625 * IN, stepover: 0.4 },
  ],
};

/** The test-disc stock: 5" x 5" centred on the sketch origin, zero at the centre and the top. */
export function centredStock(size: number, over: Partial<Stock> = {}): Stock {
  return {
    size: { kind: 'box', minX: -size / 2, minY: -size / 2, maxX: size / 2, maxY: size / 2 },
    thickness: { kind: 'model' },
    modelAt: 'top',
    zZero: 'top',
    xyZero: { kind: 'anchor', fx: 0.5, fy: 0.5 },
    safeZ: 0.2 * IN,
    material: HARD_MAPLE,
    ...over,
  };
}

/** A 4" circle and its 3/8" inside offset, centred on the origin. */
export function coasterSketch(): { doc: BilldDocument; outer: string; inner: string } {
  const doc = run(
    createDocument('in'),
    { type: 'addCurves', points: [{ x: 0, y: 0 }], curves: [{ kind: 'circle', center: 0, r: 2 * IN }] },
    { type: 'addCurves', points: [{ x: 0, y: 0 }], curves: [{ kind: 'circle', center: 0, r: 1.625 * IN }] },
  );
  const [outer, inner] = Object.keys(doc.sketch.curves) as [string, string];
  return { doc, outer, inner };
}

/** The coaster without text, built from faces: extrude 0.5", pocket 0.2" from the top. */
export function coasterWayA(): BilldDocument {
  const { doc, outer, inner } = coasterSketch();
  return run(
    doc,
    { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: outer }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 0.5 * IN } },
    { type: 'addStep', kind: 'cut', profiles: [{ kind: 'shape', key: inner }], start: { kind: 'top' }, go: { kind: 'distance', d: 0.2 * IN } },
  );
}

/** The same coaster built by heights: a 0.3" disc with the ring extruded 0.2" more. */
export function coasterWayB(): BilldDocument {
  const { doc, outer, inner } = coasterSketch();
  return run(
    doc,
    { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: outer }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 0.3 * IN } },
    { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'area', key: outer, holes: [inner] }], start: { kind: 'top' }, go: { kind: 'distance', d: 0.2 * IN } },
  );
}

/** Rectangle points, counter-clockwise from the front left. */
export function rectCommand(x0: number, y0: number, x1: number, y1: number): Command {
  return {
    type: 'addCurves',
    points: [
      { x: x0, y: y0 },
      { x: x1, y: y0 },
      { x: x1, y: y1 },
      { x: x0, y: y1 },
    ],
    curves: [
      { kind: 'line', a: 0, b: 1 },
      { kind: 'line', a: 1, b: 2 },
      { kind: 'line', a: 2, b: 3 },
      { kind: 'line', a: 3, b: 0 },
    ],
  };
}
