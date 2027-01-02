// Nesting parts that are repeated by a pattern, or that have one drawn on them.
import { describe, expect, it } from 'vitest';
import { applyCommand } from '../core/commands';
import { parseDocument, serializeDocument } from '../core/file';
import { createDocument, type BilldDocument } from '../core/model';
import { findLoops } from '../core/regions';
import { buildModel } from '../core/solid';
import { areaMm2 } from '../cam/clip';
import { postJob } from '../cam/export';
import { planCam } from '../cam/plan';
import { IN, centredStock, rectCommand, run } from '../cam/testJobs';
import { nested, settings, shapeAt } from './testJobs';

const volume = (doc: BilldDocument) => buildModel(doc).slabs.reduce((v, s) => v + areaMm2(s.paths as never) * (s.z1 - s.z0), 0);
const accept = (doc: BilldDocument) => run(doc, { type: 'acceptToolpaths', toolpaths: planCam(doc).proposals.map((p) => p.spec) });
const extrude = (doc: BilldDocument, x: number, y: number) =>
  run(doc, { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: shapeAt(doc, x * IN, y * IN) }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 0.5 * IN } });
const allSheetsPost = (doc: BilldDocument) => {
  for (let i = 0; i < doc.sheets!.count; i++) {
    const on = run(doc, { type: 'setActiveSheet', index: i });
    const plan = planCam(on);
    expect(plan.rows.map((r) => r.error).filter(Boolean)).toEqual([]);
    expect(typeof postJob(on, plan, 'test')).toBe('object');
  }
};

/** Three 6 x 4 parts in a row, made by a pattern. */
function rowOfParts(): BilldDocument {
  let doc = run(createDocument('in'), rectCommand(0, 0, 6 * IN, 4 * IN));
  doc = run(doc, { type: 'addPattern', ids: Object.keys(doc.sketch.curves), layout: { kind: 'grid', cols: 3, rows: 1, dx: 8 * IN, dy: 0, angle: 0 } });
  return run(extrude(doc, 1, 1), { type: 'setStock', stock: centredStock(60 * IN) });
}

/** One 10 x 6 part with a row of four holes made by a pattern. */
function partWithHoles(): BilldDocument {
  let doc = run(createDocument('in'), rectCommand(0, 0, 10 * IN, 6 * IN), { type: 'addCurves', points: [{ x: 2 * IN, y: 3 * IN }], curves: [{ kind: 'circle', center: 0, r: 0.5 * IN }] });
  const hole = Object.values(doc.sketch.curves).find((c) => c.kind === 'circle')!.id;
  doc = run(doc, { type: 'addPattern', ids: [hole], layout: { kind: 'grid', cols: 4, rows: 1, dx: 2 * IN, dy: 0, angle: 0 } });
  doc = extrude(doc, 0.5, 0.5);
  return run(
    doc,
    { type: 'addStep', kind: 'cut', profiles: [{ kind: 'shape', key: shapeAt(doc, 2 * IN, 3 * IN) }], start: { kind: 'top' }, go: { kind: 'through' } },
    { type: 'setStock', stock: centredStock(60 * IN) },
  );
}

describe('nesting with patterns', () => {
  it('parts made by a pattern go where the nest puts them and stay there', () => {
    const doc = rowOfParts();
    const after = nested(doc, [1, 1, 1], settings(7, 15));
    expect(after.patterns).toEqual([]);
    expect(volume(after)).toBeCloseTo(volume(doc), 0);
    const p = Object.values(after.sketch.points);
    expect(Math.max(...p.map((q) => q.y))).toBeGreaterThan(12 * IN);
    // Any later edit works the patterns out again; the layout must not move.
    const later = run(after, rectCommand(40 * IN, 40 * IN, 41 * IN, 41 * IN));
    for (const [id, q] of Object.entries(after.sketch.points)) expect(later.sketch.points[id]).toEqual(q);
    allSheetsPost(accept(after));
  });

  it('a pattern inside one part moves and turns with it and can still be edited', () => {
    const doc = accept(partWithHoles());
    const after = nested(doc, [1], settings(8, 12));
    expect(after.patterns).toHaveLength(1);
    expect(volume(after)).toBeCloseTo(volume(doc), 0);
    allSheetsPost(after);
    const fewer = run(after, { type: 'updatePattern', id: after.patterns[0]!.id, layout: { ...after.patterns[0]!.layout, cols: 3 } as never });
    expect(findLoops(fewer, true)).toHaveLength(4);
    expect(volume(fewer)).toBeGreaterThan(volume(after));
    expect(volume(run(fewer, { type: 'updatePattern', id: after.patterns[0]!.id, layout: after.patterns[0]!.layout }))).toBeCloseTo(volume(after), 0);
  });

  it('extra copies of a part with a pattern keep every hole, on every sheet', () => {
    const doc = accept(partWithHoles());
    const after = nested(doc, [4], settings(12, 14));
    expect(findLoops(after, true)).toHaveLength(20);
    expect(volume(after)).toBeCloseTo(4 * volume(doc), 0);
    expect(after.sheets!.count).toBe(2);
    allSheetsPost(after);
    const back = parseDocument(serializeDocument(after));
    expect(back).toEqual(after);
    expect(applyCommand(after, { type: 'setActiveSheet', index: 1 }).ok).toBe(true);
  });
});
