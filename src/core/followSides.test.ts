import { describe, expect, it } from 'vitest';
import { applyCommand, type Command } from './commands';
import { parseDocument, serializeDocument } from './file';
import { unreadSettings } from './unread';
import { createDocument, type BilldDocument, type SideSize } from './model';
import { buildModel, modelBounds, sideEdges } from './solid';
import { findAreas, splitLoops } from './areas';
import { findLoops } from './regions';
import { loadSolver } from './solver';
import { moveBoardCommand } from '../cam/boards';
import { planCam } from '../cam/plan';
import { exportBoards } from '../cam/export';
import { centredStock } from '../cam/testJobs';
import { draw, run } from '../safety/jobs';
import { circle, rectangle } from '../safety/shapes';

await loadSolver();

/** The line whose middle is here. */
const lineAt = (doc: BilldDocument, x: number, y: number) =>
  Object.values(doc.sketch.curves).find((c) => {
    if (c.kind !== 'line') return false;
    const [a, b] = [doc.sketch.points[c.a]!, doc.sketch.points[c.b]!];
    return Math.hypot((a.x + b.x) / 2 - x, (a.y + b.y) / 2 - y) < 1e-3;
  })!.id;
const cutStep = (key: string, d: number): Command => ({ type: 'addStep', kind: 'cut', profiles: [{ kind: 'shape', key }], start: { kind: 'top' }, go: { kind: 'distance', d } });
const size = (doc: BilldDocument) => doc.stock!.size as SideSize;
const sideStock = (doc: BilldDocument, edge: string, over: Partial<SideSize> = {}): Command => ({
  type: 'addBoard',
  name: 'Front',
  stock: { ...doc.stock!, thickness: { kind: 'model' }, size: { kind: 'side', edge, turned: false, margin: 0, x: 200, y: 0, w: 0, l: 0, h: 0, curves: [], ...over } },
});
const points = (doc: BilldDocument) => [...new Set(size(doc).curves.flatMap((id) => { const c = doc.sketch.curves[id]!; return c.kind === 'line' ? [c.a, c.b] : []; }))].map((id) => doc.sketch.points[id]!);
const fail = (doc: BilldDocument, cmd: Command) => { const r = applyCommand(doc, cmd); return r.ok ? null : r.error; };

/** A board 100 x 60 x 20 with a stopped groove 30 in from the front edge, X 40 to 60, 8 deep. */
function board(): BilldDocument {
  const a = draw(createDocument('mm'), rectangle(50, 30, 100, 60));
  let doc = run(a.doc, { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: a.key }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 20 } });
  const g = draw(doc, rectangle(50, 10, 20, 40));
  doc = run(g.doc, { ...cutStep(g.key, 8), start: { kind: 'height', z: 20 } } as Command);
  return run(doc, { type: 'setStock', stock: centredStock(1, { size: { kind: 'box', minX: 0, minY: 0, maxX: 100, maxY: 60 }, thickness: { kind: 'model' }, xyZero: { kind: 'anchor', fx: 0, fy: 0 } }) });
}

describe('a part stood on its side', () => {
  it('is as long, thick and tall as the part, with what is cut into that side', () => {
    const doc = run(board(), sideStock(board(), lineAt(board(), 50, 0)));
    expect(size(doc)).toMatchObject({ w: 100, l: 20, h: 60 });
    // The outline stays one shape; the groove's open end is an area of its own.
    expect(findLoops(doc, true).filter((l) => l.curveIds.every((id) => size(doc).curves.includes(id))).map((l) => l.area)).toEqual([2000]);
    expect(findAreas(doc).map((r) => Math.round(r.outer.area * 100) / 100)).toContain(160);
    const plan = planCam(doc);
    expect(plan.stock).toMatchObject({ minX: 200, maxX: 300, minY: 0, maxY: 20, bottom: 0, top: 60 });
    expect(plan.proposals.map((p) => [p.feature!.kind, p.feature!.top, p.feature!.bottom])).toEqual([['pocket', 60, 30]]);
    const b = modelBounds(buildModel(doc))!;
    expect(b.max).toEqual([300, 60, 60]);
  });

  it('turns a quarter, and shows the end of the part', () => {
    const doc = run(board(), sideStock(board(), lineAt(board(), 100, 30), { turned: true, margin: 5 }));
    expect(size(doc)).toMatchObject({ w: 20, l: 60, h: 100 });
    expect(planCam(doc).stock).toMatchObject({ minX: 200, maxX: 230, minY: 0, maxY: 70 });
  });

  it('is cut like any other part, and saves its own G-code', () => {
    let doc = run(board(), sideStock(board(), lineAt(board(), 50, 0)));
    const h = draw(doc, circle(220, 10, 5));
    doc = run(h.doc, cutStep(h.key, 25));
    const model = buildModel(doc);
    expect(model.steps.map((s) => s.error)).toEqual([null, null, null]);
    expect(model.steps[2]).toMatchObject({ top: 60, bottom: 35 });
    const plan = planCam(doc);
    expect(plan.proposals.map((p) => p.feature!.bottom).sort()).toEqual([30, 35]);
    doc = run(doc, { type: 'acceptToolpaths', toolpaths: plan.proposals.map((p) => p.spec) }, { type: 'setActiveBoard', id: doc.boards![0]!.id });
    doc = run(doc, { type: 'acceptToolpaths', toolpaths: planCam(doc).proposals.map((p) => p.spec) });
    const files = exportBoards(doc, 'job', 'single');
    expect(Array.isArray(files) ? files.map((f) => f.name) : files).toEqual(['job-stock-1.tap', 'job-front.tap']);
  });

  it('follows the part, and what is dimensioned from it follows too', () => {
    let doc = run(board(), sideStock(board(), lineAt(board(), 50, 0)));
    const right = points(doc).find((p) => p.x === 300 && p.y === 0)!;
    const h = draw(doc, circle(280, 10, 3));
    const centre = Object.values(h.doc.sketch.curves).find((c) => c.kind === 'circle')!;
    doc = run(h.doc, { type: 'addDimension', kind: 'distanceX', refs: [centre.kind === 'circle' ? centre.center : '', right.id], value: 20 });
    // Make the part 30 longer.
    const ends = Object.values(doc.sketch.points).filter((p) => p.x === 100 && (p.y === 0 || p.y === 60));
    const before = size(doc).curves;
    doc = run(doc, { type: 'movePoints', moves: ends.map((p) => ({ id: p.id, x: 130, y: p.y })) });
    expect(size(doc)).toMatchObject({ w: 130, curves: before });
    expect(doc.sketch.points[right.id]).toMatchObject({ x: 330, y: 0 });
    expect(doc.sketch.points[(centre as { center: string }).center]!.x).toBeCloseTo(310, 6);
    expect(planCam(doc).stock).toMatchObject({ maxX: 330 });
  });

  it('keeps showing the same side when the part is turned', () => {
    let doc = run(board(), sideStock(board(), lineAt(board(), 50, 0)));
    const ids = Object.values(doc.sketch.curves).filter((c) => !size(doc).curves.includes(c.id)).map((c) => c.id);
    const [c, s] = [Math.cos(0.7), Math.sin(0.7)];
    const was = size(doc);
    doc = run(doc, { type: 'transformCurves', ids, m: [c, s, -s, c, -300, 40] });
    expect(size(doc)).toEqual(was);
    // Mirrored, it is still the front edge's side.
    doc = run(doc, { type: 'transformCurves', ids, m: [-1, 0, 0, 1, -700, 0] });
    expect(size(doc)).toMatchObject({ w: 100, l: 20, h: 60 });
  });

  it('says so when the side is gone, and cuts nothing', () => {
    let doc = run(board(), sideStock(board(), lineAt(board(), 50, 0)));
    doc = run(doc, { type: 'deleteCurves', ids: [lineAt(doc, 50, 0)] });
    expect(size(doc).w).toBe(0);
    expect(planCam(doc).stock).toMatch(/pick it again/);
    doc = run(doc, { type: 'removeBoard', id: doc.boards!.find((b) => b.setup === null)!.id });
    expect(Object.values(doc.sketch.curves).filter((c) => doc.layers.find((l) => l.id === c.layerId)!.name === 'Side views')).toEqual([]);
  });

  it('can’t be edited by itself, but moves with its stock', () => {
    const start = run(board(), sideStock(board(), lineAt(board(), 50, 0)));
    const [first] = size(start).curves;
    const own = 'It shows the side of a part; change the part';
    expect(fail(start, { type: 'deleteCurves', ids: [first!] })).toBe(own);
    expect(fail(start, { type: 'transformCurves', ids: [first!], m: [1, 0, 0, 1, 5, 0] })).toBe(own);
    expect(fail(start, { type: 'removeLayer', id: start.sketch.curves[first!]!.layerId })).toBe(own);
    const h = draw(start, circle(220, 10, 5));
    let doc = run(h.doc, cutStep(h.key, 25));
    const cmd = moveBoardCommand(doc, doc.boards!.find((b) => b.setup === null)!.id, 40, 7);
    if (typeof cmd === 'string') throw new Error(cmd);
    doc = run(doc, cmd);
    expect(size(doc)).toMatchObject({ x: 240, y: 7, curves: size(start).curves });
    expect(points(doc).map((p) => p.x).sort((a, b) => a - b)[0]).toBe(240);
    expect(buildModel(doc).steps[2]).toMatchObject({ bottom: 35, error: null });
  });

  it('is saved and opened again as it was', () => {
    const doc = run(board(), sideStock(board(), lineAt(board(), 50, 0), { margin: 3 }));
    const text = serializeDocument(doc);
    expect(parseDocument(text)).toEqual(doc);
    expect(unreadSettings(text, parseDocument(text))).toEqual([]);
  });

  it('is only made from straight edges on the outside of a part', () => {
    const doc = board();
    const edges = sideEdges(doc).map((e) => e.id);
    for (const [x, y] of [[50, 0], [100, 30], [50, 60], [0, 30]] as const) expect(edges).toContain(lineAt(doc, x, y));
    expect(edges).not.toContain(lineAt(doc, 50, 30));
    expect(fail(doc, sideStock(doc, lineAt(doc, 50, 30)))).toBe('Pick a straight edge of a part');
    const side = sideStock(doc, lineAt(doc, 50, 0));
    expect(side.type === 'addBoard' && fail(doc, { type: 'setStock', stock: side.stock })).toBe('Add a side as stock of its own');
  });

  it('leaves curved sides as full wood', () => {
    // A board with a round nose, seen from the front: nothing to pocket.
    const a = draw(createDocument('mm'), {
      ...rectangle(0, 0, 1, 1),
      add: { type: 'addCurves', points: [{ x: 0, y: 0 }, { x: 80, y: 0 }, { x: 80, y: 40 }, { x: 0, y: 40 }, { x: 80, y: 20 }], curves: [{ kind: 'line', a: 0, b: 1 }, { kind: 'arc', center: 4, start: 1, end: 2 }, { kind: 'line', a: 2, b: 3 }, { kind: 'line', a: 3, b: 0 }] },
    });
    let doc = run(a.doc, { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: a.key }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 20 } });
    doc = run(doc, { type: 'setStock', stock: board().stock! });
    doc = run(doc, sideStock(doc, lineAt(doc, 40, 0)));
    expect(size(doc).w).toBeCloseTo(100, 1);
    expect(size(doc).curves).toHaveLength(4);
    expect(planCam(doc).proposals).toEqual([]);
    // The 3D view shows the round.
    expect(buildModel(doc).slabs.length).toBeGreaterThan(20);
  });

  it('follows a part made of one area between crossing shapes when the drawing is flipped', () => {
    const a = draw(createDocument('mm'), rectangle(50, 30, 100, 60));
    const b = draw(a.doc, rectangle(90, 30, 60, 20));
    const ids = Object.keys(b.doc.sketch.curves);
    // The first rectangle without the bite the second takes out of its right side.
    const bitten = splitLoops(b.doc, true).find((l) => Math.abs(l.area - (6000 - 40 * 20)) < 1e-3)!;
    let doc = run(b.doc, { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: bitten.key }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 20 } });
    doc = run(doc, { type: 'setStock', stock: board().stock! });
    doc = run(doc, sideStock(doc, lineAt(doc, 50, 0)));
    const before = size(doc);
    const flipped = run(doc, { type: 'transformCurves', ids, m: [-1, 0, 0, 1, 100, 0] });
    expect(modelBounds(buildModel(flipped))).not.toBeNull();
    expect(size(flipped)).toMatchObject({ w: before.w, l: before.l, h: before.h });
    expect(before).toMatchObject({ w: 100, l: 20, h: 60 });
  });
});
