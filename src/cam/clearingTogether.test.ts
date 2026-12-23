// Clearing a V-carve with an end mill, together with several sheets and stock
// setups, two-sided stock, patterns and variables.
import { describe, expect, it } from 'vitest';
import type { Command } from '../core/commands';
import { openBoard } from '../core/boardCommands';
import { parseDocument, serializeDocument } from '../core/file';
import { createDocument, type BilldDocument, type Stock } from '../core/model';
import { shapeAt } from '../nest/testJobs';
import { splitCommand } from './boards';
import { planCam } from './plan';
import { IN, centredStock, rectCommand, run } from './testJobs';

const stock = (over: Partial<Stock> = {}): Stock =>
  centredStock(1, { size: { kind: 'box', minX: 0, minY: 0, maxX: 12 * IN, maxY: 8 * IN }, thickness: { kind: 'custom', t: 0.75 * IN }, xyZero: { kind: 'anchor', fx: 0, fy: 0 }, ...over });
const carve = (shapes: string[], over = {}): Command => ({
  type: 'addToolpath',
  toolpath: { name: 'Carve', op: 'vcarve', toolId: 'vb60', direction: 'climb', tabs: 0, enabled: true, shapes, cutDepth: 0.1 * IN, ...over },
});
const carveOf = (doc: BilldDocument) => doc.toolpaths.find((t) => t.op === 'vcarve')!;
const clearOf = (doc: BilldDocument) => doc.toolpaths.find((t) => t.clears)!;
const cleared = (doc: BilldDocument) => run(doc, { type: 'setClearing', id: carveOf(doc).id, toolId: 'em250' });
const rows = (doc: BilldDocument) => planCam(doc).rows.map((r) => [r.error, r.elsewhere ?? false, r.moves.length > 0]);
const good = [null, false, true];
/** A square carved with its floor cleared, on 12" x 8" stock. */
function job(over: Partial<Stock> = {}, spec = {}): BilldDocument {
  const doc = run(createDocument('in'), rectCommand(2 * IN, 2 * IN, 5 * IN, 5 * IN), { type: 'setStock', stock: stock(over) });
  return cleared(run(doc, carve([shapeAt(doc, 3 * IN, 3 * IN)], spec)));
}
const extent = (doc: BilldDocument, k = 0) => {
  const cut = planCam(doc).rows[k]!.moves.filter((m) => m.kind !== 'rapid');
  return [Math.min(...cut.map((m) => m.x)) / IN, Math.max(...cut.map((m) => m.x)) / IN];
};

describe('clearing a V-carve', () => {
  it('follows variables in both toolpaths', () => {
    let doc = run(job(), { type: 'addVariable', name: 'deep', text: '0.1' }, { type: 'addVariable', name: 'over', text: '40', kind: 'number' } as Command);
    doc = run(doc, { type: 'updateToolpath', id: carveOf(doc).id, patch: { cutDepth: undefined, cutDepthExpr: 'deep' } }, { type: 'updateToolpath', id: clearOf(doc).id, patch: { stepdown: 0.05 * IN, exprs: { stepdown: 'deep / 2' } } });
    expect(rows(doc)).toEqual([good, good]);
    const v = doc.variables.find((x) => x.name === 'deep')!;
    const deeper = run(doc, { type: 'updateVariable', id: v.id, text: '0.2' });
    const [clear, vbit] = planCam(deeper).rows;
    expect(clear!.depth).toBeCloseTo(0.2 * IN, 6);
    expect(vbit!.depth).toBeCloseTo(0.2 * IN, 6);
    expect(clear!.cut!.stepdown).toBeCloseTo(0.1 * IN, 6);
    expect(parseDocument(serializeDocument(deeper))).toEqual(deeper);
  });

  it('cuts the face its V-carve cuts', () => {
    const doc = job({ twoSided: { turn: 'leftRight', first: 'top' } }, { side: 'bottom' });
    expect(doc.toolpaths.map((t) => t.side)).toEqual(['bottom', 'bottom']);
    expect(rows(doc)).toEqual([good, good]);
    // Turned over, the square lies from 7 to 10 inches.
    const [a, b] = extent(doc);
    expect(a).toBeGreaterThan(7);
    expect(b).toBeLessThan(10);
    const top = run(doc, { type: 'updateToolpath', id: carveOf(doc).id, patch: { side: undefined } });
    expect(top.toolpaths.map((t) => t.side)).toEqual([undefined, undefined]);
    expect(rows(top)).toEqual([good, good]);
    expect(extent(top)[1]).toBeLessThan(5);
  });

  it('stops for the pins and the stock’s edge like its V-carve', () => {
    const pins = { diameter: 6.35, near: 1 * IN, far: 2 * IN, into: 6 };
    let doc = run(createDocument('in'), rectCommand(5 * IN, 0.5 * IN, 7 * IN, 4 * IN), { type: 'setStock', stock: stock({ twoSided: { turn: 'leftRight', first: 'top', pins } }) });
    doc = cleared(run(doc, carve([shapeAt(doc, 6 * IN, 3 * IN)])));
    expect(planCam(doc).rows.map((r) => r.error)).toEqual(['Carve: The bit would hit a pin', 'The bit would hit a pin']);
    const off = run(job(), { type: 'setStock', stock: stock({ size: { kind: 'box', minX: 6 * IN, minY: 0, maxX: 18 * IN, maxY: 8 * IN } }) });
    expect(planCam(off).rows.map((r) => r.error)).toEqual(['Carve: It’s outside the stock', 'It’s outside the stock']);
  });

  it('is on the sheets its V-carve is on, and goes along when they become stock of their own', () => {
    let doc = run(job(), rectCommand(16 * IN, 2 * IN, 19 * IN, 5 * IN));
    doc = { ...doc, sheets: { count: 2, pitch: 14 * IN, active: 0, box: { minX: 0, minY: 0, maxX: 12 * IN, maxY: 8 * IN } } };
    const only = { ...doc, sheets: { ...doc.sheets!, active: 1 } };
    expect(rows(only)).toEqual([[null, true, false], [null, true, false]]);
    const both = run(doc, { type: 'updateToolpath', id: carveOf(doc).id, patch: { shapes: [shapeAt(doc, 3 * IN, 3 * IN), shapeAt(doc, 17 * IN, 3 * IN)] } });
    expect(rows(both)).toEqual([good, good]);
    const cmd = splitCommand(both);
    if (typeof cmd === 'string') throw new Error(cmd);
    const split = run(both, cmd);
    for (const b of split.boards!) {
      const on = openBoard(split, b.id);
      expect(on.toolpaths).toHaveLength(2);
      expect(clearOf(on).clears).toBe(carveOf(on).id);
      expect(rows(on)).toEqual([good, good]);
    }
    const second = openBoard(split, split.boards![1]!.id);
    expect(extent(second)[0]).toBeGreaterThan(16);
    expect(parseDocument(serializeDocument(split))).toEqual(split);
  });

  it('clears a pattern’s copies too', () => {
    const doc = job();
    const ids = shapeAt(doc, 3 * IN, 3 * IN).split(',');
    const many = run(doc, { type: 'addPattern', ids, layout: { kind: 'grid', cols: 2, rows: 1, dx: 4 * IN, dy: 0, angle: 0 } } as Command);
    expect(rows(many)).toEqual([good, good]);
    expect(extent(many)[1]).toBeGreaterThan(8);
  });
});
