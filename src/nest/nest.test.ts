import { describe, expect, it } from 'vitest';
import { applyCommand } from '../core/commands';
import { parseDocument, serializeDocument } from '../core/file';
import type { BilldDocument } from '../core/model';
import { distToSegment, type Vec } from '../core/geometry';
import { pointInPolygon } from '../core/regions';
import { buildModel, topView } from '../core/solid';
import { areaMm2 } from '../cam/clip';
import { exportGcode, exportSheets, postJob, simPrograms } from '../cam/export';
import { planCam } from '../cam/plan';
import { camModel } from '../cam/recognize';
import { modelOnSheet } from '../cam/sheets';
import { createGrid, simulate } from '../cam/sim';
import type { StockBox } from '../cam/stock';
import { IN, centredStock, rectCommand, run } from '../cam/testJobs';
import { findParts, nestInput } from './parts';
import { cabinet, nested, settings, shapeAt } from './testJobs';

const accept = (doc: BilldDocument) => run(doc, { type: 'acceptToolpaths', toolpaths: planCam(doc).proposals.map((p) => p.spec) });
const volume = (doc: BilldDocument) => buildModel(doc).slabs.reduce((v, s) => v + areaMm2(s.paths as never) * (s.z1 - s.z0), 0);

/**
 * Cut one sheet from its written G-code and compare every spot with the model:
 * nothing of a part cut away, and every edge cut free down to the tabs.
 */
function cutSheet(doc: BilldDocument, k: number, cell = 0.6) {
  const on = run(doc, { type: 'setActiveSheet', index: k });
  const plan = planCam(on);
  const stock = plan.stock as StockBox;
  const job = postJob(on, plan, 'test');
  if (typeof job === 'string') throw new Error(`Sheet ${k + 1}: ${job}`);
  const grid = createGrid(stock, stock.bottom, stock.top, cell);
  const err = simulate(grid, simPrograms(job), stock.zero);
  if (typeof err === 'string') throw new Error(err);
  const levels = topView(modelOnSheet(on, camModel(on), stock));
  const boxed = levels.flatMap((l) => l.shapes.map((s) => ({ z: l.z, s, minX: Math.min(...s.outer.map((p) => p[0])), maxX: Math.max(...s.outer.map((p) => p[0])), minY: Math.min(...s.outer.map((p) => p[1])), maxY: Math.max(...s.outer.map((p) => p[1])) })));
  let gouged = 0;
  let parted = 0;
  let model = 0;
  for (let j = 0; j < grid.ny; j++)
    for (let i = 0; i < grid.nx; i++) {
      const [x, y] = [grid.x0 + i * cell, grid.y0 + j * cell];
      const h = grid.h[j * grid.nx + i]!;
      const hit = boxed.find((b) => x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY && pointInPolygon([x, y], b.s.outer) && !b.s.holes.some((q) => pointInPolygon([x, y], q)));
      if (hit) model++;
      // Curves are cut as short lines, a few thousandths of a mm off at most.
      if (hit && h < hit.z - 0.02 && ![hit.s.outer, ...hit.s.holes].some((q) => nearEdge([x, y], q))) gouged++;
      if (!hit && h < stock.bottom + 0.02) parted++;
    }
  return { gouged, parted, model, plan, stock };
}

const nearEdge = (p: Vec, poly: readonly Vec[]) => poly.some((a, i) => distToSegment(p, a, poly[(i + 1) % poly.length]!) < 0.01);

describe('finding parts', () => {
  it('takes each outer shape with everything drawn on it', () => {
    const { parts, rest } = findParts(cabinet(), new Set());
    expect(rest).toEqual([]);
    expect(parts.map((p) => [p.step, Math.round(p.width / IN), Math.round(p.height / IN), p.curveIds.length])).toEqual([
      ['Extrude1', 4, 4, 1],
      ['Extrude1', 10, 6, 10],
      ['Extrude1', 7, 7, 6],
    ]);
  });

  it('leaves out a rectangle drawn around the parts to show the sheet', () => {
    const doc = run(cabinet(), rectCommand(-5 * IN, -5 * IN, 91 * IN, 43 * IN));
    expect(findParts(doc, new Set()).parts).toHaveLength(3);
  });

  it('nests only picked parts and keeps the others in place', () => {
    const doc = cabinet();
    const disc = shapeAt(doc, 15 * IN, 3 * IN);
    const { parts, rest } = findParts(doc, new Set([disc]));
    expect(parts.map((p) => p.key)).toEqual([disc]);
    expect(rest).toHaveLength(2);
    const after = nested(doc, [6], settings(30, 20), new Set([disc]));
    for (const p of rest) for (const id of p.curveIds) expect(after.sketch.curves[id]).toEqual(doc.sketch.curves[id]);
  });

  it('keeps shapes that touch apart, and shapes joined by one step together', () => {
    const two = run(cabinet(), rectCommand(40 * IN, 0, 45 * IN, 5 * IN), rectCommand(45 * IN, 0, 50 * IN, 5 * IN));
    expect(findParts(two, new Set()).parts).toHaveLength(5);
    const joined = run(two, { type: 'addStep', kind: 'extrude', profiles: [41, 46].map((x) => ({ kind: 'shape' as const, key: shapeAt(two, x * IN, IN) })), start: { kind: 'sketch' }, go: { kind: 'distance', d: 0.5 * IN } });
    expect(findParts(joined, new Set()).parts).toHaveLength(4);
  });
});

describe('putting a layout into the job', () => {
  it('copies build the same part again: the model is exactly that many times bigger', () => {
    const doc = cabinet();
    const one = volume(doc);
    const after = nested(doc, [3, 3, 3], settings(48, 24));
    expect(volume(after) / one).toBeCloseTo(3, 3);
    expect(buildModel(after).steps.every((s) => s.error === null)).toBe(true);
    expect(after.steps[0]!.profiles).toHaveLength(9);
    expect(after.steps[2]!.profiles).toHaveLength(6);
  });

  it('is one undo step that saves and opens again', () => {
    const after = nested(cabinet(), [3, 3, 3], settings(18, 12));
    expect(after.sheets!.count).toBeGreaterThan(1);
    expect(parseDocument(serializeDocument(after))).toEqual(after);
    expect(() => parseDocument(serializeDocument({ ...after, sheets: { ...after.sheets!, active: 9 } }))).toThrow('Sheets are damaged');
  });

  it('takes parts apart that were drawn corner to corner, without bending either', () => {
    const base = run(cabinet(), rectCommand(40 * IN, 0, 45 * IN, 5 * IN), rectCommand(45 * IN, 5 * IN, 50 * IN, 9 * IN));
    const after = nested(base, [1, 1, 1, 1, 1], settings(48, 24));
    const size = (d: BilldDocument) => findParts(d, new Set()).parts.map((p) => [p.width, p.height].map((v) => v.toFixed(4)).sort().join('x')).sort();
    expect(size(after)).toEqual(size(base));
  });

  it('makes the sheet the stock, and leaves a zero picked on a part where it was', () => {
    const doc = cabinet();
    const p = Object.values(doc.sketch.points).find((q) => q.x === 0 && q.y === 0)!;
    const d2 = run(doc, { type: 'setStock', stock: centredStock(60 * IN, { xyZero: { kind: 'point', pointId: p.id } }) });
    const after = nested(d2, [1, 1, 1], settings(48, 24));
    expect(after.stock!.size).toEqual({ kind: 'box', minX: 0, minY: 0, maxX: 48 * IN, maxY: 24 * IN });
    expect(after.stock!.xyZero).toEqual({ kind: 'xy', x: 0, y: 0 });
  });

  it('refuses locked layers, flips and stretches', () => {
    const doc = cabinet();
    const sheets = { count: 1, pitch: 2000, active: 0, box: { minX: 0, minY: 0, maxX: 1000, maxY: 1000 } };
    const id = Object.keys(doc.sketch.curves)[0]!;
    const go = (d: BilldDocument, m: readonly [number, number, number, number, number, number]) => {
      const r = applyCommand(d, { type: 'applyNest', sheets, moves: [{ ids: [id], m, copy: false }] });
      return r.ok ? null : r.error;
    };
    expect(go(doc, [-1, 0, 0, 1, 0, 0])).toBe('Parts can only be turned and moved');
    expect(go(doc, [2, 0, 0, 2, 0, 0])).toBe('Parts can only be turned and moved');
    expect(go(run(doc, { type: 'setLayerLocked', id: 'L1', locked: true }), [1, 0, 0, 1, 5, 5])).toBe('Layer 1 is locked');
    expect(go(doc, [1, 0, 0, 1, 5, 5])).toBeNull();
  });
});

describe('cutting nested sheets', () => {
  it('one toolpath per feature cuts every copy on every sheet, and no part is touched', { timeout: 60000 }, () => {
    const doc = accept(nested(cabinet(), [4, 5, 4], settings(24, 18)));
    expect(doc.sheets!.count).toBeGreaterThan(1);
    // The dado, the holes and the outlines: three rows for 13 parts.
    expect(doc.toolpaths.map((t) => t.op)).toEqual(['pocket', 'profileInside', 'profileOutside']);
    let area = 0;
    for (let k = 0; k < doc.sheets!.count; k++) {
      const r = cutSheet(doc, k);
      expect(r.gouged, `sheet ${k + 1}`).toBe(0);
      expect(r.parted).toBeGreaterThan(1000);
      area += r.model * 0.36;
    }
    // Every part is on some sheet, none on two.
    const footprint = areaMm2(buildModel(doc).slabs[0]!.paths as never);
    expect(area / footprint).toBeCloseTo(1, 2);
  });

  it('keeps toolpaths accepted before nesting, holes included', { timeout: 60000 }, () => {
    const before = accept(cabinet());
    expect(before.toolpaths).toHaveLength(4);
    const doc = nested(before, [2, 2, 2], settings(48, 24));
    // Two hole rows become the one that cuts them all.
    expect(doc.toolpaths).toHaveLength(3);
    const plan = planCam(doc);
    expect(plan.rows.map((r) => r.error)).toEqual([null, null, null]);
    expect(plan.proposals).toEqual([]);
    expect(cutSheet(doc, 0).gouged).toBe(0);
  });

  it('follows picked-shape toolpaths onto the copies', () => {
    const base = cabinet();
    const key = shapeAt(base, 15 * IN, 3 * IN);
    const picked = run(base, { type: 'addToolpath', toolpath: { name: 'Disc', op: 'profileOutside', toolId: 'em250', direction: 'climb', tabs: 2, enabled: true, shapes: [key], cutDepth: 0.5 * IN } });
    const doc = nested(picked, [5, 1, 1], settings(24, 18));
    expect(doc.toolpaths[0]!.shapes).toHaveLength(5);
    expect(planCam(doc).rows[0]!.error).toBeNull();
  });

  it('shows a toolpath with nothing on this sheet as idle, not broken', () => {
    // One side panel (with the dado) and enough discs to need more sheets.
    const doc = accept(nested(cabinet(), [12, 1, 1], settings(18, 12)));
    const n = doc.sheets!.count;
    const last = planCam(run(doc, { type: 'setActiveSheet', index: n - 1 }));
    const dado = last.rows.find((r) => r.spec.op === 'pocket')!;
    expect([dado.elsewhere, dado.error, dado.moves]).toEqual([true, null, []]);
    const files = exportSheets(doc, 'job', 'single');
    expect(typeof files === 'string' ? files : files.map((f) => f.name)).toEqual(Array.from({ length: n }, (_, k) => `job-sheet-${k + 1}.tap`));
  });

  it('writes the same G-code for a sheet whatever sheet is showing, zeroed on its own corner', () => {
    const doc = accept(nested(cabinet(), [4, 5, 4], settings(24, 18)));
    const files = exportSheets(doc, 'job', 'single');
    if (typeof files === 'string') throw new Error(files);
    expect(exportSheets(run(doc, { type: 'setActiveSheet', index: 1 }), 'job', 'single')).toEqual(files);
    for (const f of files) {
      const xs = [...f.text.matchAll(/X(-?[\d.]+)/g)].map((m) => Number(m[1]));
      const c = doc.stock!.xyZero.kind === 'anchor' ? 12 : 0;
      expect(Math.min(...xs)).toBeGreaterThan(-c);
      expect(Math.max(...xs)).toBeLessThan(24 - c);
    }
  });

  it('stops saving when any sheet can’t be cut', () => {
    const doc = accept(nested(cabinet(), [4, 5, 4], settings(24, 18, { gap: 0.1 * IN })));
    expect(exportSheets(doc, 'job', 'single')).toMatch(/^Sheet \d: Extrude1 outline: The bit doesn’t fit between the parts$/);
  });

  it('cuts a job with no sheets as before', () => {
    const doc = accept(cabinet());
    expect(exportSheets(doc, 'job', 'perBit')).toEqual(exportGcode(doc, planCam(doc), 'job', 'perBit'));
  });

  it('won’t let the stock grow over the next sheet', () => {
    const doc = nested(cabinet(), [4, 5, 4], settings(24, 18));
    const r = applyCommand(doc, { type: 'setStock', stock: { ...doc.stock!, size: { kind: 'box', minX: 0, minY: 0, maxX: 40 * IN, maxY: 18 * IN } } });
    expect(r.ok ? null : r.error).toBe('The sheets would overlap. Nest the parts again.');
  });

  it('won’t nest some parts onto a new sheet size while others hold the old one', () => {
    const doc = nested(cabinet(), [4, 5, 4], settings(24, 18));
    const found = findParts(doc, new Set([findParts(doc, new Set()).parts[0]!.curveIds[0]!]));
    expect(nestInput(doc, found, [1], settings(30, 18))).toBe('The sheet size changed. Nest every part.');
    expect(typeof nestInput(doc, found, [1], settings(24, 18))).toBe('object');
  });
});
