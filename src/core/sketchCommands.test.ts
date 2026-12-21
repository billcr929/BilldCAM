import { describe, expect, it } from 'vitest';
import { applyCommand, type Command } from './commands';
import { parseDocument, serializeDocument } from './file';
import { createDocument, type BilldDocument } from './model';
import { DocumentStore, deepFreeze } from './store';

function run(doc: BilldDocument, ...cmds: Command[]): BilldDocument {
  for (const cmd of cmds) {
    const r = applyCommand(doc, cmd);
    if (!r.ok) throw new Error(r.error);
    doc = r.doc;
  }
  return doc;
}

const square: Command = {
  type: 'addCurves',
  points: [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 0, y: 10 },
  ],
  curves: [
    { kind: 'line', a: 0, b: 1 },
    { kind: 'line', a: 1, b: 2 },
    { kind: 'line', a: 2, b: 3 },
    { kind: 'line', a: 3, b: 0 },
  ],
};

describe('sketch commands', () => {
  it('adds curves that share points on the active layer', () => {
    const doc = run(deepFreeze(createDocument()), square);
    expect(Object.keys(doc.sketch.points)).toEqual(['P2', 'P3', 'P4', 'P5']);
    expect(Object.keys(doc.sketch.curves)).toEqual(['C6', 'C7', 'C8', 'C9']);
    expect(doc.sketch.curves.C9).toEqual({ id: 'C9', layerId: 'L1', kind: 'line', a: 'P5', b: 'P2' });
    expect(doc.nextId).toBe(10);
  });

  it('joins new curves to existing points', () => {
    let doc = run(createDocument(), square);
    doc = run(doc, {
      type: 'addCurves',
      points: [{ id: 'P4' }, { x: 20, y: 20 }],
      curves: [{ kind: 'line', a: 0, b: 1 }],
    });
    const line = Object.values(doc.sketch.curves).at(-1)!;
    expect(line).toMatchObject({ kind: 'line', a: 'P4' });
    expect(Object.keys(doc.sketch.points)).toHaveLength(5);
  });

  it('joins a new point that lands exactly on an existing one', () => {
    const doc = run(createDocument(), square, {
      type: 'addCurves',
      points: [{ x: 10, y: 10 }, { x: 20, y: 20 }],
      curves: [{ kind: 'line', a: 0, b: 1 }],
    });
    expect(Object.values(doc.sketch.curves).at(-1)).toMatchObject({ a: 'P4' });
    expect(Object.keys(doc.sketch.points)).toHaveLength(5);
  });

  it('adds circles and arcs', () => {
    const doc = run(createDocument(), {
      type: 'addCurves',
      points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }],
      curves: [
        { kind: 'circle', center: 0, r: 50.8 },
        { kind: 'arc', center: 0, start: 1, end: 2 },
      ],
    });
    const [circle, arc] = Object.values(doc.sketch.curves);
    expect(circle).toMatchObject({ kind: 'circle', r: 50.8, center: 'P2' });
    expect(arc).toMatchObject({ kind: 'arc', center: 'P2', start: 'P3', end: 'P4' });
  });

  it('refuses bad shapes and leaves the document alone', () => {
    const doc = deepFreeze(createDocument());
    const bad: Command[] = [
      { type: 'addCurves', points: [{ x: 1, y: 1 }, { x: 1, y: 1 }], curves: [{ kind: 'line', a: 0, b: 1 }] },
      { type: 'addCurves', points: [{ x: 0, y: 0 }], curves: [{ kind: 'circle', center: 0, r: 0 }] },
      { type: 'addCurves', points: [{ x: NaN, y: 0 }], curves: [{ kind: 'circle', center: 0, r: 1 }] },
      { type: 'addCurves', points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 5 }], curves: [{ kind: 'arc', center: 0, start: 1, end: 2 }] },
      { type: 'addCurves', points: [{ id: 'P99' }], curves: [{ kind: 'circle', center: 0, r: 1 }] },
      { type: 'addCurves', points: [{ x: 0, y: 0 }], curves: [{ kind: 'line', a: 0, b: 3 }] },
      { type: 'addCurves', points: [], curves: [] },
      { type: 'deleteCurves', ids: ['C1'] },
    ];
    for (const cmd of bad) {
      const r = applyCommand(doc, cmd);
      expect(r.ok, JSON.stringify(cmd)).toBe(false);
      expect(r.doc).toBe(doc);
    }
  });

  it('refuses to draw on or delete from a locked layer', () => {
    let doc = run(createDocument(), square);
    doc = run(doc, { type: 'setLayerLocked', id: 'L1', locked: true });
    expect(applyCommand(doc, square)).toMatchObject({ ok: false, error: 'Layer 1 is locked' });
    expect(applyCommand(doc, { type: 'deleteCurves', ids: ['C6'] })).toMatchObject({ ok: false });
  });

  it('deletes curves and the points nothing else uses', () => {
    let doc = run(createDocument(), square);
    doc = run(doc, { type: 'deleteCurves', ids: ['C6'] });
    // P2 and P3 are still used by the neighbouring lines.
    expect(Object.keys(doc.sketch.points)).toHaveLength(4);
    doc = run(doc, { type: 'deleteCurves', ids: ['C7', 'C9'] });
    expect(Object.keys(doc.sketch.curves)).toEqual(['C8']);
    expect(Object.keys(doc.sketch.points)).toEqual(['P4', 'P5']);
  });

  it('deleting a layer deletes its curves', () => {
    let doc = run(createDocument(), { type: 'addLayer', name: 'Text' }, square);
    expect(Object.values(doc.sketch.curves).every((c) => c.layerId === 'L2')).toBe(true);
    doc = run(doc, { type: 'removeLayer', id: 'L2' });
    expect(doc.sketch).toEqual({ points: {}, curves: {} });
  });

  it('undo and redo drawing', () => {
    const store = new DocumentStore();
    expect(store.dispatch(square)).toBeNull();
    expect(Object.keys(store.getDocument().sketch.curves)).toHaveLength(4);
    store.undo();
    expect(Object.keys(store.getDocument().sketch.curves)).toHaveLength(0);
    store.redo();
    expect(Object.keys(store.getDocument().sketch.curves)).toHaveLength(4);
  });

  it('saves and opens a sketch exactly', () => {
    const doc = run(createDocument(), square, {
      type: 'addCurves',
      points: [{ x: 5, y: 5 }, { x: 8, y: 5 }, { x: 5, y: 8 }],
      curves: [
        { kind: 'circle', center: 0, r: 2 },
        { kind: 'arc', center: 0, start: 1, end: 2 },
      ],
    });
    expect(parseDocument(serializeDocument(doc))).toEqual(doc);
  });
});

describe('opening sketches', () => {
  const base = { format: 'billdcam', version: 1, units: 'in', layers: [{ id: 'L1', name: 'Layer 1' }] };
  const open = (sketch: unknown) => parseDocument(JSON.stringify({ ...base, sketch }));

  it('accepts files saved before sketches existed', () => {
    expect(parseDocument(JSON.stringify(base)).sketch).toEqual({ points: {}, curves: {} });
  });

  it('refuses damaged sketches with a plain message', () => {
    const p = { P1: { id: 'P1', x: 0, y: 0 }, P2: { id: 'P2', x: 1, y: 0 } };
    expect(() => open({ points: p, curves: { C3: { id: 'C3', layerId: 'L1', kind: 'line', a: 'P1', b: 'P9' } } })).toThrow(/C3 is damaged/);
    expect(() => open({ points: p, curves: { C3: { id: 'C3', layerId: 'L5', kind: 'line', a: 'P1', b: 'P2' } } })).toThrow(/missing layer/);
    expect(() => open({ points: { P1: { id: 'P1', x: 'a', y: 0 } }, curves: {} })).toThrow(/P1 is damaged/);
    expect(() => open({ points: p, curves: { C3: { id: 'C3', layerId: 'L1', kind: 'circle', center: 'P1', r: -1 } } })).toThrow(/damaged/);
    expect(() => open({ points: p, curves: { C3: { id: 'C3', layerId: 'L1', kind: 'spline' } } })).toThrow(/damaged/);
    expect(() => open('nope')).toThrow(/Sketch is damaged/);
  });

  it('keeps new ids above every id in the file', () => {
    const doc = open({
      points: { P1: { id: 'P1', x: 0, y: 0 }, P40: { id: 'P40', x: 1, y: 0 }, P41: { id: 'P41', x: 7, y: 7 } },
      curves: { C3: { id: 'C3', layerId: 'L1', kind: 'line', a: 'P1', b: 'P40' } },
    });
    expect(doc.nextId).toBe(41);
    // P41 was used by no curve, so it is dropped.
    expect(Object.keys(doc.sketch.points)).toEqual(['P1', 'P40']);
  });
});
