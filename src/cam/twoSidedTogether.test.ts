// Two-sided parts together with V-carves, several stock setups, equations,
// patterns and nesting.
import { describe, expect, it } from 'vitest';
import { applyCommand, type Command } from '../core/commands';
import { openBoard } from '../core/boardCommands';
import type { ToolpathSpec } from '../core/camCommands';
import { parseDocument, serializeDocument } from '../core/file';
import { createDocument, type BilldDocument, type Stock, type TwoSided } from '../core/model';
import { shapeAt } from '../nest/testJobs';
import { moveBoardCommand } from './boards';
import { exportBoards, exportGcode } from './export';
import { planCam } from './plan';
import { HARD_MAPLE, IN, centredStock, rectCommand, run } from './testJobs';
import { turnMoves } from './turn';

const FLIP: TwoSided = { turn: 'leftRight', first: 'top' };
const stockAt = (x: number, over: Partial<Stock> = {}): Stock =>
  centredStock(1, { size: { kind: 'box', minX: x * IN, minY: 0, maxX: (x + 12) * IN, maxY: 8 * IN }, thickness: { kind: 'custom', t: 0.75 * IN }, xyZero: { kind: 'anchor', fx: 0, fy: 0 }, ...over });
const cut = (op: ToolpathSpec['op'], shapes: string[], over: Partial<ToolpathSpec> = {}): Command => ({
  type: 'addToolpath',
  toolpath: { name: op, op, toolId: HARD_MAPLE.tools.find((t) => (op === 'vcarve' ? t.type === 'vbit' : t.id === HARD_MAPLE.profileTool))!.id, direction: 'climb', tabs: 0, enabled: true, shapes, ...over },
});
const square = (doc: BilldDocument, x: number) => shapeAt(doc, x * IN, 3 * IN);
const errors = (doc: BilldDocument) => planCam(doc).rows.map((r) => r.error);

/** One square from 2 to 5 inches, on two-sided stock. */
const vectors = (two: TwoSided = FLIP) => run(createDocument('in'), rectCommand(2 * IN, 2 * IN, 5 * IN, 5 * IN), { type: 'setStock', stock: stockAt(0, { twoSided: two }) });

describe('two-sided stock with other features', () => {
  it('V-carves the bottom under the shape, and keeps off the pins', () => {
    let doc = vectors();
    doc = run(doc, cut('vcarve', [square(doc, 3)], { side: 'bottom', cutDepth: 0.1 * IN }));
    const plan = planCam(doc);
    const [row] = plan.rows;
    expect(row).toMatchObject({ error: null, side: 'bottom' });
    // Turned over, the square lies from 7 to 10 inches; turned back it is where it was drawn.
    const cuts = row!.moves.filter((m) => m.kind !== 'rapid');
    expect(Math.min(...cuts.map((m) => m.x))).toBeGreaterThan(6.99 * IN);
    const back = turnMoves(cuts, plan.two!.turn);
    expect(Math.min(...back.map((m) => m.x))).toBeGreaterThan(1.99 * IN);
    expect(Math.max(...back.map((m) => m.x))).toBeLessThan(5.01 * IN);
    const pins = { diameter: 6.35, near: 1 * IN, far: 2 * IN, into: 6 };
    const wide = run(createDocument('in'), rectCommand(5 * IN, 0.5 * IN, 7 * IN, 4 * IN), { type: 'setStock', stock: stockAt(0, { twoSided: { ...FLIP, pins } }) });
    expect(errors(run(wide, cut('vcarve', [square(wide, 6)], { cutDepth: 0.1 * IN })))).toEqual(['The bit would hit a pin']);
  });

  it('keeps a bottom outline off the part next to it', () => {
    let doc = run(vectors(), rectCommand(5.1 * IN, 2 * IN, 8 * IN, 5 * IN));
    const outline = (x: number) => cut('profileOutside', [square(doc, x)], { side: 'bottom', cutDepth: 0.75 * IN, tabs: 4 });
    doc = run(doc, outline(3), outline(7));
    expect(errors(doc)).toEqual(['The bit would cut into the part next to it', 'The bit would cut into the part next to it']);
  });

  it('surfaces right to the edges, whatever is to be left on the sides', () => {
    // Half an inch drawn at the bottom of 3/4" stock: the top is surfaced first, and the board then lies on what is left.
    let doc = run(createDocument('in'), rectCommand(2 * IN, 2 * IN, 5 * IN, 5 * IN));
    doc = run(
      doc,
      { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: square(doc, 3) }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 0.5 * IN } },
      { type: 'setStock', stock: stockAt(0, { twoSided: FLIP, modelAt: 'bottom' }) },
    );
    doc = run(doc, { type: 'acceptToolpaths', toolpaths: planCam(doc).proposals.map((p) => p.spec) });
    const before = planCam(doc);
    const surface = before.rows.find((r) => r.feature?.kind === 'surface')!;
    expect(before.two!.boxes.bottom.bottom).toBeCloseTo(0.25 * IN, 6);
    doc = run(doc, { type: 'updateToolpath', id: surface.toolpath!.id, patch: { leaveSides: 0.1 } });
    expect(planCam(doc).two!.boxes.bottom.bottom).toBeCloseTo(0.25 * IN, 6);
  });

  it('follows variables in bottom toolpaths', () => {
    let doc = run(vectors(), { type: 'addVariable', name: 'deep', text: '0.25' });
    doc = run(doc, cut('pocket', [square(doc, 3)], { side: 'bottom', cutDepthExpr: 'deep' }));
    expect(planCam(doc).rows[0]).toMatchObject({ error: null, depth: 0.25 * IN });
    doc = run(doc, { type: 'updateVariable', id: doc.variables[0]!.id, text: '0.3' });
    expect(planCam(doc).rows[0]!.depth).toBeCloseTo(0.3 * IN, 6);
  });

  it('cuts both faces of a part on the second stock, and keeps its toolpaths when that stock moves', () => {
    let doc = run(createDocument('in'), rectCommand(2 * IN, 2 * IN, 5 * IN, 5 * IN), rectCommand(22 * IN, 2 * IN, 27 * IN, 5 * IN), rectCommand(23 * IN, 2.5 * IN, 24 * IN, 4 * IN), { type: 'setStock', stock: stockAt(0) });
    doc = run(doc, cut('pocket', [square(doc, 3)], { cutDepth: 0.25 * IN }), { type: 'addBoard', stock: stockAt(20, { twoSided: FLIP }) });
    // The recess underneath comes from an extrude drawn around it, so its feature is known by where it is.
    const outer = shapeAt(doc, 26 * IN, 3 * IN);
    const inner = square(doc, 23.5);
    doc = run(
      doc,
      { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'area', key: outer, holes: [inner] }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 0.25 * IN } },
      { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: outer }], start: { kind: 'height', z: 0.25 * IN }, go: { kind: 'distance', d: 0.5 * IN } },
    );
    const proposals = planCam(doc).proposals;
    expect(proposals.some((p) => p.side === 'bottom' && p.feature?.kind === 'pocket')).toBe(true);
    doc = run(doc, { type: 'acceptToolpaths', toolpaths: proposals.map((p) => p.spec) });
    expect(errors(doc)).toEqual(doc.toolpaths.map(() => null));
    const move = moveBoardCommand(doc, doc.boards![1]!.id, 3 * IN, 1 * IN);
    if (typeof move === 'string') throw new Error(move);
    const moved = run(doc, move);
    expect(errors(moved)).toEqual(doc.toolpaths.map(() => null));
    expect(planCam(moved).proposals).toEqual([]);
    // Zero is on the stock, so the G-code doesn't change at all.
    const files = exportBoards(moved, 'job', 'perBit');
    expect(files).toEqual(exportBoards(doc, 'job', 'perBit'));
    expect((files as { name: string }[]).filter((f) => /side-[12]/.test(f.name)).length).toBeGreaterThan(0);
    // A cut from underneath on the second stock is no business of the first.
    expect(planCam(openBoard(moved, moved.boards![0]!.id)).uncut).toEqual([]);
    expect(parseDocument(serializeDocument(moved))).toEqual(moved);
  });

  it('cuts every hole of a pattern from the bottom with one toolpath', () => {
    let doc = run(createDocument('in'), rectCommand(1 * IN, 1 * IN, 11 * IN, 7 * IN), rectCommand(2 * IN, 2 * IN, 3 * IN, 3 * IN), { type: 'setStock', stock: stockAt(0, { twoSided: FLIP }) });
    const hole = shapeAt(doc, 2.5 * IN, 2.5 * IN);
    doc = run(
      doc,
      { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: shapeAt(doc, 10 * IN, 6 * IN) }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 0.75 * IN } },
      { type: 'addStep', kind: 'cut', profiles: [{ kind: 'shape', key: hole }], start: { kind: 'top' }, go: { kind: 'through' } },
    );
    const before = planCam(doc).proposals.find((p) => p.feature?.kind === 'hole')!;
    expect(before.side).toBe('bottom');
    doc = run(doc, { type: 'acceptToolpaths', toolpaths: [{ ...before.spec, tabs: 0 }] }, { type: 'addPattern', ids: hole.split(','), layout: { kind: 'grid', cols: 3, rows: 1, dx: 2 * IN, dy: 0, angle: 0 } });
    const plan = planCam(doc);
    expect(plan.rows[0]).toMatchObject({ error: null, side: 'bottom' });
    expect(plan.rows[0]!.feature!.region).toHaveLength(3);
    expect(plan.proposals.some((p) => p.feature?.kind === 'hole')).toBe(false);
  });

  it('writes a file per face, and per sheet only for one-sided stock', () => {
    let doc = vectors();
    const pocket = { cutDepth: 0.25 * IN };
    doc = run(doc, cut('pocket', [square(doc, 3)], pocket), cut('pocket', [square(doc, 3)], { ...pocket, side: 'bottom' }));
    expect((exportGcode(doc, planCam(doc), 'job', 'single') as { name: string }[]).map((f) => f.name.replace(/\.\w+$/, ''))).toEqual(['job-side-1-top', 'job-side-2-bottom']);
    const box = stockAt(0).size as Extract<Stock['size'], { kind: 'box' }>;
    const nested = { ...doc, sheets: { count: 2, active: 0, pitch: 13 * IN, box: { minX: box.minX, minY: box.minY, maxX: box.maxX, maxY: box.maxY } } } as BilldDocument;
    expect(planCam(nested).stock).toBe('Two-sided stock can’t have more than one sheet');
  });

  it('says why a bottom toolpath isn’t cut once the stock has one side', () => {
    let doc = vectors();
    doc = run(doc, cut('pocket', [square(doc, 3)], { side: 'bottom', cutDepth: 5 }));
    const { twoSided: _two, ...one } = doc.stock!;
    void _two;
    doc = run(doc, { type: 'setStock', stock: one });
    expect(errors(doc)).toEqual(['It cuts the bottom, but the stock is set to one side']);
    expect(applyCommand(doc, { type: 'updateToolpath', id: doc.toolpaths[0]!.id, patch: { side: undefined } }).ok).toBe(true);
  });
});
