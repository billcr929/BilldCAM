// Faults found in the 12-22 bug hunt, each as the job that showed it.

import { describe, expect, it } from 'vitest';
import { distToSegment, type Vec } from '../core/geometry';
import type { BilldDocument, Material, Toolpath } from '../core/model';
import { createDocument } from '../core/model';
import { findLoops, pointInPolygon } from '../core/regions';
import { exportGcode, postJob, simPrograms } from './export';
import { APPROACH, MoveList, passDepths } from './moves';
import { parseDocument, serializeDocument } from '../core/file';
import { depthsForShapes, planCam } from './plan';
import { camModel } from './recognize';
import { createGrid, simulate } from './sim';
import { defaultStockSize } from './stock';
import { HARD_MAPLE, IN, centredStock, coasterSketch, coasterWayA, rectCommand, run } from './testJobs';

const keys = (doc: BilldDocument) => findLoops(doc, true).map((l) => l.key);

/** Rectangles, each its own closed shape, extruded 12 mm by one step. */
function parts(...rects: [number, number, number, number][]): BilldDocument {
  const doc = run(createDocument('mm'), ...rects.map((r) => rectCommand(...r)));
  return run(doc, { type: 'addStep', kind: 'extrude', profiles: keys(doc).map((key) => ({ kind: 'shape', key })), start: { kind: 'sketch' }, go: { kind: 'distance', d: 12 } });
}

function acceptAll(doc: BilldDocument): BilldDocument {
  return run(doc, { type: 'acceptToolpaths', toolpaths: planCam(doc).proposals.map((p) => p.spec) });
}

function handMade(doc: BilldDocument, over: Partial<Toolpath>): BilldDocument {
  return run(doc, { type: 'addToolpath', toolpath: { name: 'By hand', op: 'pocket', toolId: 'em250', direction: 'climb', tabs: 0, enabled: true, shapes: [], ...over } });
}

describe('two parts from one Extrude', () => {
  const doc = run(parts([-50, -20, -10, 20], [10, -20, 50, 20]), { type: 'setStock', stock: centredStock(160) });

  it('are cut out by one toolpath that goes round both', () => {
    const done = acceptAll(doc);
    const plan = planCam(done);
    expect(plan.proposals).toEqual([]);
    expect(plan.rows.map((r) => [r.spec.name, r.error])).toEqual([['Extrude1 outline', null]]);
    const cuts = plan.rows[0]!.moves.filter((m) => m.kind === 'cut');
    expect(Math.min(...cuts.map((m) => m.x))).toBeCloseTo(-50 - IN / 8, 1);
    expect(Math.max(...cuts.map((m) => m.x))).toBeCloseTo(50 + IN / 8, 1);
    // It never crosses between them while cutting.
    expect(cuts.some((m) => Math.abs(m.x) < 5)).toBe(false);
  });

  it('get no more tabs than the smaller one has room for', () => {
    const mixed = run(parts([-100, -100, 40, 100], [60, -15, 90, 15]), { type: 'setStock', stock: centredStock(260) });
    expect(planCam(acceptAll(mixed)).rows.map((r) => r.error)).toEqual([null]);
  });

  it('are refused when the bit doesn’t fit between them', () => {
    const close = run(parts([-50, -20, -2, 20], [2, -20, 50, 20]), { type: 'setStock', stock: centredStock(160) });
    expect(planCam(close).proposals[0]!.error).toBe('The bit doesn’t fit between the parts');
  });

  it('stay two toolpaths when one stands inside the other', () => {
    const ring = run(createDocument('mm'), rectCommand(-60, -60, 60, 60), rectCommand(-40, -40, 40, 40), rectCommand(-15, -15, 15, 15));
    const [outer, hole, inner] = [...findLoops(ring, true)].sort((a, b) => b.area - a.area).map((l) => l.key) as [string, string, string];
    const both = run(
      ring,
      { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'area', key: outer, holes: [hole] }, { kind: 'shape', key: inner }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 12 } },
      { type: 'setStock', stock: centredStock(160) },
    );
    const outlines = planCam(acceptAll(both)).rows.filter((r) => r.feature?.kind === 'outline');
    expect(outlines.map((r) => r.error)).toEqual([null, null]);
  });
});

describe('toolpaths and the edge of the stock', () => {
  const at = (x: number) => {
    const doc = run(createDocument('mm'), rectCommand(x, -20, x + 40, 20));
    return handMade(run(doc, { type: 'setStock', stock: centredStock(100, { thickness: { kind: 'custom', t: 12 } }) }), { shapes: keys(doc), cutDepth: 3 });
  };
  it('says nothing when it is all inside, right up to the edge', () => {
    for (const x of [-20, 10, -50]) {
      const row = planCam(at(x)).rows[0]!;
      expect([row.error, row.warning]).toEqual([null, undefined]);
    }
  });
  it('warns when part of it runs off', () => {
    const doc = at(30);
    expect(planCam(doc).rows[0]).toMatchObject({ error: null, warning: 'Part of it is outside the stock' });
    expect(typeof postJob(doc, planCam(doc), 'x')).toBe('object');
  });
  it('gives no G-code when all of it is off', () => {
    const doc = at(60);
    expect(postJob(doc, planCam(doc), 'x')).toBe('By hand: It’s outside the stock');
  });
});

describe('stock size to start from', () => {
  const size = (doc: BilldDocument) => defaultStockSize(doc, camModel(doc));
  it('follows the outline of a single part', () => {
    const { outer } = coasterSketch();
    expect(size(coasterWayA())).toEqual({ kind: 'shape', key: outer, margin: 0.5 * IN });
  });
  it('covers every part', () => {
    const m = 0.5 * IN;
    expect(size(parts([-50, -20, -10, 20], [10, -30, 80, 20]))).toEqual({ kind: 'box', minX: -50 - m, minY: -30 - m, maxX: 80 + m, maxY: 20 + m });
  });
  it('covers every shape when nothing is built yet', () => {
    const doc = run(createDocument('mm'), rectCommand(0, 0, 40, 40), rectCommand(60, 0, 70, 10));
    expect(size(doc)).toMatchObject({ kind: 'box', minX: -0.5 * IN, maxX: 70 + 0.5 * IN });
  });
  it('leaves out shapes the model doesn’t use', () => {
    const doc = run(coasterWayA(), rectCommand(300, 0, 310, 10));
    expect(size(doc)?.kind).toBe('shape');
  });
  it('is left empty with nothing drawn', () => {
    expect(size(createDocument())).toBeNull();
  });
});

describe('depths filled in for picked shapes', () => {
  const { inner } = coasterSketch();
  const thick = (modelAt: 'top' | 'bottom', name?: string) => {
    let doc = run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN, { thickness: { kind: 'custom', t: 0.75 * IN }, modelAt }) });
    if (name) doc = run(doc, { type: 'renameStep', id: doc.steps[1]!.id, name });
    const depths = depthsForShapes(doc, planCam(doc), [inner])!;
    doc = handMade(doc, { shapes: [inner], ...depths });
    return { depths, row: planCam(doc).rows[0]! };
  };
  it('reach the pocket floor when extra stock is on top', () => {
    const { depths, row } = thick('bottom');
    expect(depths).toEqual({ cutDepthExpr: 'Stock.top - Pocket1.bottom' });
    expect(row.error).toBeNull();
    expect(row.depth).toBeCloseTo(0.45 * IN, 6);
  });
  it('still use the pocket’s depth when it starts at the stock top', () => {
    expect(thick('top').depths).toEqual({ cutDepthExpr: 'Pocket1.depth' });
  });
  it('are plain numbers when equations can’t use the pocket’s name', () => {
    const { depths, row } = thick('top', 'Drip-tray');
    expect(depths.cutDepthExpr).toBeUndefined();
    expect(depths.cutDepth).toBeCloseTo(0.2 * IN, 6);
    expect(row.error).toBeNull();
  });
});

describe('names in equations', () => {
  const doc = handMade(run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN) }), { shapes: [coasterSketch().inner], cutDepthExpr: 'Pocket1.depth / 2 + 1mm' });
  const [extrude, cut] = doc.steps.map((s) => s.id) as [string, string];

  it('follow a feature that is renamed', () => {
    const next = run(doc, { type: 'renameStep', id: cut, name: 'Drip tray' });
    expect(next.toolpaths[0]!.cutDepthExpr).toBe('Driptray.depth / 2 + 1mm');
    expect(planCam(next).rows[0]!.depth).toBeCloseTo(0.1 * IN + 1, 6);
  });
  it('can’t be given one that equations can’t read', () => {
    expect(() => run(doc, { type: 'renameStep', id: cut, name: 'Drip-tray' })).toThrow('Pocket1 is used by By hand; use only letters, numbers and _');
    // Nothing uses this one, so any name will do.
    expect(run(doc, { type: 'renameStep', id: extrude, name: 'Base-plate' }).steps[0]!.name).toBe('Base-plate');
  });
  it('belong to one feature: spaces and capitals don’t tell two apart', () => {
    for (const name of ['Pocket 1', 'pocket1']) expect(() => run(doc, { type: 'renameStep', id: extrude, name })).toThrow('already used');
    expect(() => run(doc, { type: 'renameStep', id: extrude, name: 'stock' })).toThrow('already used');
    expect(run(doc, { type: 'renameStep', id: cut, name: 'Pocket 1' }).steps[1]!.name).toBe('Pocket 1');
  });
  it('stay apart when BilldCAM names the next feature', () => {
    const named = run(doc, { type: 'renameStep', id: extrude, name: 'pocket2' });
    const next = run(named, { type: 'addStep', kind: 'cut', profiles: [{ kind: 'shape', key: coasterSketch().inner }], start: { kind: 'top' }, go: { kind: 'distance', d: 1 } });
    expect(next.steps[2]!.name).toBe('Pocket3');
  });
  it('stop the toolpath when an older job has two alike', () => {
    const old = { ...doc, steps: doc.steps.map((s) => (s.id === extrude ? { ...s, name: 'Pocket 1' } : s)) };
    expect(planCam(old).rows[0]!.error).toBe('Cut depth: No value called Pocket1.depth');
  });
});

describe('one file with bit changes', () => {
  it('pauses once per change, after the spindle stops, and never loads a bit itself (Bill 12-28)', () => {
    let doc = acceptAll(run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN) }));
    doc = run(doc, { type: 'updateToolpath', id: doc.toolpaths[1]!.id, patch: { toolId: 'em125' } });
    const b = doc.stock!.material.tools.find((x) => x.id === doc.toolpaths[1]!.toolId)!;
    const single = exportGcode(doc, planCam(doc), 'x', 'single');
    if (typeof single === 'string') throw new Error(single);
    const text = single[0]!.text;
    expect(text).not.toMatch(/M6|G43 H/);
    expect(text.match(/M0\n/g)).toHaveLength(1);
    expect(text).toMatch(new RegExp(`M5\\n[^\\n]*\\( Change to T${b.number} [^)]*\\)\\nN\\d+ M0\\n`));
    const perBit = exportGcode(doc, planCam(doc), 'x', 'perBit');
    if (typeof perBit === 'string') throw new Error(perBit);
    expect(perBit.map((f) => f.text).join('')).not.toMatch(/M6|G43|M0\n/);
  });
});


describe('surfacing', () => {
  it('leaves nothing standing at the corners of the stock', () => {
    const doc = run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN, { thickness: { kind: 'custom', t: 0.6 * IN }, modelAt: 'bottom' }) });
    const only = run(doc, { type: 'acceptToolpaths', toolpaths: planCam(doc).proposals.filter((p) => p.feature?.kind === 'surface').map((p) => p.spec) });
    const plan = planCam(only);
    const st = plan.stock;
    if (typeof st === 'string') throw new Error(st);
    const job = postJob(only, plan, 'x');
    if (typeof job === 'string') throw new Error(job);
    const grid = createGrid(st, st.bottom, st.top, 0.1);
    expect(typeof simulate(grid, simPrograms(job), st.zero)).not.toBe('string');
    const highest = grid.h.reduce((a, b) => Math.max(a, b), -Infinity);
    expect(highest).toBeCloseTo(plan.rows[0]!.feature!.bottom, 2);
    // It goes past the edge by less than a third of the bit's radius more than it has to.
    const over = Math.max(...plan.rows[0]!.moves.map((m) => m.x)) + IN / 8 - st.maxX;
    expect(over).toBeLessThan((0.35 * IN) / 8);
  });
});

describe('tabs between parts close together', () => {
  const D = IN / 4;

  /** Cut the job, then count the parts still tied to the edge of the stock just above its bottom. */
  function stillHeld(doc: BilldDocument, rects: [number, number, number, number][]): { held: number; errors: string[]; gouged: boolean } {
    const plan = planCam(doc);
    const errors = plan.rows.flatMap((r) => (r.error ? [r.error] : []));
    if (errors.length) return { held: 0, errors, gouged: false };
    const st = plan.stock;
    if (typeof st === 'string') throw new Error(st);
    const job = postJob(doc, plan, 'x');
    if (typeof job === 'string') throw new Error(job);
    const g = createGrid(st, st.bottom, st.top, 0.25);
    const ran = simulate(g, simPrograms(job), st.zero);
    if (typeof ran === 'string') throw new Error(ran);
    const wood = (k: number) => g.h[k]! > st.bottom + 1;
    const seen = new Uint8Array(g.nx * g.ny);
    const todo: number[] = [];
    const visit = (i: number, j: number) => {
      const k = j * g.nx + i;
      if (i < 0 || j < 0 || i >= g.nx || j >= g.ny || seen[k] || !wood(k)) return;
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
    const at = (x: number, y: number) => Math.round((y - g.y0) / g.cell) * g.nx + Math.round((x - g.x0) / g.cell);
    const held = rects.filter(([a, b, c, d]) => seen[at((a + c) / 2, (b + d) / 2)]).length;
    const gouged = rects.some(([a, b, c, d]) => {
      for (let x = a + 0.4; x < c - 0.4; x += 0.5) for (let y = b + 0.4; y < d - 0.4; y += 0.5) if (g.h[at(x, y)]! < st.top - 1e-3) return true;
      return false;
    });
    return { held, errors, gouged };
  }

  const apart = (gap: number): [number, number, number, number][] => [[-40 - gap / 2, -25, -gap / 2, 25], [gap / 2, -25, 40 + gap / 2, 25]];
  const separate = (rects: [number, number, number, number][]) => {
    const doc = run(createDocument('mm'), ...rects.map((r) => rectCommand(...r)));
    return run(doc, ...keys(doc).map((key) => ({ type: 'addStep' as const, kind: 'extrude' as const, profiles: [{ kind: 'shape' as const, key }], start: { kind: 'sketch' as const }, go: { kind: 'distance' as const, d: 12 } })));
  };
  const grid3 = (gap: number) => {
    const p = 40 + gap;
    return [-1, 0, 1].flatMap((i) => [-1, 0, 1].map((j) => [i * p - 20, j * p - 20, i * p + 20, j * p + 20] as [number, number, number, number]));
  };
  const cutOut = (doc: BilldDocument, size = 200) => acceptAll(run(doc, { type: 'setStock', stock: centredStock(size) }));
  for (const times of [1.1, 1.5, 1.9]) {
    // Bill (12-28): toolpaths run on their own, so only one toolpath's own parts share tabs; separate ones cut through each other's.
    for (const [how, make] of [['one Extrude', (r: [number, number, number, number][]) => parts(...r)]] as const) {
      it(`${times} bit widths, ${how}: both cuts lift over the same tab`, () => {
        const rects = apart(times * D);
        const doc = cutOut(make(rects));
        expect(stillHeld(doc, rects)).toEqual({ held: 2, errors: [], gouged: false });
        // Along the gap, each side must leave the same stretches of wood.
        const plan = planCam(doc);
        const gapCuts = plan.rows.flatMap((r) => r.moves.flatMap((m, i) => {
          const a = r.moves[i - 1];
          return a && m.kind === 'cut' && Math.abs(m.x) < times * D / 2 && Math.abs(a.x) < times * D / 2 ? [{ x: m.x, lo: Math.min(a.y, m.y), hi: Math.max(a.y, m.y), z: Math.max(a.z, m.z) }] : [];
        }));
        const bottom = Math.min(...gapCuts.map((c) => c.z));
        const through = (left: boolean, y: number) => gapCuts.some((c) => (c.x < 0) === left && c.z < bottom + 0.01 && y >= c.lo && y <= c.hi);
        let tabs = 0;
        for (let y = -24; y <= 24; y += 0.5) {
          const both = [through(true, y), through(false, y)];
          if (!both[0] || !both[1]) tabs++;
          if (!both[0] !== !both[1]) {
            // Only a sample beside the end of a tab may differ.
            expect([y - 1.5, y + 1.5].some((q) => through(true, q) && through(false, q))).toBe(true);
          }
        }
        expect(tabs).toBeGreaterThan(0);
      });
    }
  }

  it('hold every part of a tight nest in one toolpath, with side finish passes too', () => {
    const rects = grid3(D + IN / 8);
    let doc = cutOut(parts(...rects));
    expect(stillHeld(doc, rects)).toEqual({ held: 9, errors: [], gouged: false });
    for (const t of doc.toolpaths) doc = run(doc, { type: 'updateToolpath', id: t.id, patch: { sideFinish: { passes: 1, step: 0.4, reverse: true } } });
    expect(stillHeld(doc, rects)).toEqual({ held: 9, errors: [], gouged: false });
  });

  it('of the cut-out next door are cut through: its tabs, on or off, change nothing here (Bill 12-28)', () => {
    const rects = grid3(D + IN / 8);
    const doc = cutOut(separate(rects));
    const before = planCam(doc).rows;
    expect(before.every((r) => !r.error)).toBe(true);
    for (const patch of [{ enabled: false }, { tabs: 0 }, { tabs: 7, tabWidth: 9 }]) {
      const after = planCam(run(doc, { type: 'updateToolpath', id: doc.toolpaths[0]!.id, patch })).rows;
      for (let i = 1; i < before.length; i++) {
        expect(after[i]!.moves).toEqual(before[i]!.moves);
        expect(after[i]!.error).toBeNull();
      }
    }
  });

  it('hold a part that is cleared to less than a tab’s height', () => {
    const rects: [number, number, number, number][] = [[-20, -20, 20, 20]];
    // Thin parts at the bottom of a 12 mm board: the whole top is cleared off first.
    for (const thin of [2, 1.2]) {
      let doc = run(createDocument('mm'), rectCommand(...rects[0]!));
      doc = run(doc, { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: keys(doc)[0]! }], start: { kind: 'sketch' }, go: { kind: 'distance', d: thin } });
      doc = acceptAll(run(doc, { type: 'setStock', stock: centredStock(100, { thickness: { kind: 'custom', t: 12 }, modelAt: 'bottom' }) }));
      expect(doc.toolpaths.map((t) => [t.op, t.tabs > 0])).toEqual([['pocket', false], ['profileOutside', true]]);
      const { held, errors } = stillHeld(doc, rects);
      expect({ held, errors }).toEqual({ held: 1, errors: [] });
    }
  });

  it('don’t matter for a part that is off the stock', () => {
    const doc = cutOut(parts([-60, -20, -20, 20], [100, -20, 140, 20]), 160);
    expect(planCam(doc).rows.map((r) => [r.error, r.warning])).toEqual([[null, 'Part of it is outside the stock']]);
  });

  it('are the same whether suggested or accepted', () => {
    const rects = grid3(D + IN / 8);
    const doc = run(separate(rects), { type: 'setStock', stock: centredStock(200) });
    const first = planCam(doc).proposals;
    const some = run(doc, { type: 'acceptToolpaths', toolpaths: first.slice(0, 4).map((p) => p.spec) });
    expect(planCam(some).proposals.map((p) => p.error)).toEqual(Array(5).fill(null));
  });
});

it('doesn’t call a part loose that has no stock under it', () => {
  const doc = run(createDocument('mm'), rectCommand(-60, -20, -20, 20), rectCommand(60, -20, 100, 20));
  const two = run(doc, { type: 'addStep', kind: 'extrude', profiles: keys(doc).map((key) => ({ kind: 'shape', key })), start: { kind: 'sketch' }, go: { kind: 'distance', d: 12 } }, { type: 'setStock', stock: centredStock(100, { size: { kind: 'box', minX: -80, minY: -40, maxX: 20, maxY: 40 } }) });
  expect(planCam(two).proposals.map((r) => [r.error, r.warning])).toEqual([[null, 'Part of it is outside the stock']]);
});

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

describe('a hole through a pocket’s floor that nothing cuts', () => {
  const pocket = rectCommand(-30, -20, 30, 20);
  const hole = rectCommand(-5, -5, 5, 5);
  let doc = run(createDocument('mm'), rectCommand(-50, -40, 50, 40), pocket, hole);
  const [part, open, through] = findLoops(doc, true).map((l) => l.key);
  doc = run(
    doc,
    { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: part! }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 12 } },
    { type: 'addStep', kind: 'cut', profiles: [{ kind: 'shape', key: open! }], start: { kind: 'top' }, go: { kind: 'distance', d: 5 } },
    { type: 'addStep', kind: 'cut', profiles: [{ kind: 'shape', key: through! }], start: { kind: 'top' }, go: { kind: 'through' } },
    { type: 'setStock', stock: centredStock(170) },
  );
  doc = run(doc, { type: 'acceptToolpaths', toolpaths: planCam(doc).proposals.map((p) => p.spec) });
  const warnings = (d: BilldDocument) => planCam(d).rows.filter((r) => r.spec.enabled).map((r) => [r.spec.name, r.error, r.warning]);
  const cutout = doc.toolpaths.find((t) => t.name === 'Cutout1')!;
  const says = 'Leaves the wood in Cutout1 standing: no toolpath cuts it';

  it('says nothing while the hole has its toolpath', () => {
    expect(warnings(doc)).toEqual([['Pocket1', null, undefined], ['Cutout1', null, undefined], ['Extrude1 outline', null, undefined]]);
  });
  it('is said on the pocket when that toolpath is off, or gone', () => {
    const rest = [['Pocket1', null, says], ['Extrude1 outline', null, undefined]];
    expect(warnings(run(doc, { type: 'updateToolpath', id: cutout.id, patch: { enabled: false } }))).toEqual(rest);
    expect(warnings(run(doc, { type: 'deleteToolpath', id: cutout.id }))).toEqual(rest);
  });
  it('isn’t said when a toolpath made from the shape cuts it', () => {
    const { id: _id, key: _key, ...spec } = cutout;
    void [_id, _key];
    const d = run(doc, { type: 'deleteToolpath', id: cutout.id }, { type: 'addToolpath', toolpath: { ...spec, name: 'By hand', shapes: [through!], cutDepth: 12 } });
    expect(warnings(d).map((w) => w[2])).toEqual([undefined, undefined, undefined]);
  });
});

describe('pass depths (Bill 12-28)', () => {
  it('cut the pass depth typed, with a smaller last pass, unless Even passes is ticked', () => {
    expect(passDepths(0, -12.7, 5.08)).toEqual([-5.08, -10.16, -12.7]);
    passDepths(0, -12.7, 5.08, true).forEach((z, i) => expect(z).toBeCloseTo((-12.7 * (i + 1)) / 3));
    expect(passDepths(0, -10, 5)).toEqual([-5, -10]);
  });

  it('Even passes is kept in the job file and changes only that toolpath', () => {
    const doc = acceptAll(run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN) }));
    const even = run(doc, { type: 'updateToolpath', id: doc.toolpaths[0]!.id, patch: { evenPasses: true } });
    expect(parseDocument(serializeDocument(even)).toolpaths[0]!.evenPasses).toBe(true);
    const [a, b] = [planCam(doc).rows, planCam(even).rows];
    expect(b[0]!.moves).not.toEqual(a[0]!.moves);
    expect(b[1]!.moves).toEqual(a[1]!.moves);
    const deepest = (rows: typeof a) => Math.max(...rows[0]!.moves.flatMap((m, i) => (i && m.kind !== 'rapid' ? [rows[0]!.moves[i - 1]!.z - m.z] : [])));
    expect(deepest(b)).toBeLessThanOrEqual(deepest(a) + 1e-9);
  });
});

describe('rapids (Bill, 1-2: never below the stock top, even where the wood is gone)', () => {
  it('come down only to just above the top, then feed down at the plunge rate', () => {
    const list = new MoveList(10, 0);
    list.travelTo(5, 5, -3 + APPROACH);
    list.plunge(-4);
    expect(list.moves.map((m) => [m.kind, m.z])).toEqual([
      ['rapid', 10],
      ['rapid', APPROACH],
      ['plunge', -4],
    ]);
  });

  it('on every toolpath of every practice job, only straight up below the top', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    for (const f of readdirSync('guide/practice').filter((n) => n.endsWith('.billd'))) {
      const doc = parseDocument(readFileSync(`guide/practice/${f}`, 'utf8'));
      const plan = planCam(doc);
      if (typeof plan.stock === 'string' || plan.two) continue;
      for (const r of plan.rows) {
        r.moves.forEach((m, i) => {
          const a = r.moves[i - 1];
          if (!a || m.kind !== 'rapid') return;
          const up = m.z > a.z && Math.hypot(m.x - a.x, m.y - a.y) < 1e-6;
          if (!up && Math.min(a.z, m.z) < (plan.stock as { top: number }).top - 1e-6) throw new Error(`${f} ${r.spec.name}: rapid below the top at move ${i}`);
        });
      }
    }
  }, 120_000);
});
