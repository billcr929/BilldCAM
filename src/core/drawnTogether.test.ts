import { describe, expect, it } from 'vitest';
import { applyCommand, type Command } from './commands';
import { parseDocument, serializeDocument } from './file';
import { finishedSketch } from './fillets';
import { createDocument, type BilldDocument, type Dimension } from './model';
import { listParameters } from './parameters';
import { findLoops } from './regions';
import { loadSolver } from './solver';
import { deepFreeze } from './store';

await loadSolver();

function run(doc: BilldDocument, ...cmds: Command[]): BilldDocument {
  for (const cmd of cmds) {
    const r = applyCommand(deepFreeze(doc), cmd);
    if (!r.ok) throw new Error(`${cmd.type}: ${r.error}`);
    doc = r.doc;
  }
  return doc;
}
const errorOf = (doc: BilldDocument, cmd: Command) => {
  const r = applyCommand(doc, cmd);
  return r.ok ? null : r.error;
};
const rect = (x: number, y: number, w: number, h: number): Command => ({
  type: 'addCurves',
  points: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }],
  curves: [0, 1, 2, 3].map((i) => ({ kind: 'line', a: i, b: (i + 1) % 4 })),
});
const dim = (ref: string, value?: number, more: object = {}) => ({ type: 'addDimension', kind: 'distance', refs: [ref], infer: true, ...(value === undefined ? {} : { value }), ...more }) as Command;
const row = (ids: string[], cols: number, dx: number): Command => ({ type: 'addPattern', ids, layout: { kind: 'grid', cols, rows: 1, dx, dy: 50, angle: 0 } });
const variable = (name: string, text: string) => ({ type: 'addVariable', name, text }) as unknown as Command;
const box = (doc: BilldDocument) => run(doc, rect(0, 0, 20, 10));
const areas = (doc: BilldDocument) => findLoops(doc, true).map((l) => l.area);
const dims = (doc: BilldDocument) => Object.values(doc.constraints).filter((c): c is Dimension => 'value' in c);

const start = box(createDocument('mm'));
const [bottom, right] = Object.keys(start.sketch.curves) as [string, string];
const corners = Object.keys(start.sketch.points);

describe('dimensions and patterns', () => {
  const three = run(start, dim(bottom), row(Object.keys(start.sketch.curves), 3, 40));
  it('a size changed on the original changes every copy', () => {
    const doc = run(three, { type: 'setDimension', id: dims(three)[0]!.id, value: 30 });
    expect(areas(doc)).toHaveLength(3);
    for (const a of areas(doc)) expect(a).toBeCloseTo(300, 4);
  });
  it('a copy can’t have its own', () => {
    expect(errorOf(three, dim(`${right}~A${three.nextId - 1}.1.0`))).toBe('Part of Pattern1; edit the original');
  });
  it('moving the pattern keeps the size', () => {
    const doc = run(three, { type: 'transformCurves', ids: Object.keys(three.sketch.curves), m: [1, 0, 0, 1, 5, 7] });
    expect(dims(doc)).toHaveLength(1);
    expect(areas(doc)).toHaveLength(3);
  });
  it('a line drawn from a copy follows it and keeps its own length', () => {
    const p = three.patterns[0]!;
    const from = `${corners[2]}~${p.id}.1.0`;
    const at = three.sketch.points[from]!;
    let doc = run(three, { type: 'addCurves', points: [{ id: from }, { x: at.x, y: at.y + 15 }], curves: [{ kind: 'line', a: 0, b: 1 }] } as Command);
    const line = Object.values(doc.sketch.curves).at(-1)!;
    const own = Object.values(doc.sketch.curves).find((c) => c.kind === 'line' && c.a === from && !c.id.includes('~')) ?? line;
    doc = run(doc, dim(own.id));
    doc = run(doc, { type: 'updatePattern', id: p.id, layout: { ...p.layout, dx: 47 } as never });
    const c = doc.sketch.curves[own.id]!;
    if (c.kind !== 'line') throw new Error();
    const [a, b] = [doc.sketch.points[c.a]!, doc.sketch.points[c.b]!];
    expect(a.x).toBeCloseTo(at.x + 7, 6);
    expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeCloseTo(15, 5);
  });
});

describe('rounded corners and patterns', () => {
  const rounded = run(start, { type: 'addFillet', kind: 'fillet', size: 2, points: corners }, row(Object.keys(start.sketch.curves), 3, 40));
  const full = 200 - (4 - Math.PI) * 4;
  it('copies are rounded too', () => {
    expect(areas(rounded)).toHaveLength(3);
    for (const a of areas(rounded)) expect(a).toBeCloseTo(full, 1);
    expect(finishedSketch(rounded).problems).toEqual([]);
  });
  it('they follow the count, and stay when the pattern is taken apart', () => {
    const p = rounded.patterns[0]!;
    const five = run(rounded, { type: 'updatePattern', id: p.id, layout: { ...p.layout, cols: 5 } as never });
    expect(five.fillets[0]!.points).toHaveLength(20);
    const two = run(five, { type: 'updatePattern', id: p.id, layout: { ...p.layout, cols: 2 } as never });
    expect(two.fillets[0]!.points).toHaveLength(8);
    const apart = run(five, { type: 'deletePattern', id: p.id, keep: true });
    expect(areas(apart)).toHaveLength(5);
    for (const a of areas(apart)) expect(a).toBeCloseTo(full, 1);
  });
  it('a corner picked on a copy rounds that corner everywhere', () => {
    const doc = run(start, row(Object.keys(start.sketch.curves), 3, 40));
    const copy = `${corners[1]}~${doc.patterns[0]!.id}.2.0`;
    const next = run(doc, { type: 'addFillet', kind: 'chamfer', size: 2, points: [copy] });
    for (const a of areas(next)) expect(a).toBeCloseTo(198, 4);
    expect(areas(run(next, { type: 'deleteFillet', id: next.fillets[0]!.id }))).toEqual(areas(doc));
  });
  it('a pattern cut by its original still cuts every copy', () => {
    const key = findLoops(rounded, true).find((l) => !l.key.includes('~'))!.key;
    const doc = run(rounded, { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 5 } } as unknown as Command);
    expect(findLoops(doc, true).map((l) => l.key)).toContain(doc.steps[0]!.profiles[0]!.key);
  });
  it('trimming a rounded corner of the original trims the copies', () => {
    const arc = `${rounded.fillets[0]!.id}:${corners[0]}`;
    const cut = run(rounded, { type: 'trimCurve', id: arc, x: 0.6, y: 0.6 });
    expect(areas(cut)).toHaveLength(0);
    expect(cut.fillets[0]!.points).toHaveLength(9);
    expect(errorOf(rounded, { type: 'trimCurve', id: `${arc}~${rounded.patterns[0]!.id}.1.0`, x: 40.6, y: 0.6 })).toMatch(/Pattern1/);
  });
  it('saves and opens', () => {
    const again = parseDocument(serializeDocument(rounded));
    expect(again).toEqual(rounded);
  });
});

describe('node edits', () => {
  it('a node on a line with a size keeps the size between its old ends', () => {
    let doc = run(start, dim(bottom), { type: 'insertNodes', at: [{ curveId: bottom, t: 0.5 }] });
    expect(dims(doc)).toHaveLength(1);
    expect(areas(doc)[0]).toBeCloseTo(200, 6);
    doc = run(doc, { type: 'setDimension', id: dims(doc)[0]!.id, value: 26 });
    expect(areas(doc)[0]).toBeGreaterThan(230);
  });
  it('deleting a node drops the sizes that no longer hold and moves nothing', () => {
    const doc = run(start, dim(bottom), dim(right), { type: 'deleteNodes', ids: [corners[2]!] });
    expect(areas(doc)[0]).toBeCloseTo(100, 6);
    expect(doc.sketch.points[corners[1]!]).toMatchObject({ x: 20, y: 0 });
  });
  it('a corner that comes apart or turns into a curve is no longer rounded', () => {
    const rounded = run(start, { type: 'addFillet', kind: 'fillet', size: 2, points: corners });
    expect(run(rounded, { type: 'breakNodes', ids: [corners[0]!] }).fillets[0]!.points).toHaveLength(3);
    expect(run(rounded, { type: 'convertCurves', ids: [bottom], to: 'curve' }).fillets[0]!.points).toHaveLength(2);
  });
});

describe('sizes from variables', () => {
  it('a dimension and a corner follow a variable', () => {
    let doc = run(start, variable('wall', '20'), dim(bottom));
    const d = dims(doc)[0]!;
    doc = run(doc, { type: 'setDimension', id: d.id, value: 20, expr: 'wall' }, { type: 'addFillet', kind: 'dogbone', size: 1, expr: 'wall / 10', points: [corners[0]!] });
    const wall = doc.variables[0]!;
    const next = run(doc, { type: 'updateVariable', id: wall.id, value: 40, text: '40' } as unknown as Command);
    expect(dims(next)[0]).toMatchObject({ value: 40, expr: 'wall' });
    expect(next.fillets[0]).toMatchObject({ size: 2, expr: 'wall / 10' });
    expect(areas({ ...next, fillets: [] })[0]).toBeCloseTo(400, 4);
    expect(errorOf(next, { type: 'deleteVariable', id: wall.id } as Command)).toMatch(/used by a dimension, a dog bone/);
    const renamed = run(next, { type: 'updateVariable', id: wall.id, name: 'width' } as unknown as Command);
    expect(dims(renamed)[0]!.expr).toBe('width');
    expect(parseDocument(serializeDocument(renamed)).fillets[0]!.expr).toBe('width / 10');
    const listed = listParameters(renamed).filter((p) => p.owner === 'Drawing');
    expect(listed.map((p) => [p.label, p.value, p.expr])).toEqual([['Distance 1', 40, 'width'], ['Dog bone 1', 4, 'width / 10']]);
    expect(run(renamed, listed[1]!.set(3)).fillets[0]).toMatchObject({ size: 1.5 });
    expect(run(renamed, listed[1]!.set(3)).fillets[0]!.expr).toBeUndefined();
  });
  it('a variable that makes a corner too big is refused', () => {
    const doc = run(start, variable('r', '2'), { type: 'addFillet', kind: 'fillet', size: 2, expr: 'r', points: corners });
    expect(errorOf(doc, { type: 'updateVariable', id: doc.variables[0]!.id, text: '9' } as unknown as Command)).toMatch(/^Fillet: Too big/);
  });
});

describe('nesting', () => {
  it('parts keep their sizes and corners when they are moved, turned and copied', () => {
    const doc = run(start, { type: 'addFillet', kind: 'fillet', size: 2, points: corners }, dim(bottom), { type: 'addDimension', kind: 'distance', refs: [corners[1]!, 'yAxis'] } as Command);
    const ids = Object.keys(doc.sketch.curves);
    const sheets = { box: { minX: 0, minY: 0, maxX: 200, maxY: 200 }, count: 1, active: 0, pitch: 220 };
    const next = run(doc, { type: 'applyNest', sheets: sheets as never, moves: [
      { ids, m: [0, -1, 1, 0, 100, 50], copy: false },
      { ids, m: [1, 0, 0, 1, 20, 120], copy: true },
    ] });
    expect(areas(next)).toHaveLength(2);
    for (const a of areas(next)) expect(a).toBeCloseTo(200 - (4 - Math.PI) * 4, 1);
    expect(dims(next).map((d) => d.value)).toEqual([20]);
    // Still a rectangle that follows its size.
    const wide = run(next, { type: 'setDimension', id: dims(next)[0]!.id, value: 25 });
    expect(Math.max(...areas(wide))).toBeCloseTo(250 - (4 - Math.PI) * 4, 1);
  });
});
