// 3D carving together with variables, several stocks, two-sided stock, nested
// sheets, other machines and the simulator that puts both faces back together.
import { describe, expect, it } from 'vitest';
import { openBoard } from '../../core/boardCommands';
import type { Command } from '../../core/commands';
import type { ToolpathSpec } from '../../core/camCommands';
import { parseDocument, serializeDocument } from '../../core/file';
import { createDocument, type BilldDocument, type Stock } from '../../core/model';
import { unreadSettings } from '../../core/unread';
import { nested, settings, shapeAt } from '../../nest/testJobs';
import { MACHINES } from '../post';
import { moveBoardCommand, splitCommand } from '../boards';
import { exportBoards, exportGcode } from '../export';
import { planCam } from '../plan';
import { simulate } from '../sim';
import { simulateJob, simulateJobWith } from '../simulateJob';
import { HARD_MAPLE, IN, centredStock, rectCommand, run } from '../testJobs';
import { importedRelief } from './place';
import { carveNow, type Carver } from './plan';
import { dome } from './testMeshes';

const SIZES = { cutLength: 25, shank: 6.35, stickOut: 40, nut: 28 };
const material = { ...HARD_MAPLE, tools: HARD_MAPLE.tools.map((t) => (t.id === 'em250' || t.id === 'bn250' ? { ...t, ...SIZES } : t)) };
const stockAt = (x: number, over: Partial<Stock> = {}): Stock =>
  centredStock(1, { size: { kind: 'box', minX: x * IN, minY: 0, maxX: (x + 12) * IN, maxY: 8 * IN }, thickness: { kind: 'custom', t: 0.75 * IN }, xyZero: { kind: 'anchor', fx: 0, fy: 0 }, material, ...over });
const addDome = (x: number, y: number): Command => ({ type: 'addRelief', relief: { ...importedRelief('Dome', dome(12, 7), 'mm', 'z'), x: x * IN, y: y * IN } });
const lastModel = (doc: BilldDocument) => doc.reliefs![doc.reliefs!.length - 1]!;
const rough = (doc: BilldDocument, over: Partial<ToolpathSpec> = {}): Command => ({
  type: 'addToolpath',
  toolpath: { name: 'Rough', op: 'relief3dRough', toolId: 'em250', direction: 'climb', tabs: 0, enabled: true, carve: { relief: lastModel(doc).id, area: 'outline', leave: 0.5 }, ...over },
});
const finish = (doc: BilldDocument, over: Partial<ToolpathSpec> = {}): Command => ({
  type: 'addToolpath',
  toolpath: { name: 'Finish', op: 'relief3dFinish', toolId: 'bn250', direction: 'climb', tabs: 0, enabled: true, stepover: 0.25, carve: { relief: lastModel(doc).id, area: 'outline' }, ...over },
});
const carved = (over: Partial<Stock> = {}) => {
  const doc = run(createDocument('in'), { type: 'setStock', stock: stockAt(0, over) }, addDome(3, 3));
  return run(doc, rough(doc), finish(doc));
};
const rows = (doc: BilldDocument, carver?: Carver) => planCam(doc, carver).rows;
const errors = (doc: BilldDocument) => rows(doc).map((r) => r.error);
const comesBack = (doc: BilldDocument) => {
  const text = serializeDocument(doc);
  const back = parseDocument(text);
  expect(back).toEqual(doc);
  expect(unreadSettings(text, back)).toEqual([]);
};
const middle = (list: readonly { x: number }[]) => (Math.min(...list.map((m) => m.x)) + Math.max(...list.map((m) => m.x))) / 2 / IN;

describe('3D carving', { timeout: 60000 }, () => {
  it('follows variables in its stepover, pass depth and max depth', () => {
    let doc = run(carved(), { type: 'addVariable', name: 'over', text: '50', kind: 'number' }, { type: 'addVariable', name: 'deep', text: '0.1' });
    const [r, f] = doc.toolpaths;
    doc = run(doc, { type: 'updateToolpath', id: f!.id, patch: { exprs: { stepover: 'over' } } }, { type: 'updateToolpath', id: r!.id, patch: { cutDepthExpr: 'deep' } });
    const before = rows(doc);
    expect(before.map((x) => x.error)).toEqual([null, null]);
    expect(before[0]!.depth).toBeCloseTo(0.1 * IN, 4);
    doc = run(doc, { type: 'updateVariable', id: doc.variables[0]!.id, text: '25' }, { type: 'updateVariable', id: doc.variables[1]!.id, text: '0.2' });
    const after = rows(doc);
    expect(after[0]!.depth).toBeCloseTo(0.2 * IN, 4);
    expect(after[1]!.moves.length).toBeGreaterThan(before[1]!.moves.length * 1.4);
    comesBack(doc);
  });

  it('works on the second stock, and goes along when that stock moves', () => {
    let doc = run(carved(), { type: 'addBoard', stock: stockAt(20) }, addDome(24, 3));
    doc = run(doc, rough(doc), finish(doc));
    expect(errors(doc)).toEqual([null, null]);
    const at = middle(rows(doc)[1]!.moves);
    const cmd = moveBoardCommand(doc, doc.boards![1]!.id, 5 * IN, 0);
    if (typeof cmd === 'string') throw new Error(cmd);
    doc = run(doc, cmd);
    expect(doc.reliefs!.map((r) => Math.round((r.x / IN) * 1000) / 1000)).toEqual([3, 29]);
    expect(errors(doc)).toEqual([null, null]);
    expect(middle(rows(doc)[1]!.moves) - at).toBeCloseTo(5, 3);
    expect(errors(openBoard(doc, doc.boards![0]!.id))).toEqual([null, null]);
    comesBack(doc);
    let asked = 0;
    const files = exportBoards(doc, 'x', 'perBit', undefined, (r) => (asked++, carveNow(r)));
    expect(files).toHaveLength(4);
    expect(asked).toBeGreaterThan(0);
  });

  it('is carved from the top of two-sided stock, and simulated with the other face', async () => {
    let doc = run(carved({ twoSided: { turn: 'leftRight', first: 'top' } }), rectCommand(7 * IN, 2 * IN, 10 * IN, 5 * IN));
    doc = run(doc, { type: 'addToolpath', toolpath: { name: 'Under', op: 'pocket', toolId: 'em250', direction: 'climb', tabs: 0, enabled: true, shapes: [shapeAt(doc, 8 * IN, 3 * IN)], startDepth: 0, cutDepth: 0.25 * IN, side: 'bottom' } });
    const plan = planCam(doc);
    expect(plan.rows.map((r) => r.error)).toEqual([null, null, null]);
    const now = simulateJob(doc, plan, 'x', 0.5);
    if (typeof now === 'string') throw new Error(now);
    expect(now.hits).toEqual([]);
    const cell = (x: number, y: number) => Math.round((y * IN - now.grid.y0) / now.grid.cell) * now.grid.nx + Math.round((x * IN - now.grid.x0) / now.grid.cell);
    expect(now.grid.under![cell(8, 3)]! / IN).toBeCloseTo(0.25, 3);
    expect(now.grid.under![cell(3, 3)]).toBeCloseTo(0, 5);
    expect(now.grid.h[cell(3.45, 3)]!).toBeLessThan(0.75 * IN - 1);
    const later = await simulateJobWith(
      (grid, programs, zero) => {
        const res = simulate(grid, programs, zero);
        return Promise.resolve(typeof res === 'string' ? res : { grid, hits: res.hits });
      },
      doc,
      plan,
      'x',
      0.5,
    );
    expect(later).toEqual(now);
    expect(errors(run(doc, rough(doc, { side: 'bottom' })))).toContain('3D models are carved from the top');
    comesBack(doc);
  });

  it('is cut on the one sheet it lies on, also once the sheets are split', () => {
    let doc = run(createDocument('in'), rectCommand(0, 0, 10 * IN, 7 * IN), rectCommand(12 * IN, 0, 22 * IN, 7 * IN));
    doc = nested({ ...doc, stock: stockAt(0) }, [1, 1], settings(12, 9));
    if (doc.sheets!.count !== 2) throw new Error(`${doc.sheets!.count} sheets`);
    const s = doc.sheets!.box;
    doc = run(doc, { type: 'setStock', stock: { ...stockAt(0), size: { kind: 'box', ...s } } }, addDome((s.minX + s.maxX) / 2 / IN, (s.minY + s.maxY) / 2 / IN));
    doc = run(doc, rough(doc));
    expect(rows(doc)[0]).toMatchObject({ error: null });
    expect(rows(doc)[0]!.moves.length).toBeGreaterThan(0);
    const cmd = splitCommand(doc);
    if (typeof cmd === 'string') throw new Error(cmd);
    const split = run(doc, cmd);
    expect(split.boards!.map((b) => openBoard(split, b.id).toolpaths.length)).toEqual([1, 0]);
    comesBack(split);
  });

  it('asks the background worker once for all of them, with the numbers worked out', () => {
    let doc = run(carved(), { type: 'addVariable', name: 'over', text: '50', kind: 'number' });
    doc = run(doc, { type: 'updateToolpath', id: doc.toolpaths[1]!.id, patch: { exprs: { stepover: 'over' } } });
    const asks: number[] = [];
    const list = rows(doc, (r) => (asks.push(r.ops.length), r.ops.map(() => null)));
    expect(asks).toEqual([2]);
    expect(list.every((r) => r.pending)).toBe(true);
  });

  it('goes out for every machine', () => {
    const doc = carved();
    const plan = planCam(doc);
    for (const m of MACHINES) expect(exportGcode(doc, plan, 'x', 'perBit', m), m.name).toHaveLength(2);
  });
});
