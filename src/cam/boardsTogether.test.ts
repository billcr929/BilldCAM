// Several stock setups in one job, together with variables, patterns, node
// edits and V-carves: a setup that isn't open has to follow every edit too.
import { describe, expect, it } from 'vitest';
import { applyCommand, type Command } from '../core/commands';
import { openBoard } from '../core/boardCommands';
import type { ToolpathSpec } from '../core/camCommands';
import { parseDocument, serializeDocument } from '../core/file';
import { createDocument, type BilldDocument, type Stock } from '../core/model';
import { findLoops } from '../core/regions';
import { shapeAt } from '../nest/testJobs';
import { moveBoardCommand } from './boards';
import { exportBoards } from './export';
import { planCam } from './plan';
import { HARD_MAPLE, IN, centredStock, rectCommand, run } from './testJobs';

const stockAt = (x: number, w: number, over: Partial<Stock> = {}): Stock =>
  centredStock(1, { size: { kind: 'box', minX: x * IN, minY: 0, maxX: (x + w) * IN, maxY: 8 * IN }, thickness: { kind: 'custom', t: 0.75 * IN }, xyZero: { kind: 'anchor', fx: 0, fy: 0 }, ...over });
const cut = (op: ToolpathSpec['op'], shapes: string[], over: Partial<ToolpathSpec> = {}): Command => ({
  type: 'addToolpath',
  toolpath: { name: op, op, toolId: HARD_MAPLE.tools.find((t) => (op === 'vcarve' ? t.type === 'vbit' : t.id === HARD_MAPLE.profileTool))!.id, direction: 'climb', tabs: 0, enabled: true, shapes, startDepth: 0, cutDepth: 0.25 * IN, ...over },
});
const open = (doc: BilldDocument, k: number) => openBoard(doc, doc.boards![k]!.id);
const errors = (doc: BilldDocument) => doc.boards!.flatMap((_, k) => planCam(open(doc, k)).rows.map((r) => r.error)).filter(Boolean);
const moveBoard = (doc: BilldDocument, k: number, dx: number) => {
  const cmd = moveBoardCommand(doc, doc.boards![k]!.id, dx * IN, 0);
  if (typeof cmd === 'string') throw new Error(cmd);
  return run(doc, cmd);
};

/** Two pieces of stock, each with a square to cut; the second is open. */
function two(): BilldDocument {
  let doc = run(createDocument('in'), rectCommand(2 * IN, 2 * IN, 5 * IN, 5 * IN), rectCommand(22 * IN, 2 * IN, 25 * IN, 5 * IN), { type: 'setStock', stock: stockAt(0, 12) });
  doc = run(doc, cut('pocket', [shapeAt(doc, 3 * IN, 3 * IN)]), { type: 'addBoard', stock: stockAt(20, 12) });
  return run(doc, cut('pocket', [shapeAt(doc, 23 * IN, 3 * IN)]));
}

describe('stock that isn’t open', () => {
  it('follows variables in its size and its toolpaths', () => {
    let doc = run(two(), { type: 'addVariable', name: 'thick', text: '0.75' }, { type: 'addVariable', name: 'deep', text: '0.25' });
    const t = doc.toolpaths[0]!;
    doc = run(
      doc,
      { type: 'setStock', stock: { ...doc.stock!, exprs: { thickness: 'thick' } } },
      { type: 'updateToolpath', id: t.id, patch: { cutDepth: undefined, cutDepthExpr: 'deep' } },
      { type: 'setActiveBoard', id: doc.boards![0]!.id },
    );
    const v = (name: string) => doc.variables.find((x) => x.name === name)!.id;
    expect(applyCommand(doc, { type: 'deleteVariable', id: v('thick') }).ok).toBe(false);
    doc = run(doc, { type: 'updateVariable', id: v('thick'), text: '1' }, { type: 'updateVariable', id: v('deep'), name: 'depth' }, { type: 'setUnits', units: 'mm' });
    const on = open(doc, 1);
    expect(on.stock!.thickness).toEqual({ kind: 'custom', t: 1 * IN });
    expect(on.toolpaths[0]!.cutDepthExpr).toBe('depth');
    expect(planCam(on).rows[0]).toMatchObject({ error: null });
    const back = parseDocument(serializeDocument(doc));
    expect(back).toEqual(doc);
  });

  it('moves even when its place came from an equation', () => {
    let doc = two();
    doc = run(doc, { type: 'setStock', stock: { ...doc.stock!, exprs: { x: '20', width: '12' } } });
    doc = moveBoard(doc, 1, 5);
    expect(doc.stock!.size).toMatchObject({ minX: 25 * IN, maxX: 37 * IN });
    expect(doc.stock!.exprs).toEqual({ width: '12' });
    expect(errors(doc)).toEqual([]);
  });

  it('keeps cutting a shape whose nodes were edited', () => {
    let doc = two();
    const side = open(doc, 0).toolpaths[0]!.shapes![0]!.split(',')[0]!;
    doc = run(doc, { type: 'insertNodes', at: [{ curveId: side, t: 0.5 }] });
    expect(open(doc, 0).toolpaths[0]!.shapes![0]!.split(',')).toHaveLength(5);
    expect(errors(doc)).toEqual([]);
  });

  it('V-carves with its own depth', () => {
    let doc = two();
    doc = run(doc, cut('vcarve', [shapeAt(doc, 23 * IN, 3 * IN)], { cutDepth: 0.1 * IN }));
    expect(errors(doc)).toEqual([]);
    const files = exportBoards(doc, 'job', 'single');
    expect(Array.isArray(files) && files.length).toBe(2);
  });
});

describe('patterns on several pieces of stock', () => {
  it('one that stays on its stock moves with it and stays a pattern', () => {
    let doc = two();
    const key = doc.toolpaths[0]!.shapes![0]!;
    doc = run(doc, { type: 'addPattern', ids: key.split(','), layout: { kind: 'grid', cols: 2, rows: 1, dx: 4 * IN, dy: 0, angle: 0 } });
    const time = planCam(doc).rows[0]!.seconds;
    doc = moveBoard(doc, 1, 7);
    expect(doc.patterns).toHaveLength(1);
    expect(errors(doc)).toEqual([]);
    expect(planCam(doc).rows[0]!.seconds).toBeCloseTo(time, 0);
    expect(findLoops(doc, true)).toHaveLength(3);
  });

  it('one that reaches over to other stock is cut on each by its own toolpath', () => {
    let doc = run(createDocument('in'), rectCommand(2 * IN, 2 * IN, 5 * IN, 5 * IN), { type: 'setStock', stock: stockAt(0, 12) });
    const key = shapeAt(doc, 3 * IN, 3 * IN);
    doc = run(doc, { type: 'addPattern', ids: key.split(','), layout: { kind: 'grid', cols: 2, rows: 1, dx: 20 * IN, dy: 0, angle: 0 } }, { type: 'addBoard', stock: stockAt(20, 12) });
    doc = run(doc, cut('pocket', [shapeAt(doc, 23 * IN, 3 * IN)]), { type: 'setActiveBoard', id: doc.boards![0]!.id }, cut('pocket', [key]));
    expect(errors(doc)).toEqual([]);
    const [a, b] = [0, 1].map((k) => planCam(open(doc, k)).rows[0]!.seconds);
    expect(a).toBeCloseTo(b!, 0);
    // Moving one of them takes the pattern apart, and both still cut their own.
    doc = moveBoard(doc, 1, 3);
    expect(doc.patterns).toEqual([]);
    expect(errors(doc)).toEqual([]);
    expect(open(doc, 0).toolpaths[0]!.shapes).toEqual([key]);
  });
});
