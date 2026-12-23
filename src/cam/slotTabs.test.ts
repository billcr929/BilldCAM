import { describe, expect, it } from 'vitest';
import { distToSegment, type Vec } from '../core/geometry';
import type { BilldDocument, Material } from '../core/model';
import { createDocument } from '../core/model';
import { findLoops, pointInPolygon } from '../core/regions';
import { postJob, simPrograms } from './export';
import { planCam } from './plan';
import { createGrid, simulate } from './sim';
import { HARD_MAPLE, centredStock, run } from './testJobs';

const keys = (doc: BilldDocument) => findLoops(doc, true).map((l) => l.key);

describe('tabs beside a narrow slot in the part itself', () => {
  const D = 9.525;

  /** A 100 x 80 mm part with a slot in from the back, cut out with a 3/8" bit. */
  function slotted(width: number, deep: number, tabs: number) {
    const w = width / 2;
    const outline: Vec[] = [[-50, -40], [50, -40], [50, 40], [w, 40], [w, 40 - deep], [-w, 40 - deep], [-w, 40], [-50, 40]];
    let doc = run(createDocument('mm'), {
      type: 'addCurves',
      points: outline.map(([x, y]) => ({ x, y })),
      curves: outline.map((_, i) => ({ kind: 'line' as const, a: i, b: (i + 1) % outline.length })),
    });
    const material: Material = {
      ...HARD_MAPLE,
      profileTool: 'em375',
      tools: [...HARD_MAPLE.tools, { id: 'em375', name: '3/8" Flat End Mill', type: 'flat', diameter: D, flutes: 2, number: 3 }],
      cuts: [...HARD_MAPLE.cuts, { toolId: 'em375', rpm: 16000, feed: 1500, plunge: 400, stepdown: 6, stepover: 0.4 }],
    };
    doc = run(
      doc,
      { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: keys(doc)[0]! }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 12 } },
      { type: 'setStock', stock: centredStock(170, { material }) },
    );
    doc = run(doc, { type: 'acceptToolpaths', toolpaths: planCam(doc).proposals.map((p) => ({ ...p.spec, tabs })) });
    return { doc, outline };
  }

  /** Tabs that reach right across the cut, counted on the cut wood along the far side of the cut. */
  function across({ doc, outline }: ReturnType<typeof slotted>): number {
    const plan = planCam(doc);
    expect(plan.rows.map((r) => r.error)).toEqual([null]);
    const st = plan.stock;
    if (typeof st === 'string') throw new Error(st);
    const job = postJob(doc, plan, 'x');
    if (typeof job === 'string') throw new Error(job);
    const g = createGrid(st, st.bottom, st.top, 0.4);
    expect(typeof simulate(g, simPrograms(job), st.zero)).not.toBe('string');
    const wood = new Set<number>();
    g.h.forEach((h, k) => {
      const p: Vec = [g.x0 + (k % g.nx) * g.cell, g.y0 + Math.floor(k / g.nx) * g.cell];
      if (h < st.bottom + 1 || pointInPolygon(p, outline)) return;
      const d = Math.min(...outline.map((a, i) => distToSegment(p, a, outline[(i + 1) % outline.length]!)));
      if (d > 0.8 * D && d < 0.96 * D) wood.add(k);
    });
    let count = 0;
    for (const first of wood) {
      count++;
      const todo = [first];
      wood.delete(first);
      while (todo.length) {
        const k = todo.pop()!;
        for (const j of [-1, 0, 1]) for (const i of [-1, 0, 1]) if (wood.delete(k + j * g.nx + i)) todo.push(k + j * g.nx + i);
      }
    }
    return count;
  }

  for (const [width, deep, tabs] of [[9.6, 40, 4], [10, 40, 4], [12, 40, 4], [12, 60, 4], [12, 60, 6], [16, 40, 6], [20, 60, 4], [25, 40, 4]] as const) {
    it(`${width} mm wide, ${deep} mm deep: all ${tabs} reach the wood outside`, () => {
      expect(across(slotted(width, deep, tabs))).toBe(tabs);
    });
  }
});
