import { describe, expect, it } from 'vitest';
import { applyCommand, type Command } from '../core/commands';
import { activeBoard, openBoard } from '../core/boardCommands';
import { parseDocument, serializeDocument } from '../core/file';
import { createDocument, type BilldDocument, type Stock } from '../core/model';
import { DocumentStore } from '../core/store';
import { cabinet, nested, settings, shapeAt } from '../nest/testJobs';
import { partsToNest } from '../nest/parts';
import { boardSpans, boardsOfShapes, makeRoom, moveBoardCommand, nextBoardSpot, partsOffBoards, splitCommand } from './boards';
import { exportBoards, exportSheets } from './export';
import { GRBL } from './post';
import { planCam } from './plan';
import { camModel } from './recognize';
import type { StockBox } from './stock';
import { HARD_MAPLE, IN, centredStock, rectCommand, run } from './testJobs';

const accept = (doc: BilldDocument) => run(doc, { type: 'acceptToolpaths', toolpaths: planCam(doc).proposals.map((p) => p.spec) });
const at = (x: number, y: number, w: number, l: number, over: Partial<Stock> = {}): Stock =>
  centredStock(1, { size: { kind: 'box', minX: x * IN, minY: y * IN, maxX: (x + w) * IN, maxY: (y + l) * IN }, xyZero: { kind: 'anchor', fx: 0, fy: 0 }, ...over });
const error = (doc: BilldDocument, cmd: Command) => {
  const r = applyCommand(doc, cmd);
  return r.ok ? null : r.error;
};
const boxOf = (doc: BilldDocument) => {
  const { stock } = planCam(doc);
  if (typeof stock === 'string') throw new Error(stock);
  return stock;
};
const thick = (s: StockBox) => Math.round(((s.top - s.bottom) / IN) * 1000) / 1000;
/** Programs without the names in brackets. */
const bare = (files: ReturnType<typeof exportSheets>) => {
  if (typeof files === 'string') throw new Error(files);
  return files.map((f) => f.text.replace(/\([^)]*\)/g, ''));
};

/** A box: a 3/4" side with a hole and a pocket on Stock 1, a 1/4" bottom on Stock 2. Both parts share no step. */
function box(): BilldDocument {
  let doc = run(createDocument('in'), rectCommand(1 * IN, 1 * IN, 9 * IN, 5 * IN), rectCommand(2 * IN, 2 * IN, 4 * IN, 3 * IN), { type: 'addCurves', points: [{ x: 7 * IN, y: 3 * IN }], curves: [{ kind: 'circle', center: 0, r: 0.5 * IN }] }, rectCommand(15 * IN, 1 * IN, 20 * IN, 5 * IN));
  const shape = (x: number, y: number) => ({ kind: 'shape' as const, key: shapeAt(doc, x * IN, y * IN) });
  doc = run(
    doc,
    { type: 'addStep', kind: 'extrude', profiles: [shape(1.2, 1.2)], start: { kind: 'sketch' }, go: { kind: 'distance', d: 0.75 * IN } },
    { type: 'addStep', kind: 'extrude', profiles: [shape(16, 2)], start: { kind: 'sketch' }, go: { kind: 'distance', d: 0.25 * IN } },
    { type: 'addStep', kind: 'cut', profiles: [shape(3, 2.5)], start: { kind: 'top' }, go: { kind: 'distance', d: 0.25 * IN } },
    { type: 'addStep', kind: 'cut', profiles: [shape(7, 3)], start: { kind: 'top' }, go: { kind: 'through' } },
    { type: 'setStock', stock: at(0, 0, 12, 6) },
    { type: 'addBoard', stock: at(14, 0, 8, 6) },
  );
  return doc;
}
const [ONE, TWO] = [0, 1];
const go = (doc: BilldDocument, k: number) => run(doc, { type: 'setActiveBoard', id: doc.boards![k]!.id });

describe('boards', () => {
  it('a job with one stock has no boards; the first added makes two', () => {
    const doc = box();
    expect(doc.boards!.map((b) => [b.name, b.setup === null])).toEqual([['Stock 1', false], ['Stock 2', true]]);
    expect(doc.toolpaths).toEqual([]);
    expect(run(createDocument('in'), { type: 'setStock', stock: at(0, 0, 5, 5) }).boards).toBeUndefined();
    expect(error(createDocument('in'), { type: 'addBoard', stock: at(0, 0, 5, 5) })).toBe('Set up stock first');
  });

  it('each board takes its thickness and features only from the parts on it', () => {
    const doc = box();
    expect(thick(boxOf(doc))).toBe(0.25);
    expect(planCam(doc).features.map((f) => f.kind)).toEqual(['outline']);
    const one = go(doc, ONE);
    expect(thick(boxOf(one))).toBe(0.75);
    expect(planCam(one).features.map((f) => f.kind).sort()).toEqual(['hole', 'outline', 'pocket']);
  });

  it('keeps toolpaths apart, and saves each board from its own zero', () => {
    let doc = accept(go(accept(box()), ONE));
    expect(doc.toolpaths).toHaveLength(3);
    expect(go(doc, TWO).toolpaths).toHaveLength(1);
    const files = exportBoards(doc, 'box', 'single');
    if (typeof files === 'string') throw new Error(files);
    expect(files.map((f) => f.name)).toEqual(['box-stock-1.tap', 'box-stock-2.tap']);
    const xs = [...files[1]!.text.matchAll(/X(-?[\d.]+)/g)].map((m) => Number(m[1]));
    expect(Math.min(...xs)).toBeGreaterThan(0.8);
    expect(Math.max(...xs)).toBeLessThan(6.2);
    // A machine that can't change bits gets one file per bit from every stock.
    const grbl = exportBoards(doc, 'box', 'single', GRBL);
    if (typeof grbl === 'string') throw new Error(grbl);
    expect(grbl.length).toBeGreaterThan(1);
    expect(grbl.every((f) => f.name.endsWith('.nc') && !f.text.includes('M6'))).toBe(true);
    // One that can't be cut stops them all.
    doc = run(doc, { type: 'addBoard', stock: at(30, 0, 5, 5, { thickness: { kind: 'custom', t: 10 } }) });
    expect(exportBoards(doc, 'box', 'single')).toBe('Stock 3: No toolpaths to save');
  });

  it('a picked shape on another board is an error, and is found on the board it lies on', () => {
    const doc = go(box(), ONE);
    const far = shapeAt(doc, 16 * IN, 2 * IN);
    const t = run(doc, { type: 'addToolpath', toolpath: { name: 'P', op: 'profileOutside', toolId: HARD_MAPLE.profileTool, direction: 'climb', tabs: 0, enabled: true, shapes: [far], cutDepth: 3 } });
    expect(planCam(t).rows[0]!.error).toBe('A picked shape isn’t on this stock');
    expect([...boardsOfShapes(doc, [far])]).toEqual([doc.boards![TWO]!.id]);
  });

  it('refuses boards on the same spot', () => {
    const doc = run(box(), { type: 'setStock', stock: at(10, 0, 12, 6) });
    expect(planCam(doc).stock).toBe('It overlaps Stock 1');
  });

  it('counts parts lying on no board', () => {
    const doc = run(go(box(), ONE), { type: 'setStock', stock: at(0, 20, 5, 5, { thickness: { kind: 'custom', t: 20 } }) });
    expect(partsOffBoards(doc, camModel(doc))).toBe(1);
    expect(partsOffBoards(box(), camModel(box()))).toBe(0);
  });

  it('names: unique, never empty, renamed with the stock in one step', () => {
    const doc = box();
    const id = activeBoard(doc)!.id;
    expect(error(doc, { type: 'renameBoard', id, name: ' ' })).toBe('Stock name is empty');
    expect(error(doc, { type: 'renameBoard', id, name: 'stock-1' })).toBe('There is already stock called stock-1');
    const named = run(doc, { type: 'setStock', stock: at(14, 0, 9, 6), boardName: 'Bottom' });
    expect(activeBoard(named)!.name).toBe('Bottom');
    expect(run(named, { type: 'addBoard', stock: at(40, 0, 9, 6) }).boards!.map((b) => b.name)).toEqual(['Stock 1', 'Bottom', 'Stock 3']);
  });

  it('removing the open board opens its neighbour and keeps the drawing', () => {
    const doc = accept(go(box(), ONE));
    const gone = run(go(doc, TWO), { type: 'removeBoard', id: doc.boards![TWO]!.id });
    expect(gone.boards!.map((b) => b.name)).toEqual(['Stock 1']);
    expect(gone.toolpaths).toHaveLength(3);
    expect(gone.sketch).toEqual(doc.sketch);
    expect(error(gone, { type: 'removeBoard', id: gone.boards![0]!.id })).toBe('A job keeps at least one stock');
    expect(error(gone, { type: 'clearStock' })).toBe('Remove one from the stock list instead');
  });

  it('switching boards isn’t an undo step, and undo puts a removed board back', () => {
    const store = new DocumentStore(accept(box()));
    const [one, two] = store.getDocument().boards!;
    store.dispatch({ type: 'setActiveBoard', id: one!.id });
    expect(store.canUndo()).toBe(false);
    store.dispatch({ type: 'removeBoard', id: two!.id });
    store.undo();
    expect(store.getDocument().boards).toHaveLength(2);
    expect(openBoard(store.getDocument(), two!.id).toolpaths).toHaveLength(1);
  });

  it('bit numbers edited on one board reach boards of the same material, not others', () => {
    const cuts = HARD_MAPLE.cuts.map((c) => ({ ...c, feed: 999 }));
    let doc = run(box(), { type: 'addBoard', stock: at(30, 0, 5, 5, { thickness: { kind: 'custom', t: 10 }, material: { ...HARD_MAPLE, id: 'mdf', name: 'MDF' } }) });
    doc = go(doc, ONE);
    doc = run(doc, { type: 'setStock', stock: { ...doc.stock!, material: { ...HARD_MAPLE, cuts } } });
    expect(doc.boards!.map((b) => (b.setup?.stock ?? doc.stock!).material.cuts[0]!.feed)).toEqual([999, 999, HARD_MAPLE.cuts[0]!.feed]);
    // Picking another material for one board leaves the rest alone.
    doc = run(doc, { type: 'setStock', stock: { ...doc.stock!, material: { ...HARD_MAPLE, id: 'mdf' } } });
    expect(go(doc, TWO).stock!.material.cuts[0]!.feed).toBe(999);
  });

  it('saves and opens again; files with one stock are as before; damaged ones are refused', () => {
    const doc = accept(go(accept(box()), ONE));
    const text = serializeDocument(doc);
    expect(parseDocument(text)).toEqual(doc);
    expect(serializeDocument(cabinet())).not.toContain('boards');
    expect(parseDocument(serializeDocument(cabinet())).boards).toBeUndefined();
    const raw = JSON.parse(text);
    expect(() => parseDocument(JSON.stringify({ ...raw, boards: raw.boards.map((b: object) => ({ ...b, setup: null })) }))).toThrow('Stock list is damaged');
    expect(() => parseDocument(JSON.stringify({ ...raw, boards: raw.boards.map((b: object) => ({ ...b, name: 'x' })) }))).toThrow('already stock called x');
  });
});

describe('moving a board', () => {
  it('takes its parts, zero and toolpaths along: same G-code', () => {
    const doc = accept(go(box(), ONE));
    const before = bare(exportSheets(doc, 'x', 'single'));
    const id = doc.boards![ONE]!.id;
    const cmd = moveBoardCommand(doc, id, 3.33, -200.017);
    if (typeof cmd === 'string') throw new Error(cmd);
    // The hole is known by its place, so its toolpath has to be told.
    expect(Object.keys(('rekey' in cmd && cmd.rekey) || {})).toHaveLength(0 + doc.toolpaths.filter((t) => t.key.startsWith('hole')).length);
    const moved = run(doc, cmd);
    expect(planCam(moved).rows.map((r) => r.error)).toEqual([null, null, null]);
    const numbers = (t: string) => (t.match(/-?\d+\.\d+/g) ?? []).map(Number);
    const [a, b] = [numbers(before[0]!), numbers(bare(exportSheets(moved, 'x', 'single'))[0]!)];
    expect(b).toHaveLength(a.length);
    expect(Math.max(...a.map((v, i) => Math.abs(v - b[i]!)))).toBeLessThan(0.0003);
    // The other board didn't move.
    expect(boardSpans(moved)[TWO]).toEqual(boardSpans(doc)[TWO]);
    expect(go(moved, TWO).stock).toEqual(go(doc, TWO).stock);
  });

  it('can’t land on another board', () => {
    const doc = box();
    expect(moveBoardCommand(doc, doc.boards![ONE]!.id, 5 * IN, 0)).toBe('It would overlap Stock 2');
  });

  it('a new board starts beside the others; growing one pushes the next aside with its parts', () => {
    const doc = accept(box());
    expect(nextBoardSpot(doc)).toEqual({ x: 24 * IN, y: 0 });
    const pushes = makeRoom(go(doc, ONE), { minX: 0, minY: 0, maxX: 48 * IN, maxY: 6 * IN });
    const clear = run(go(doc, ONE), { type: 'batch', commands: [{ type: 'setStock', stock: at(0, 0, 48, 6) }, ...(pushes as Command[])] });
    expect(boardSpans(clear)[TWO]!.box.minX).toBeCloseTo(50 * IN, 6);
    expect(bare(exportSheets(go(clear, TWO), 'x', 'single'))).toEqual(bare(exportSheets(doc, 'x', 'single')));
    expect(planCam(clear).stock).toMatchObject({ minX: 0 });
  });
});

describe('nested sheets', () => {
  const twoSheets = () => accept(nested(cabinet(), [2, 6, 4], settings(24, 24)));

  it('split into boards that cut exactly like the sheets did', () => {
    const doc = twoSheets();
    const n = doc.sheets!.count;
    expect(n).toBeGreaterThan(1);
    const cmd = splitCommand(doc);
    if (typeof cmd === 'string') throw new Error(cmd);
    const split = run(doc, cmd);
    expect(split.boards!.map((b) => b.name)).toEqual(Array.from({ length: n }, (_, k) => `Stock ${k + 1}`));
    const files = exportBoards(split, 'x', 'single');
    expect(bare(files)).toEqual(bare(exportSheets(doc, 'x', 'single')));
    expect(parseDocument(serializeDocument(split))).toEqual(split);
    // Now each has its own settings.
    const changed = run(split, { type: 'updateToolpath', id: split.toolpaths[0]!.id, patch: { feed: 777 } });
    expect(go(changed, 1).toolpaths.every((t) => t.feed === undefined)).toBe(true);
  });

  it('nesting with nothing picked leaves parts on other boards alone', () => {
    const doc = go(box(), ONE);
    const found = partsToNest(doc, new Set());
    expect(found.parts).toHaveLength(1);
    expect(found.rest).toHaveLength(1);
  });

  it('splits a job made from picked shapes too', () => {
    let doc = nested(cabinet(), [2, 6, 4], settings(24, 24));
    const discs = Object.values(doc.sketch.curves).filter((c) => c.kind === 'circle' && c.r > IN).map((c) => c.id);
    doc = run({ ...doc, steps: [] }, { type: 'setStock', stock: { ...doc.stock!, thickness: { kind: 'custom', t: 12 } } }, { type: 'addToolpath', toolpath: { name: 'Discs', op: 'profileOutside', toolId: HARD_MAPLE.profileTool, direction: 'climb', tabs: 3, enabled: true, shapes: discs, cutDepth: 12 } });
    const cmd = splitCommand(doc);
    if (typeof cmd === 'string') throw new Error(cmd);
    const split = run(doc, cmd);
    const setups = split.boards!.map((b) => openBoard(split, b.id));
    expect(setups.flatMap((d) => d.toolpaths.flatMap((t) => t.shapes!)).sort()).toEqual([...discs].sort());
    for (const d of setups) for (const r of planCam(d).rows) expect(r.error).toBeNull();
  });
});
