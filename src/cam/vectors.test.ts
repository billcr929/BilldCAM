// Cutting straight from the drawing: stock and toolpaths, nothing built.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applyCommand } from '../core/commands';
import type { ToolpathSpec } from '../core/camCommands';
import { createDocument, type BilldDocument } from '../core/model';
import { findLoops } from '../core/regions';
import { exportGcode } from './export';
import { planCam } from './plan';
import { stockUnfinished } from './stock';
import { IN, centredStock, coasterSketch, rectCommand, run } from './testJobs';

const stock = centredStock(5 * IN, { thickness: { kind: 'custom', t: 0.5 * IN } });
const cut = (name: string, op: ToolpathSpec['op'], shapes: string[], cutDepth: number, tabs = 0) =>
  ({ type: 'addToolpath', toolpath: { name, op, toolId: 'em250', direction: 'climb', tabs, enabled: true, shapes, cutDepth } }) as const;

describe('from vectors, with nothing built', () => {
  it('writes the same G-code as the coaster built in 3D', () => {
    const { doc: sketch, outer, inner } = coasterSketch();
    const doc = run(sketch, { type: 'setStock', stock }, cut('Pocket1', 'pocket', [inner], 0.2 * IN), cut('Extrude1 outline', 'profileOutside', [outer], 0.5 * IN, 4));
    const files = exportGcode(doc, planCam(doc), 'coaster', 'perBit');
    if (typeof files === 'string') throw new Error(files);
    expect(files).toHaveLength(1);
    expect(files[0]!.text).toBe(readFileSync('src/cam/golden/coaster-inch.tap', 'utf8'));
  });

  /** Two 40 mm squares, `gap` mm apart, each cut out by its own toolpath. */
  const pair = (gap: number): BilldDocument => {
    let doc = run(createDocument('mm'), rectCommand(-40 - gap / 2, -20, -gap / 2, 20), rectCommand(gap / 2, -20, 40 + gap / 2, 20), { type: 'setStock', stock });
    findLoops(doc, true).forEach((l, i) => (doc = run(doc, cut(`Part ${i + 1}`, 'profileOutside', [l.key], 0.5 * IN))));
    return doc;
  };
  it('refuses to cut a part out through the one next to it', () => {
    expect(planCam(pair(5)).rows.map((r) => r.error)).toEqual(Array(2).fill('The bit would cut into the part next to it'));
    expect(planCam(pair(7)).rows.map((r) => r.error)).toEqual([null, null]);
  });
  it('counts material to leave on the sides, which moves the bit closer', () => {
    const doc = pair(7);
    const leaving = (mm: number) => planCam(run(doc, { type: 'updateToolpath', id: doc.toolpaths[0]!.id, patch: { leaveSides: mm } })).rows.map((r) => r.error);
    expect(leaving(2)).toEqual(['The bit would cut into the part next to it', null]);
    expect(leaving(-0.5)).toEqual([null, null]);
  });
  it('a raised shape inside a cut-out board is not a neighbour', () => {
    const { doc: sketch, outer, inner } = coasterSketch();
    const doc = run(sketch, { type: 'setStock', stock }, cut('Raised', 'profileOutside', [inner], 0.1 * IN), cut('Board', 'profileOutside', [outer], 0.5 * IN));
    expect(planCam(doc).rows.map((r) => r.error)).toEqual([null, null]);
  });
});

describe('stock sizes not entered yet', () => {
  const doc = createDocument();
  const noSize = { ...stock, size: { kind: 'box', minX: 0, minY: 0, maxX: NaN, maxY: NaN } } as const;
  const noThickness = { ...stock, thickness: { kind: 'custom', t: NaN } } as const;
  it('never get into a job', () => {
    expect(stockUnfinished(stock)).toBe(false);
    for (const s of [noSize, noThickness]) {
      expect(stockUnfinished(s)).toBe(true);
      expect(applyCommand(doc, { type: 'setStock', stock: s }).ok).toBe(false);
    }
  });
});
