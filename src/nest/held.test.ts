import { describe, expect, it } from 'vitest';
import { pieces } from '../cam/clip';
import { postJob, simPrograms } from '../cam/export';
import { planCam } from '../cam/plan';
import { createGrid, simulate } from '../cam/sim';
import { IN, centredStock, rectCommand, run } from '../cam/testJobs';
import { createDocument, type BilldDocument } from '../core/model';
import { findLoops, pointInPolygon } from '../core/regions';
import { cabinet, nested, settings } from './testJobs';

/** One 4" square, to be nested many times over. */
function square(): BilldDocument {
  const doc = run(createDocument('in'), rectCommand(0, 0, 4 * IN, 4 * IN));
  return run(
    doc,
    { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: findLoops(doc, true)[0]!.key }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 0.5 * IN } },
    { type: 'setStock', stock: centredStock(60 * IN) },
  );
}

/** Cut every sheet from its G-code, then count the parts still tied to the edge of their sheet. */
function heldParts(nestedDoc: BilldDocument, finish: boolean): { held: number; parts: number } {
  let doc = run(nestedDoc, { type: 'acceptToolpaths', toolpaths: planCam(nestedDoc).proposals.map((p) => p.spec) });
  if (finish) for (const t of doc.toolpaths) if (t.op !== 'pocket') doc = run(doc, { type: 'updateToolpath', id: t.id, patch: { sideFinish: { passes: 1, step: 0.3, reverse: false } } });
  let held = 0;
  let parts = 0;
  for (let index = 0; index < doc.sheets!.count; index++) {
    const on = run(doc, { type: 'setActiveSheet', index });
    const plan = planCam(on);
    expect(plan.rows.flatMap((r) => r.error ?? [])).toEqual([]);
    const st = plan.stock;
    if (typeof st === 'string') throw new Error(st);
    const job = postJob(on, plan, 'x');
    if (typeof job === 'string') throw new Error(job);
    const g = createGrid(st, st.bottom, st.top, 0.6);
    const ran = simulate(g, simPrograms(job), st.zero);
    if (typeof ran === 'string') throw new Error(ran);
    const seen = new Uint8Array(g.nx * g.ny);
    const todo: number[] = [];
    const visit = (i: number, j: number) => {
      const k = j * g.nx + i;
      if (i < 0 || j < 0 || i >= g.nx || j >= g.ny || seen[k] || g.h[k]! < st.bottom + 0.5) return;
      seen[k] = 1;
      todo.push(k);
    };
    for (let i = 0; i < g.nx; i++) [0, g.ny - 1].forEach((j) => visit(i, j));
    for (let j = 0; j < g.ny; j++) [0, g.nx - 1].forEach((i) => visit(i, j));
    while (todo.length) {
      const k = todo.pop()!;
      const i = k % g.nx;
      const j = (k - i) / g.nx;
      visit(i + 1, j);
      visit(i - 1, j);
      visit(i, j + 1);
      visit(i, j - 1);
    }
    const outside = plan.rows.filter((r) => r.spec.op === 'profileOutside' && r.region).flatMap((r) => pieces(r.region!));
    for (const part of outside) {
      parts++;
      const outline = part[0]!.map((q): [number, number] => [q.x / 1000, q.y / 1000]);
      const xs = outline.map((q) => q[0]);
      const ys = outline.map((q) => q[1]);
      let tied = 0;
      for (let y = Math.min(...ys); y <= Math.max(...ys); y += 1) {
        for (let x = Math.min(...xs); x <= Math.max(...xs); x += 1) {
          if (seen[Math.round((y - g.y0) / g.cell) * g.nx + Math.round((x - g.x0) / g.cell)] && pointInPolygon([x, y], outline)) tied++;
        }
      }
      if (tied > 100) held++;
    }
  }
  return { held, parts };
}

describe('nested parts stay held by their tabs', () => {
  for (const gap of [0.26, 0.3, 0.375, 0.45]) {
    // At 0.26" there is no room for the finish pass's extra wood.
    for (const finish of gap < 0.3 ? [false] : [false, true]) {
      const how = `${gap}" apart${finish ? ', with a finish pass' : ''}`;
      it(`25 squares ${how}`, () => {
        expect(heldParts(nested(square(), [25], settings(24, 24, { gap: gap * IN })), finish)).toEqual({ held: 25, parts: 25 });
      }, 60000);
      it(`mixed cabinet parts ${how}`, () => {
        expect(heldParts(nested(cabinet(), [8, 4, 5], settings(36, 24, { gap: gap * IN })), finish)).toEqual({ held: 17, parts: 17 });
      }, 60000);
    }
  }
});

it('a part off the stock isn’t called loose', () => {
  const doc = [0, 100].reduce((d, x) => run(d, rectCommand(x * IN, 0, (x + 4) * IN, 4 * IN)), createDocument('in'));
  const profiles = findLoops(doc, true).map((l) => ({ kind: 'shape' as const, key: l.key }));
  const cut = run(
    doc,
    { type: 'addStep', kind: 'extrude', profiles, start: { kind: 'sketch' }, go: { kind: 'distance', d: 0.5 * IN } },
    { type: 'setStock', stock: centredStock(20 * IN) },
  );
  expect(planCam(cut).proposals.map((r) => r.error)).toEqual([null]);
});

it('a part cleared thinner than its tabs isn’t called loose', () => {
  // A 2 mm part at the bottom of a 12 mm board: the whole top is cleared off first.
  let thin = run(createDocument('mm'), rectCommand(-20, -20, 20, 20));
  thin = run(
    thin,
    { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: findLoops(thin, true)[0]!.key }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 2 } },
    { type: 'setStock', stock: centredStock(100, { thickness: { kind: 'custom', t: 12 }, modelAt: 'bottom' }) },
  );
  const outline = planCam(thin).proposals.find((r) => r.spec.op === 'profileOutside')!;
  expect(outline.spec.tabs).toBeGreaterThan(0);
  expect(outline.error).toBeNull();
});
