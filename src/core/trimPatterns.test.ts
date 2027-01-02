// Areas between crossing lines, and trimming, on drawings with patterns,
// nested parts, node edits and more than one stock.
import { describe, expect, it } from 'vitest';
import { applyCommand, type Command } from './commands';
import { findAreas, loopTable, splitLoops } from './areas';
import { keyCurves, mapKey } from './keys';
import type { BilldDocument, Profile } from './model';
import { createDocument } from './model';
import { AREA, toolpathShapes } from './picks';
import { findLoops, pointInPolygon } from './regions';
import { buildModel } from './solid';
import { areaMm2 } from '../cam/clip';
import { planCam } from '../cam/plan';
import { IN, centredStock, rectCommand, run } from '../cam/testJobs';
import { nested, settings } from '../nest/testJobs';

const circle = (x: number, y: number, r: number): Command => ({ type: 'addCurves', points: [{ x: x * IN, y: y * IN }], curves: [{ kind: 'circle', center: 0, r: r * IN }] });
const rect = (x0: number, y0: number, x1: number, y1: number) => rectCommand(x0 * IN, y0 * IN, x1 * IN, y1 * IN);
/** The smallest area at a place, split where lines cross. */
const areaAt = (doc: BilldDocument, x: number, y: number) =>
  splitLoops(doc, true).filter((l) => pointInPolygon([x * IN, y * IN], l.polygon)).sort((a, b) => a.area - b.area)[0]!;
const volume = (doc: BilldDocument) => {
  const m = buildModel(doc);
  expect(m.steps.map((s) => s.error).filter(Boolean)).toEqual([]);
  return m.slabs.reduce((v, s) => v + areaMm2(s.paths as never) * (s.z1 - s.z0), 0);
};
const extrude = (doc: BilldDocument, ...keys: string[]) =>
  run(doc, { type: 'addStep', kind: 'extrude', profiles: keys.map((key): Profile => ({ kind: 'area', key, holes: [] })), start: { kind: 'sketch' }, go: { kind: 'distance', d: 0.5 * IN } });
const row = (doc: BilldDocument, cols: number, dx: number) =>
  run(doc, { type: 'addPattern', ids: Object.keys(doc.sketch.curves), layout: { kind: 'grid', cols, rows: 1, dx: dx * IN, dy: 0, angle: 0 } });

/** A square with a circle over its right side. */
const crossed = () => run(createDocument('in'), rect(0, 0, 4, 4), circle(4, 2, 1));

describe('names of areas', () => {
  it('reads and renames curves, crossings and copies', () => {
    const key = 'C1,C5[C2+|C9~A1.2~3],C9~A1.2[|C5-]';
    expect(keyCurves(key)).toEqual(['C1', 'C5', 'C2', 'C9~A1.2']);
    expect(mapKey(key, (id) => `${id}~A3.1`)).toBe('C1~A3.1,C5~A3.1[C2~A3.1+|C9~A1.2~A3.1~3],C9~A1.2~A3.1[|C5~A3.1-]');
    expect(mapKey(key, (id) => (id === 'C2' ? undefined : id))).toBeNull();
  });
});

describe('areas between crossing lines, repeated', () => {
  it('a step on one covers every copy, whatever the layout', () => {
    const doc = crossed();
    const key = areaAt(doc, 1, 1).key;
    const one = volume(extrude(doc, key));
    expect(volume(extrude(row(doc, 3, 8), key))).toBeCloseTo(3 * one, 0);
    const ring = run(doc, { type: 'addPattern', ids: Object.keys(doc.sketch.curves), layout: { kind: 'circle', count: 5, x: 20 * IN, y: 0, sweep: 360, turn: true } });
    const all = extrude(ring, key);
    expect(volume(all) / one).toBeCloseTo(5, 2);
    // Taking the pattern apart leaves the same model.
    expect(volume(run(all, { type: 'deletePattern', id: all.patterns[0]!.id, keep: true }))).toBeCloseTo(volume(all), 0);
  });

  it('a toolpath can start from one', () => {
    let doc = crossed();
    const regions = findAreas(doc);
    const key = areaAt(doc, 4.5, 2).key;
    for (const op of ['pocket', 'vcarve', 'profileOutside', 'profileInside'] as const) expect(toolpathShapes(new Set([AREA + key]), findLoops(doc, true), regions, op)).toEqual([key]);
    doc = run(doc, { type: 'setStock', stock: centredStock(20 * IN, { thickness: { kind: 'custom', t: 0.75 * IN } }) });
    const tool = doc.stock!.material.tools[0]!.id;
    doc = run(doc, { type: 'addToolpath', toolpath: { name: 'p', op: 'pocket', toolId: tool, direction: 'climb', tabs: 0, enabled: true, shapes: [key], startDepth: 0, cutDepth: 3 } });
    expect(planCam(doc).rows[0]).toMatchObject({ error: null });
  });

  it('nests with every copy cut the same', () => {
    let doc = crossed();
    doc = extrude(doc, areaAt(doc, 1, 1).key, areaAt(doc, 3.5, 2).key, areaAt(doc, 4.5, 2).key);
    const one = volume(doc);
    expect(volume(nested(doc, [3], settings(24, 12)))).toBeCloseTo(3 * one, 0);
  });

  it('stays picked when nodes are added to its lines', () => {
    let doc = crossed();
    doc = extrude(doc, areaAt(doc, 1, 1).key);
    const was = volume(doc);
    const right = Object.values(doc.sketch.curves).find((c) => c.kind === 'line' && [c.a, c.b].every((p) => doc.sketch.points[p]!.x > 3 * IN))!.id;
    doc = run(doc, { type: 'insertNodes', at: [{ curveId: right, t: 0.1 }] });
    expect(volume(doc)).toBeCloseTo(was, 1);
    // And in a pattern.
    doc = row(doc, 2, 8);
    const lower = Object.values(doc.sketch.curves).find((c) => c.kind === 'line' && c.id !== right && !c.id.includes('~') && [c.a, c.b].every((p) => Math.abs(doc.sketch.points[p]!.x - 4 * IN) < 1e-6))!.id;
    doc = run(doc, { type: 'insertNodes', at: [{ curveId: lower, t: 0.05 }] });
    expect(volume(doc)).toBeCloseTo(2 * was, 0);
  });
});

describe('trimming a pattern', () => {
  it('trims the original for every copy, both pieces staying repeated', () => {
    let doc = row(crossed(), 3, 8);
    const side = Object.values(doc.sketch.curves).find((c) => c.kind === 'line' && !c.id.includes('~') && [c.a, c.b].every((p) => Math.abs(doc.sketch.points[p]!.x - 4 * IN) < 1e-6))!.id;
    const ring = Object.values(doc.sketch.curves).find((c) => c.kind === 'circle' && !c.id.includes('~'))!.id;
    // Away with the square's side inside the circle, and the half circle inside the square: one outline is left.
    doc = run(doc, { type: 'trimCurve', id: side, x: 4 * IN, y: 2 * IN }, { type: 'trimCurve', id: ring, x: 3 * IN, y: 2 * IN });
    expect(doc.patterns[0]!.sources).toHaveLength(6);
    const loops = findLoops(doc, true);
    expect(loops).toHaveLength(3);
    for (const l of loops) expect(l.area / (IN * IN)).toBeCloseTo(16 + Math.PI / 2, 2);
    expect(loopTable(doc).get(loops[0]!.key)).toBeDefined();
  });

  it('refuses a copy, and lets an original go whole', () => {
    let doc = row(crossed(), 2, 8);
    const copy = Object.values(doc.sketch.curves).find((c) => c.kind === 'circle' && c.id.includes('~'))!.id;
    const r = applyCommand(doc, { type: 'trimCurve', id: copy, x: 13 * IN, y: 2 * IN });
    expect(r.ok ? '' : r.error).toBe('Part of Pattern1; edit the original');
    doc = row(run(createDocument('in'), circle(0, 0, 1)), 2, 8);
    doc = run(doc, { type: 'trimCurve', id: doc.patterns[0]!.sources[0]!, x: IN, y: 0 });
    expect(Object.keys(doc.sketch.curves)).toEqual([]);
    expect(doc.patterns).toEqual([]);
  });
});
