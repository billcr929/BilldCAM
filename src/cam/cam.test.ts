import { describe, expect, it } from 'vitest';
import type { BilldDocument } from '../core/model';
import { buildModel, topView } from '../core/solid';
import { pointInPolygon } from '../core/regions';
import { findLoops } from '../core/regions';
import { SCALE, areaMm2, minus, offset, sweptByLoops } from './clip';
import { pocketRings } from './pocket';
import { profile, type TabPlan } from './profile';
import { MoveList } from './moves';
import type { Command } from '../core/commands';
import { exportGcode, postJob, simPrograms } from './export';
import { depthsForShapes, planCam, proposalFor, type CamPlan } from './plan';
import { camModel, recognize } from './recognize';
import { resolveStock, type StockBox } from './stock';
import { MATERIALS } from './materials';
import { createGrid, heightAt, simulate, type SimGrid } from './sim';
import { HARD_MAPLE, IN, centredStock, coasterWayA, coasterWayB, rectCommand, run } from './testJobs';
import { createDocument } from '../core/model';
import { parseDocument, serializeDocument } from '../core/file';

const r4 = (v: number) => Math.round(v * 1e4) / 1e4;

/** Stock set and every proposal accepted, as a user pressing OK would. */
function accepted(doc: BilldDocument): BilldDocument {
  const plan = planCam(doc);
  if (!plan.proposals.length) return doc;
  return run(doc, { type: 'acceptToolpaths', toolpaths: plan.proposals.map((p) => p.spec) });
}

/** The model's top at a point, or null where there is no part. */
const tops = new WeakMap<BilldDocument, ReturnType<typeof topView>>();
function modelTop(doc: BilldDocument, x: number, y: number): number | null {
  if (!tops.has(doc)) tops.set(doc, topView(camModel(doc)));
  const level = tops.get(doc)!.find((l) => l.shapes.some((s) => pointInPolygon([x, y], s.outer) && !s.holes.some((h) => pointInPolygon([x, y], h))));
  return level ? level.z : null;
}

function simulateJob(doc: BilldDocument, cell = 0.25): { grid: SimGrid; plan: CamPlan; stock: StockBox } {
  const plan = planCam(doc);
  const stock = plan.stock as StockBox;
  const job = postJob(doc, plan, 'test');
  if (typeof job === 'string') throw new Error(job);
  const grid = createGrid(stock, stock.bottom, stock.top, cell);
  const res = simulate(grid, simPrograms(job), stock.zero);
  if (typeof res === 'string') throw new Error(res);
  return { grid, plan, stock };
}

describe('stock', () => {
  it('needs a stock setup', () => {
    expect(planCam(coasterWayA()).stock).toBe('Set up stock first');
  });

  it('puts the model flush with the top of a thicker board by default, zero on the top', () => {
    const doc = run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN, { thickness: { kind: 'custom', t: 0.75 * IN } }) });
    const s = resolveStock(doc, buildModel(doc)) as StockBox;
    expect([r4(s.bottom), r4(s.top), r4(s.zero.z), r4(s.safe)]).toEqual([r4(-0.25 * IN), r4(0.5 * IN), r4(0.5 * IN), r4(0.7 * IN)]);
  });

  it('refuses stock thinner than the model', () => {
    const doc = run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN, { thickness: { kind: 'custom', t: 0.25 * IN } }) });
    expect(resolveStock(doc, buildModel(doc))).toBe('The stock is thinner than the model');
  });

  it('keeps X/Y zero on its corner when the stock is sized from a shape', () => {
    const base = coasterWayA();
    const outer = findLoops(base, true).sort((a, b) => b.area - a.area)[0]!.key;
    const doc = run(base, {
      type: 'setStock',
      stock: centredStock(1, { size: { kind: 'shape', key: outer, margin: 0.5 * IN }, xyZero: { kind: 'anchor', fx: 0, fy: 0 }, zZero: 'bottom' }),
    });
    const s = resolveStock(doc, buildModel(doc)) as StockBox;
    expect([r4(s.minX), r4(s.maxY), r4(s.zero.x), r4(s.zero.y), r4(s.zero.z)]).toEqual([r4(-2.5 * IN), r4(2.5 * IN), r4(-2.5 * IN), r4(-2.5 * IN), 0]);
  });
});

describe('smart CAM finds the coaster’s features', () => {
  const summary = (doc: BilldDocument) => {
    const model = camModel(doc);
    const stock = resolveStock(doc, model) as StockBox;
    return recognize(doc, model, stock).map((f) => ({ kind: f.kind, top: r4(f.top), bottom: r4(f.bottom), area: Math.round(areaMm2(f.region)), through: f.through }));
  };

  it('built from faces (way A): a pocket and the outline', () => {
    const doc = run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN) });
    const model = camModel(doc);
    const f = recognize(doc, model, resolveStock(doc, model) as StockBox);
    expect(f.map((x) => [x.kind, x.name])).toEqual([
      ['pocket', 'Pocket1'],
      ['outline', 'Extrude1 outline'],
    ]);
    expect(summary(doc)).toEqual([
      { kind: 'pocket', top: 12.7, bottom: 7.62, area: 5351, through: false },
      { kind: 'outline', top: 12.7, bottom: 0, area: 8106, through: true },
    ]);
  });

  it('built by heights (way B): the same pocket and outline', () => {
    const a = run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN) });
    const b = run(coasterWayB(), { type: 'setStock', stock: centredStock(5 * IN) });
    expect(summary(b)).toEqual(summary(a));
  });

  it('way A and way B cut exactly the same moves', () => {
    const moves = (doc: BilldDocument) => planCam(accepted(run(doc, { type: 'setStock', stock: centredStock(5 * IN) }))).rows.map((r) => r.moves);
    expect(moves(coasterWayB())).toEqual(moves(coasterWayA()));
  });

  it('adds a surfacing pass when the model sits at the bottom of a thicker board', () => {
    const doc = run(coasterWayA(), {
      type: 'setStock',
      stock: centredStock(5 * IN, { thickness: { kind: 'custom', t: 0.75 * IN }, modelAt: 'bottom' }),
    });
    expect(summary(doc).map((f) => [f.kind, f.top, f.bottom])).toEqual([
      ['surface', 19.05, 12.7],
      ['pocket', 19.05, 7.62],
      ['outline', 19.05, 0],
    ]);
  });

  it('finds a through hole and a pocket inside a pocket', () => {
    let doc = run(createDocument('in'), rectCommand(-50, -30, 50, 30), rectCommand(-40, -20, 0, 20), rectCommand(-30, -10, -10, 10), rectCommand(15, -10, 35, 10));
    const loops = findLoops(doc, true).sort((a, b) => b.area - a.area);
    const [part, big, , small] = loops.map((l) => l.key) as [string, string, string, string];
    const tiny = loops[2]!.key;
    doc = run(
      doc,
      { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: part }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 18 } },
      { type: 'addStep', kind: 'cut', profiles: [{ kind: 'shape', key: big }], start: { kind: 'top' }, go: { kind: 'distance', d: 5 } },
      { type: 'addStep', kind: 'cut', profiles: [{ kind: 'shape', key: tiny }], start: { kind: 'top' }, go: { kind: 'distance', d: 4 } },
      { type: 'addStep', kind: 'cut', profiles: [{ kind: 'shape', key: small }], start: { kind: 'top' }, go: { kind: 'through' } },
      { type: 'setStock', stock: centredStock(120) },
    );
    expect(summary(doc).map((f) => [f.kind, f.top, f.bottom, f.area])).toEqual([
      ['pocket', 18, 13, 1600],
      ['pocket', 13, 9, 400],
      ['hole', 18, 0, 400],
      ['outline', 18, 0, 6000],
    ]);
    const model = camModel(doc);
    expect(recognize(doc, model, resolveStock(doc, model) as StockBox).map((f) => f.name)).toEqual(['Pocket1', 'Pocket2', 'Cutout1', 'Extrude1 outline']);
  });
});

describe('proposals', () => {
  it('proposes a pocket and an outside profile with 4 tabs, with the material’s bits', () => {
    const plan = planCam(run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN) }));
    expect(plan.rows).toEqual([]);
    expect(plan.proposals.map((p) => [p.spec.name, p.spec.op, p.tool?.name, p.spec.tabs, p.error])).toEqual([
      ['Pocket1', 'pocket', '1/4" Flat End Mill', 0, null],
      ['Extrude1 outline', 'profileOutside', '1/4" Flat End Mill', 4, null],
    ]);
  });

  it('a bit with no numbers says what to enter, and no G-code is written', () => {
    for (const m of MATERIALS) expect(m.cuts).toEqual([]);
    const blank = { ...MATERIALS[0]!, tools: MATERIALS[0]!.tools.map(({ start: _start, ...t }) => t) };
    const stock = centredStock(5 * IN, { material: blank });
    const doc = accepted(run(coasterWayA(), { type: 'setStock', stock }));
    const plan = planCam(doc);
    expect(plan.rows.map((r) => r.error)).toEqual([
      'Enter spindle speed, feed, plunge, pass depth, stepover for 1/4" Flat End Mill',
      'Enter spindle speed, feed, plunge, pass depth for 1/4" Flat End Mill',
    ]);
    expect(postJob(doc, plan, 'x')).toMatch(/^Pocket1: Enter /);
    // Numbers typed on the toolpath itself are enough.
    const tp = doc.toolpaths[1]!;
    const d2 = run(doc, { type: 'updateToolpath', id: tp.id, patch: { rpm: 18000, feed: 1500, plunge: 500, stepdown: 3 } });
    expect(planCam(d2).rows[1]!.error).toBeNull();
  });

  it('cuts with the bit’s starting values until the user’s own numbers for the material', () => {
    const doc = accepted(run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN, { material: MATERIALS[0]! }) }));
    expect(planCam(doc).rows.map((r) => r.error)).toEqual([null, null]);
    expect(planCam(doc).rows[0]!.cut).toEqual(MATERIALS[0]!.tools[0]!.start);
    const mine = run(doc, { type: 'setStock', stock: { ...doc.stock!, material: { ...MATERIALS[0]!, cuts: [{ toolId: 'em250', feed: 1000 }] } } });
    expect(planCam(mine).rows[0]!.cut).toEqual({ ...MATERIALS[0]!.tools[0]!.start, feed: 1000 });
    const own = run(mine, { type: 'updateToolpath', id: mine.toolpaths[0]!.id, patch: { feed: 900 } });
    expect(planCam(own).rows[0]!.cut!.feed).toBe(900);
  });

  it('keeps accepted toolpaths tied to their feature and flags them when it is gone', () => {
    let doc = accepted(run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN) }));
    expect(planCam(doc).proposals).toEqual([]);
    doc = run(doc, { type: 'deleteStep', id: doc.steps[1]!.id });
    const plan = planCam(doc);
    expect(plan.rows.map((r) => [r.spec.name, r.error])).toEqual([
      ['Pocket1', 'What it cut is gone from the model'],
      ['Extrude1 outline', null],
    ]);
    expect(postJob(doc, plan, 'x')).toBe('Pocket1: What it cut is gone from the model');
  });

  it('follows a depth change without being accepted again', () => {
    let doc = accepted(run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN) }));
    doc = run(doc, { type: 'updateStep', id: doc.steps[1]!.id, go: { kind: 'distance', d: 0.25 * IN } });
    const plan = planCam(doc);
    expect(plan.proposals).toEqual([]);
    expect(r4(Math.min(...plan.rows[0]!.moves.map((m) => m.z)))).toBe(r4(0.25 * IN));
  });

  it('says when a bit is too big', () => {
    const doc = run(createDocument('in'), rectCommand(-20, -20, 20, 20), rectCommand(-2, -10, 2, 10));
    const loops = findLoops(doc, true).sort((a, b) => b.area - a.area);
    const d2 = run(
      doc,
      { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: loops[0]!.key }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 10 } },
      { type: 'addStep', kind: 'cut', profiles: [{ kind: 'shape', key: loops[1]!.key }], start: { kind: 'top' }, go: { kind: 'distance', d: 3 } },
      { type: 'setStock', stock: centredStock(60) },
    );
    expect(planCam(d2).proposals[0]!.error).toBe('The bit is too big to fit');
  });

  it('proposes from the material it is given', () => {
    const doc = run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN) });
    const f = planCam(doc).features[0]!;
    expect(proposalFor(f, { ...doc.stock!.material, pocketTool: 'em125' }).toolId).toBe('em125');
  });
});

describe('cutting the coaster, checked by simulating the G-code', () => {
  const doc = accepted(run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN) }));
  const { grid, stock } = simulateJob(doc);
  const tabHeight = doc.stock!.material.tabHeight;

  it('never cuts into the part', () => {
    let worst = Infinity;
    for (let j = 0; j < grid.ny; j++)
      for (let i = 0; i < grid.nx; i++) {
        const x = grid.x0 + i * grid.cell;
        const y = grid.y0 + j * grid.cell;
        let top = modelTop(doc, x, y);
        if (top === null) continue;
        // The model's circle is made of short lines, a hair inside the true one
        // the arcs follow. Right at the pocket wall, go by the true circle.
        const wall = Math.hypot(x, y) - 1.625 * IN;
        if (Math.abs(wall) < 0.02) top = wall < 0 ? 0.3 * IN : 0.5 * IN;
        // The outline's edge cells straddle the wall; skip the last 0.3 mm.
        if (Math.hypot(x, y) > 2 * IN - 0.3) continue;
        worst = Math.min(worst, grid.h[j * grid.nx + i]! - top);
      }
    expect(worst).toBeGreaterThan(-0.01);
  });

  it('clears the whole pocket to its floor', () => {
    let worst = 0;
    for (let j = 0; j < grid.ny; j++)
      for (let i = 0; i < grid.nx; i++) {
        const x = grid.x0 + i * grid.cell;
        const y = grid.y0 + j * grid.cell;
        if (Math.hypot(x, y) > 1.625 * IN - 0.3) continue;
        worst = Math.max(worst, grid.h[j * grid.nx + i]! - 0.3 * IN);
      }
    expect(worst).toBeLessThan(0.01);
  });

  it('leaves the ring at full height', () => {
    expect(heightAt(grid, 1.8 * IN, 0)).toBeCloseTo(0.5 * IN, 5);
  });

  it('cuts all the way round, through the stock except at four tabs', () => {
    // Sample the middle of the cut slot all the way round.
    const rMid = 2 * IN + 0.125 * IN;
    const heights: number[] = [];
    for (let k = 0; k < 720; k++) {
      const a = (k / 720) * 2 * Math.PI;
      heights.push(heightAt(grid, rMid * Math.cos(a), rMid * Math.sin(a))!);
    }
    const through = heights.filter((h) => Math.abs(h - stock.bottom) < 1e-3).length;
    const tabbed = heights.filter((h) => Math.abs(h - (stock.bottom + tabHeight)) < 1e-3).length;
    expect(through + tabbed).toBe(720);
    // Four separate tab runs.
    let runs = 0;
    heights.forEach((h, k) => {
      const prev = heights[(k + 719) % 720]!;
      if (Math.abs(h - stock.bottom) > 1e-3 && Math.abs(prev - stock.bottom) < 1e-3) runs++;
    });
    expect(runs).toBe(4);
  });

  it('leaves the stock outside the cut alone', () => {
    expect(heightAt(grid, 2.45 * IN, 2.45 * IN)).toBeCloseTo(stock.top, 5);
  });
});

describe('angled and domed tabs (Bill, 1-2)', () => {
  const base = accepted(run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN) }));
  const outline = base.toolpaths.find((t) => t.op === 'profileOutside')!;
  const m = base.stock!.material;

  for (const shape of ['angled', 'domed'] as const) {
    it(`${shape}: the bit never stops to lift over a tab, and each tab keeps its width at full height`, () => {
      const doc = run(base, { type: 'updateToolpath', id: outline.id, patch: { tabShape: shape } });
      const { grid, plan, stock } = simulateJob(doc);
      const row = plan.rows.find((r) => r.toolpath?.id === outline.id)!;
      expect(row.error).toBeNull();
      // Below the stock top, no move goes straight up: each climb moves along the cut.
      const moves = row.moves;
      const lifts = moves.filter((b, i) => {
        const a = moves[i - 1];
        return a && b.z > a.z + 1e-6 && b.z < stock.top && Math.hypot(b.x - a.x, b.y - a.y) < 1e-6;
      });
      expect(lifts).toHaveLength(0);
      // The middle of the slot all the way round: four tabs, each full height for its width.
      const rMid = 2 * IN + 0.125 * IN;
      const n = 2880;
      const hs = Array.from({ length: n }, (_, k) => heightAt(grid, rMid * Math.cos((k / n) * 2 * Math.PI), rMid * Math.sin((k / n) * 2 * Math.PI))!);
      const top = stock.bottom + m.tabHeight;
      expect(Math.max(...hs)).toBeCloseTo(top, 2);
      let runs = 0;
      hs.forEach((h, k) => {
        if (h > top - 0.02 && hs[(k + n - 1) % n]! <= top - 0.02) runs++;
      });
      expect(runs).toBe(4);
      const full = hs.filter((h) => h > top - 0.02).length * ((2 * Math.PI * rMid) / n);
      expect(full / 4).toBeGreaterThan(m.tabWidth - 1);
      // Nothing at all is left outside the tabs and their slopes.
      const slope = hs.filter((h) => h > stock.bottom + 0.02).length * ((2 * Math.PI * rMid) / n);
      expect(slope / 4).toBeLessThan(m.tabWidth + 2 * 2 * m.tabHeight + 1);
    });
  }

  it('square tabs cut just as before', () => {
    const plain = planCam(base).rows.find((r) => r.toolpath?.id === outline.id)!.moves;
    const shaped = planCam(run(base, { type: 'updateToolpath', id: outline.id, patch: { tabShape: 'angled' } }));
    const back = run(base, { type: 'updateToolpath', id: outline.id, patch: { tabShape: 'angled' } });
    expect(shaped.rows.find((r) => r.toolpath?.id === outline.id)!.moves).not.toEqual(plain);
    expect(planCam(run(back, { type: 'updateToolpath', id: outline.id, patch: { tabShape: undefined } })).rows.find((r) => r.toolpath?.id === outline.id)!.moves).toEqual(plain);
  });
});

describe('pockets with corners and islands', () => {
  function pocketJob() {
    // A 100 x 60 part with an L-shaped pocket around a 10 x 10 island.
    let doc = run(createDocument('mm'), rectCommand(-50, -30, 50, 30), {
      type: 'addCurves',
      points: [
        { x: -40, y: -20 },
        { x: 40, y: -20 },
        { x: 40, y: 0 },
        { x: 0, y: 0 },
        { x: 0, y: 20 },
        { x: -40, y: 20 },
      ],
      curves: [0, 1, 2, 3, 4, 5].map((i) => ({ kind: 'line' as const, a: i, b: (i + 1) % 6 })),
    }, rectCommand(-25, -10, -15, 0));
    const loops = findLoops(doc, true).sort((a, b) => b.area - a.area);
    doc = run(
      doc,
      { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: loops[0]!.key }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 12 } },
      { type: 'addStep', kind: 'cut', profiles: [{ kind: 'area', key: loops[1]!.key, holes: [loops[2]!.key] }], start: { kind: 'top' }, go: { kind: 'distance', d: 6 } },
      { type: 'setStock', stock: centredStock(110) },
    );
    return accepted(doc);
  }

  it('clears every spot the bit can reach and never gouges', () => {
    const doc = pocketJob();
    const { grid } = simulateJob(doc, 0.2);
    const r = 0.125 * IN;
    let gouge = 0;
    let left = 0;
    for (let j = 0; j < grid.ny; j++)
      for (let i = 0; i < grid.nx; i++) {
        const x = grid.x0 + i * grid.cell;
        const y = grid.y0 + j * grid.cell;
        if (Math.abs(x) > 49.7 || Math.abs(y) > 29.7) continue;
        const top = modelTop(doc, x, y)!;
        const h = grid.h[j * grid.nx + i]!;
        gouge = Math.min(gouge, h - top);
        // Away from inside corners (where a round bit can't reach), the pocket must be at its floor.
        const inPocket = top < 11;
        const nearCorner = [[40, 0], [0, 0], [0, 20], [-40, 20], [-40, -20], [40, -20]].some(([cx, cy]) => Math.hypot(x - cx!, y - cy!) < r + 0.5);
        if (inPocket && !nearCorner) left = Math.max(left, h - top);
      }
    expect(gouge).toBeGreaterThan(-0.01);
    expect(left).toBeLessThan(0.01);
  });

  it('keeps every cutting move inside the area shrunk by the bit radius', () => {
    const plan = planCam(pocketJob());
    const pocketRow = plan.rows.find((r) => r.spec.op === 'pocket')!;
    const r = pocketRow.tool!.diameter / 2;
    for (const m of pocketRow.moves) {
      if (m.kind === 'rapid' || m.z > 12) continue;
      const inside = m.x >= -40 + r - 0.01 && m.x <= 40 - r + 0.01 && m.y >= -20 + r - 0.01 && m.y <= 20 - r + 0.01;
      expect(inside).toBe(true);
      // Never closer to the island than the bit radius.
      const dx = Math.max(-25 - m.x, 0, m.x + 15);
      const dy = Math.max(-10 - m.y, 0, m.y - 0);
      expect(Math.hypot(dx, dy)).toBeGreaterThan(r - 0.01);
    }
  });
});

describe('clip helpers', () => {
  it('works in micrometres', () => expect(SCALE).toBe(1000));
});

describe('toolpaths made by hand', () => {
  const base = run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN) });
  const [inner, outer] = [...findLoops(base, true)].sort((a, b) => a.area - b.area);
  const make = (over: Record<string, unknown>) =>
    run(base, {
      type: 'addToolpath',
      toolpath: { name: 'Mine', op: 'pocket', toolId: 'em250', direction: 'climb', tabs: 0, enabled: true, shapes: [inner!.key], ...over },
    });

  it("Bill's pocket panel: one depth, a finishing stepdown, and side passes at their own feed with a repeat", () => {
    const levels = (d: BilldDocument) => [...new Set(planCam(d).rows[0]!.moves.filter((m) => m.kind === 'cut').map((m) => r4(m.z / IN)))].sort((a, b) => b - a);
    // Multiple depths off: the whole 0.2" in one go.
    expect(levels(make({ cutDepth: 0.2 * IN, singleDepth: true }))).toEqual([0.3]);
    expect(levels(make({ cutDepth: 0.2 * IN })).length).toBeGreaterThan(1);
    // A finishing stepdown with no stepover of its own uses the toolpath's.
    const fin = planCam(make({ cutDepth: 0.2 * IN, bottomFinish: { passes: 1, leave: 0.02 * IN } })).rows[0]!;
    expect(fin.error).toBeNull();
    expect(levels(make({ cutDepth: 0.2 * IN, bottomFinish: { passes: 1, leave: 0.02 * IN } }))).toContain(0.32);
    // Side passes: their moves carry their feed, come after all the roughing, and the repeat goes round once more.
    const side = (repeat: boolean) => planCam(make({ cutDepth: 0.2 * IN, sideFinish: { passes: 2, step: 0.01 * IN, reverse: false, feed: 30 * IN, ...(repeat ? { repeat } : {}) } })).rows[0]!;
    const once = side(false);
    expect(once.error).toBeNull();
    const firstFinish = once.moves.findIndex((m) => m.feed !== undefined);
    expect(firstFinish).toBeGreaterThan(0);
    expect(once.moves.slice(firstFinish).every((m) => m.kind === 'rapid' || m.feed === 30 * IN)).toBe(true);
    expect(once.moves.slice(0, firstFinish).some((m) => m.kind === 'cut' && Math.abs(m.z - 0.3 * IN) < 1e-6)).toBe(true);
    const finishCuts = (r: typeof once) => r.moves.filter((m) => m.feed !== undefined && m.kind === 'cut').length;
    expect(finishCuts(side(true))).toBeGreaterThan(finishCuts(once));
    // The G-code writes the finish feed.
    const slow = make({ cutDepth: 0.2 * IN, sideFinish: { passes: 1, step: 0.01 * IN, reverse: false, feed: 30 * IN } });
    const files = exportGcode(slow, planCam(slow), 't', 'perBit');
    if (typeof files === 'string') throw new Error(files);
    expect(files[0]!.text).toMatch(/F30(\.0*)?\b/);
    // The time shown counts it, and it has the same limit as any other feed.
    const at = (feed?: number) => planCam(make({ cutDepth: 0.2 * IN, sideFinish: { passes: 1, step: 0.01 * IN, reverse: false, ...(feed ? { feed } : {}) } })).rows[0]!;
    expect(at(5 * IN).seconds).toBeGreaterThan(at().seconds + 30);
    expect(at(1e9).error).toBe('Feed is too high');
    // Saved with the job.
    const kept = make({ cutDepth: 0.2 * IN, singleDepth: true, sideFinish: { passes: 1, step: 0.01 * IN, reverse: false, feed: 30 * IN, repeat: true } });
    const back = parseDocument(serializeDocument(kept));
    expect(back.toolpaths[0]).toMatchObject({ singleDepth: true, sideFinish: { feed: 30 * IN, repeat: true } });
  });

  it('says what is missing: shapes, cut depth, room in the stock', () => {
    expect(planCam(make({ shapes: [] })).rows[0]!.error).toBe('Pick the shapes to cut');
    expect(planCam(make({})).rows[0]!.error).toBe('Enter the cut depth');
    // Bill (12-27): a cut may go as deep as typed, into the spoilboard; the safety check knows how far.
    const below = planCam(make({ op: 'profileOutside', shapes: [outer!.key], cutDepth: 0.6 * IN })).rows[0]!;
    expect(below.error).toBeNull();
    expect(below.into).toBeCloseTo(0.1 * IN, 6);
    expect(planCam(make({ shapes: ['nope'], cutDepth: 0.1 })).rows[0]!.error).toBe('A picked shape is gone from the sketch');
  });

  it('tabs go on whenever ticked, with their own width and height, evenly or at picked spots', () => {
    const cutOut = (more: Record<string, unknown>) => {
      const doc = run(make({ cutDepth: 0.2 * IN }), { type: 'addToolpath', toolpath: { name: 'Cut out', op: 'profileOutside', toolId: 'em250', direction: 'climb', tabs: 3, enabled: true, shapes: [outer!.key], cutDepth: 0.5 * IN, stepdown: 0.2 * IN, ...more } });
      return planCam(doc).rows[1]!;
    };
    const bumps = (r: { moves: readonly { kind: string; z: number }[] }, h: number) => {
      const low = Math.min(...r.moves.filter((m) => m.kind !== 'rapid').map((m) => m.z));
      return r.moves.filter((m) => m.kind === 'cut' && Math.abs(m.z - (low + h)) < 0.05).length;
    };
    // Bill's cut stopped 0.005" short of going through, and its tabs were gone.
    const short = cutOut({ cutDepth: 0.495 * IN });
    expect(short.through).toBe(false);
    expect(bumps(short, 0.125 * IN)).toBeGreaterThan(0);
    // Its own height, from the bottom of the board even when the cut goes below it.
    const tall = cutOut({ tabHeight: 0.2 * IN, cutDepth: 0.55 * IN });
    expect(tall.error).toBeNull();
    expect(bumps(tall, 0.25 * IN)).toBeGreaterThan(0);
    // Picked spots: one tab each, nearest spot of the cut.
    const picked = cutOut({ tabPoints: [{ x: 0, y: 2.1 * IN }, { x: 0, y: -2.1 * IN }] });
    expect(picked.error).toBeNull();
    const at = picked.moves.filter((m) => m.kind === 'cut' && m.z > 0.05 && m.z < 0.2 * IN);
    expect(at.length).toBeGreaterThan(0);
    expect(at.every((m) => Math.abs(m.x) < 0.6 * IN)).toBe(true);
    // Tabs are never lost without a word.
    expect(cutOut({ tabPoints: [] }).error).toBe('Pick where the tabs go');
    expect(cutOut({ tabPoints: [{ x: 0, y: 2.1 * IN }, { x: 0, y: 4 * IN }] }).error).toBe('A tab spot is off the cut: pick the tabs again');
  });

  it('pockets a picked shape to the depth typed in, and a hand-made outside profile goes through with tabs', () => {
    let doc = make({ cutDepth: 0.2 * IN });
    doc = run(doc, {
      type: 'addToolpath',
      toolpath: { name: 'Cut out', op: 'profileOutside', toolId: 'em250', direction: 'climb', tabs: 4, enabled: true, shapes: [outer!.key], cutDepth: 0.5 * IN },
    });
    expect(doc.toolpaths.map((t) => [t.name, t.key === t.id])).toEqual([
      ['Mine', true],
      ['Cut out', true],
    ]);
    const plan = planCam(doc);
    expect(plan.rows.map((r) => [r.error, r.through])).toEqual([
      [null, false],
      [null, true],
    ]);
    // Same cut as the smart pocket for the same shape.
    const smart = planCam(accepted(base)).rows[0]!;
    expect(plan.rows[0]!.moves.length).toBe(smart.moves.length);
    const { grid } = simulateJob(doc);
    expect(heightAt(grid, 0, 0)).toBeCloseTo(0.3 * IN, 5);
    expect(heightAt(grid, 1.8 * IN, 0)).toBeCloseTo(0.5 * IN, 5);
  });

  it('start depth and cut depth change a smart toolpath too', () => {
    const doc = accepted(base);
    const id = doc.toolpaths[0]!.id;
    const d2 = run(doc, { type: 'updateToolpath', id, patch: { startDepth: 0.05 * IN, cutDepth: 0.1 * IN } });
    const z = planCam(d2).rows[0]!.moves.filter((m) => m.kind !== 'rapid').map((m) => m.z);
    expect(Math.min(...z)).toBeCloseTo(0.35 * IN, 6);
  });

  it('roughs leaving allowances, then finishes the floor and walls to size', () => {
    const plain = planCam(make({ cutDepth: 0.2 * IN })).rows[0]!;
    const fin = make({ cutDepth: 0.2 * IN, bottomFinish: { passes: 1, leave: 0.01 * IN }, sideFinish: { passes: 2, step: 0.005 * IN, reverse: true } });
    // A floor finish with no stepover of its own uses the toolpath's.
    expect(planCam(make({ cutDepth: 0.2 * IN, bottomFinish: { passes: 1, leave: 0 } })).rows[0]!.error).toBeNull();
    expect(planCam(make({ cutDepth: 0.2 * IN, sideFinish: { passes: 1, reverse: false } })).rows[0]!.error).toBe('Enter the side finish step');
    const d2 = run(fin, { type: 'updateToolpath', id: fin.toolpaths[0]!.id, patch: { bottomFinish: { passes: 1, leave: 0.01 * IN, stepover: 0.2 } } });
    const row = planCam(d2).rows[0]!;
    expect(row.error).toBeNull();
    expect(row.moves.length).toBeGreaterThan(plain.moves.length);
    const cuts = row.moves.filter((m) => m.kind === 'cut');
    // The last wall pass runs on the line: bit edge exactly at the 3.25" wall.
    const last = cuts[cuts.length - 1]!;
    expect(Math.hypot(last.x, last.y) + 0.125 * IN).toBeCloseTo(1.625 * IN, 1);
    // Roughing stopped above the floor; the floor pass went to it.
    const floors = [...new Set(cuts.map((m) => r4(m.z)))].sort((a, b) => a - b);
    expect(floors[0]).toBeCloseTo(0.3 * IN, 4);
    expect(floors).toContain(r4(0.31 * IN));
    const { grid } = simulateJob(d2);
    expect(heightAt(grid, 0, 0)).toBeCloseTo(0.3 * IN, 5);
    expect(heightAt(grid, 1.8 * IN, 0)).toBeCloseTo(0.5 * IN, 5);
  });

  it('picked shapes take their depths from the step that made them, as equations', () => {
    const plan = planCam(base);
    expect(depthsForShapes(base, plan, [inner!.key])).toEqual({ cutDepthExpr: 'Pocket1.depth' });
    expect(depthsForShapes(base, plan, [outer!.key])).toEqual({ cutDepthExpr: 'Stock.thickness' });
    // An equation depth cuts the same as the typed number.
    const a = planCam(make({ cutDepthExpr: 'Pocket1.depth' })).rows[0]!;
    const b = planCam(make({ cutDepth: 0.2 * IN })).rows[0]!;
    expect(a.moves).toEqual(b.moves);
    expect(planCam(make({ cutDepthExpr: 'Pocket1.depth / 2' })).rows[0]!.moves.filter((m) => m.kind === 'cut').every((m) => m.z >= 0.4 * IN - 1e-9)).toBe(true);
    expect(planCam(make({ cutDepthExpr: 'Pocket9.depth' })).rows[0]!.error).toBe('Cut depth: No value called Pocket9.depth');
  });

  it('bottom finish passes share the floor allowance', () => {
    const d = make({ cutDepth: 0.2 * IN, bottomFinish: { passes: 2, leave: 0.02 * IN, stepover: 0.2 } });
    const zs = new Set(planCam(d).rows[0]!.moves.filter((m) => m.kind === 'cut').map((m) => r4(m.z / IN)));
    expect(zs.has(0.32)).toBe(true);
    expect(zs.has(0.31)).toBe(true);
    expect(zs.has(0.3)).toBe(true);
  });
});

describe('safe to run', () => {
  const base = run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN) });
  const [inner] = [...findLoops(base, true)].sort((a, b) => a.area - b.area);
  const stockTop = 0.5 * IN;
  /** Lowest a rapid comes before the toolpath has cut anything. */
  const firstRapidLow = (moves: readonly { kind: string; z: number }[]) => {
    let low = Infinity;
    for (const m of moves) {
      if (m.kind !== 'rapid') break;
      low = Math.min(low, m.z);
    }
    return low;
  };

  it('never rapids into wood: a toolpath starting below the stock top comes down from above it', () => {
    const doc = run(base, {
      type: 'addToolpath',
      toolpath: { name: 'Deep', op: 'pocket', toolId: 'em250', direction: 'climb', tabs: 0, enabled: true, shapes: [inner!.key], startDepth: 0.05 * IN, cutDepth: 0.1 * IN },
    });
    const row = planCam(doc).rows[0]!;
    expect(row.error).toBeNull();
    expect(firstRapidLow(row.moves)).toBeGreaterThanOrEqual(stockTop);
    // Within the toolpath, rapids only come down to just above the last pass it finished.
    let deepest = Infinity;
    for (const m of row.moves) {
      if (m.kind === 'rapid') expect(m.z).toBeGreaterThanOrEqual(Math.min(stockTop, deepest) - 1e-9);
      else deepest = Math.min(deepest, m.z);
    }
  });

  it('a pocket inside a pocket comes down from the stock top, in case its parent is turned off', () => {
    let doc = run(createDocument('in'), rectCommand(-50, -30, 50, 30), rectCommand(-40, -20, 0, 20), rectCommand(-30, -10, -10, 10));
    const [part, big, tiny] = findLoops(doc, true).sort((a, b) => b.area - a.area).map((l) => l.key) as [string, string, string];
    doc = run(
      doc,
      { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: part }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 18 } },
      { type: 'addStep', kind: 'cut', profiles: [{ kind: 'shape', key: big }], start: { kind: 'top' }, go: { kind: 'distance', d: 5 } },
      { type: 'addStep', kind: 'cut', profiles: [{ kind: 'shape', key: tiny }], start: { kind: 'top' }, go: { kind: 'distance', d: 9 } },
      { type: 'setStock', stock: centredStock(120) },
    );
    const inside = planCam(doc).proposals.find((p) => p.feature!.top < 18 - 1e-6)!;
    expect(inside.error).toBeNull();
    expect(firstRapidLow(inside.moves)).toBeGreaterThanOrEqual(18);
  });

  it('climb milling with a clockwise spindle: clockwise around a part, counter-clockwise inside a pocket', () => {
    const rows = planCam(accepted(base)).rows;
    const signedArea = (pts: readonly { x: number; y: number }[]) => pts.reduce((s, a, i) => s + a.x * pts[(i + 1) % pts.length]!.y - pts[(i + 1) % pts.length]!.x * a.y, 0) / 2;
    const firstLoop = (moves: readonly { kind: string; x: number; y: number; z: number }[]) => {
      const i = moves.findIndex((m) => m.kind === 'cut');
      const z = moves[i]!.z;
      const loop = [];
      for (let k = i; k < moves.length && moves[k]!.kind === 'cut' && moves[k]!.z === z; k++) loop.push(moves[k]!);
      return loop;
    };
    expect(signedArea(firstLoop(rows[0]!.moves))).toBeGreaterThan(0); // pocket ring
    expect(signedArea(firstLoop(rows[1]!.moves))).toBeLessThan(0); // outline
  });

  it('won’t cut out a part when the bit would gouge a neighbour closer than its width', () => {
    let doc = run(createDocument('in'), rectCommand(0, 0, 40, 40), rectCommand(44, 0, 84, 40));
    const [a, b] = findLoops(doc, true).map((l) => l.key) as [string, string];
    doc = run(
      doc,
      { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: a }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 12 } },
      { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: b }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 12 } },
      { type: 'setStock', stock: centredStock(200) },
    );
    const outlines = planCam(doc).proposals.filter((p) => p.spec.op === 'profileOutside');
    expect(outlines.map((p) => p.error)).toEqual(['The bit would cut into the part next to it', 'The bit would cut into the part next to it']);
    // 10 mm apart is fine for a 1/4" bit.
    let far = run(createDocument('in'), rectCommand(0, 0, 40, 40), rectCommand(50, 0, 90, 40));
    const [c, d] = findLoops(far, true).map((l) => l.key) as [string, string];
    far = run(
      far,
      { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: c }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 12 } },
      { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: d }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 12 } },
      { type: 'setStock', stock: centredStock(200) },
    );
    expect(planCam(far).proposals.filter((p) => p.spec.op === 'profileOutside').map((p) => p.error)).toEqual([null, null]);
  });

  it('pocketing a through hole leaves a part standing inside it', () => {
    let doc = run(createDocument('in'), rectCommand(-50, -50, 50, 50), rectCommand(-30, -30, 30, 30), rectCommand(-10, -10, 10, 10));
    const [outer, hole, island] = findLoops(doc, true).sort((x, y) => y.area - x.area).map((l) => l.key) as [string, string, string];
    doc = run(
      doc,
      { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'area', key: outer, holes: [hole] }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 12 } },
      { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: island }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 12 } },
      { type: 'setStock', stock: centredStock(120) },
    );
    const hp = planCam(doc).proposals.find((p) => p.feature!.kind === 'hole')!;
    const asPocket = planCam(run(doc, { type: 'acceptToolpaths', toolpaths: [{ ...hp.spec, op: 'pocket', tabs: 0 }] })).rows[0]!;
    expect(asPocket.error).toBeNull();
    // No cut inside the island (bit edge stays out of the 20 mm square).
    const r = 0.125 * IN;
    const fromIsland = (x: number, y: number) => Math.hypot(Math.max(Math.abs(x) - 10, 0), Math.max(Math.abs(y) - 10, 0));
    expect(asPocket.moves.filter((m) => m.kind !== 'rapid').every((m) => fromIsland(m.x, m.y) >= r - 0.01)).toBe(true);
  });
});

describe('equations and units', () => {
  it('a plain number in an equation keeps the units it was typed in when the job switches units', () => {
    const base = run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN) });
    const [inner] = [...findLoops(base, true)].sort((a, b) => a.area - b.area);
    const doc = run(base, {
      type: 'addToolpath',
      toolpath: { name: 'Mine', op: 'pocket', toolId: 'em250', direction: 'climb', tabs: 0, enabled: true, shapes: [inner!.key], cutDepthExpr: 'Pocket1.depth - 0.05', cutDepthUnits: 'in' },
    });
    const inches = planCam(doc).rows[0]!.depth!;
    const mm = planCam(run(doc, { type: 'setUnits', units: 'mm' })).rows[0]!.depth!;
    expect(inches).toBeCloseTo(0.15 * IN, 6);
    expect(mm).toBeCloseTo(0.15 * IN, 6);
  });
});

describe('safe to run, round 2', () => {
  const stockTop = 0.5 * IN;
  const part = (hole: Command, depth = 10, through = false) => {
    let doc = run(createDocument('mm'), rectCommand(-60, -40, 60, 40), hole);
    const [outer, inner] = findLoops(doc, true).sort((a, b) => b.area - a.area).map((l) => l.key) as [string, string];
    doc = run(
      doc,
      { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: outer }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 18 } },
      { type: 'addStep', kind: 'cut', profiles: [{ kind: 'shape', key: inner }], start: { kind: 'top' }, go: through ? { kind: 'through' } : { kind: 'distance', d: depth } },
      { type: 'setStock', stock: centredStock(140) },
    );
    return { doc, inner };
  };

  it('a stepover over half the bit still clears the whole pocket floor', () => {
    for (const so of [0.55, 0.6, 0.8, 0.95]) {
      for (let w = 10; w <= 60; w += 2) {
        const region = [[{ x: -40000, y: 0 }, { x: 40000, y: 0 }, { x: 40000, y: w * 1000 }, { x: -40000, y: w * 1000 }]];
        const p = { r: 3.175, stepover: so * 6.35, stepdown: 3, climb: true };
        const res = pocketRings(region, p);
        if (typeof res === 'string') throw new Error(res);
        const swept = sweptByLoops(res.loops.map((l) => l.pts.map(([x, y]) => ({ x: Math.round(x * 1000), y: Math.round(y * 1000) }))), p.r);
        expect(areaMm2(minus(offset(res.allowed, p.r), swept)), `stepover ${so}, width ${w}`).toBeLessThan(0.05);
      }
    }
    // The repro: 80 x 20 mm pocket, 10 deep, 0.55 stepover, then a floor finish.
    let { doc, inner } = part(rectCommand(-40, -10, 40, 10));
    doc = run(doc, { type: 'addToolpath', toolpath: { name: 'P', op: 'pocket', toolId: 'em250', direction: 'climb', tabs: 0, enabled: true, shapes: [inner], cutDepth: 10, stepover: 0.55, bottomFinish: { passes: 1, leave: 0.5, stepover: 0.4 } } });
    const { grid } = simulateJob(doc);
    for (let x = -36; x <= 36; x += 0.5) for (let y = -9; y <= 9; y += 0.5) expect(heightAt(grid, x, y), `${x},${y}`).toBeLessThan(8 + 0.01);
  }, 30_000);

  it('curved pockets at an ordinary stepover are not refused over hairline slivers', () => {
    for (const [rx, ry] of [[60, 25], [45, 45], [80, 12]] as const) {
      for (const so of [0.38, 0.4, 0.45]) {
        const ring = Array.from({ length: 720 }, (_, i) => ({ x: Math.round(Math.cos((i / 720) * 2 * Math.PI) * rx * 1000), y: Math.round(Math.sin((i / 720) * 2 * Math.PI) * ry * 1000) }));
        const res = pocketRings([ring], { r: 3.175, stepover: so * 6.35, stepdown: 3, climb: true });
        expect(typeof res, `${rx}x${ry} at ${so}`).not.toBe('string');
      }
    }
  });

  it('side finish passes keep the tabs the roughing left', () => {
    const tri: Command = { type: 'addCurves', points: [{ x: -40, y: -30 }, { x: 30, y: -30 }, { x: -40, y: 35 }], curves: [{ kind: 'line', a: 0, b: 1 }, { kind: 'line', a: 1, b: 2 }, { kind: 'line', a: 2, b: 0 }] };
    const { doc: d0, inner } = part(tri, 0, true);
    const count = (sideFinish?: { passes: number; step: number; reverse: boolean }) => {
      const doc = run(d0, { type: 'addToolpath', toolpath: { name: 'H', op: 'profileInside', toolId: 'em250', direction: 'climb', tabs: 2, enabled: true, shapes: [inner], cutDepth: 18, ...(sideFinish ? { sideFinish } : {}) } });
      expect(planCam(doc).rows[0]!.error).toBeNull();
      const { grid, stock } = simulateJob(doc);
      // Walk just inside the hole's wall and count the tabs standing there.
      const pts: [number, number][] = [[-40, -30], [30, -30], [-40, 35], [-40, -30]];
      const cx = -50 / 3, cy = -25 / 3;
      let tabs = 0;
      let inTab = false;
      let gap = 0;
      for (let i = 0; i < 3; i++) {
        const [ax, ay] = pts[i]!, [bx, by] = pts[i + 1]!;
        for (let t = 0; t < 1; t += 0.002) {
          let x = ax + (bx - ax) * t, y = ay + (by - ay) * t;
          const d = Math.hypot(cx - x, cy - y);
          x += ((cx - x) / d) * 0.6;
          y += ((cy - y) / d) * 0.6;
          const up = (heightAt(grid, x, y) ?? -Infinity) > stock.bottom + 1;
          // Sharp inside corners keep the wood a round bit can't reach.
          if (pts.some(([vx, vy]) => Math.hypot(vx - x, vy - y) < 12)) continue;
          // A tab ends after a few samples with no wood (grid cells alias on a slanted edge).
          if (up && !inTab) tabs++;
          gap = up ? 0 : gap + 1;
          inTab = up || (inTab && gap < 4);
        }
      }
      return tabs;
    };
    expect(count()).toBe(2);
    expect(count({ passes: 2, step: 0.5, reverse: false })).toBe(2);
    expect(count({ passes: 1, step: 0.5, reverse: true })).toBe(2);
  });

  it('finish passes put their tabs where the roughing put them, wherever their loop starts', () => {
    const tri: [number, number][] = [[-40, -30], [30, -30], [-40, 35]];
    const region = (shift: number) => [tri.map((_, i) => tri[(i + shift) % 3]!).map(([x, y]) => ({ x: x * 1000, y: y * 1000 }))];
    const tabs = { count: 2, width: 9.5, height: 3 };
    const p = { r: 3.175, stepover: 2.5, stepdown: 6, climb: true };
    /** Closest any cut below the tab tops comes to c. */
    const closest = (list: MoveList, c: readonly [number, number]) => {
      let best = Infinity;
      list.moves.forEach((b, i) => {
        const a = list.moves[i - 1];
        if (!a || b.kind !== 'cut' || a.z > 3 - 1e-6 || b.z > 3 - 1e-6) return;
        const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
        const t = l2 > 0 ? Math.max(0, Math.min(1, ((c[0] - a.x) * dx + (c[1] - a.y) * dy) / l2)) : 0;
        best = Math.min(best, Math.hypot(a.x + dx * t - c[0], a.y + dy * t - c[1]));
      });
      return best;
    };
    const shared: TabPlan = { centres: [], starts: [], span: 0, strips: [] };
    const rough = new MoveList(30);
    expect(profile(region(0), 18, 0, 'inside', { ...p, r: 3.675 }, tabs, rough, shared)).toBeNull();
    expect(shared.centres).toHaveLength(2);
    for (const reverse of [false, true]) {
      const fin = new MoveList(30);
      // Same triangle, its outline starting at another corner.
      expect(profile(region(1), 18, 0, 'inside', { ...p, climb: !reverse }, tabs, fin, shared)).toBeNull();
      for (const c of shared.centres) expect(closest(fin, c)).toBeGreaterThan(tabs.width / 2);
    }
  });

  it('tabs stay off inside corners, where the pass on the other side would cut them away', () => {
    const L: [number, number][] = [[-40, -40], [40, -40], [40, 0], [0, 0], [0, 40], [-40, 40]];
    let d0 = run(createDocument('mm'), { type: 'addCurves', points: L.map(([x, y]) => ({ x, y })), curves: L.map((_, i) => ({ kind: 'line' as const, a: i, b: (i + 1) % L.length })) });
    const [key] = findLoops(d0, true).map((l) => l.key) as [string];
    d0 = run(
      d0,
      { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 18 } },
      {
        type: 'setStock',
        stock: centredStock(160, {
          material: {
            ...HARD_MAPLE,
            tools: [...HARD_MAPLE.tools, { id: 'em500', name: '1/2" Flat End Mill', type: 'flat', diameter: 12.7, flutes: 2, number: 3 }],
            cuts: [...HARD_MAPLE.cuts, { toolId: 'em500', rpm: 16000, feed: 1500, plunge: 400, stepdown: 6, stepover: 0.4 }],
          },
        }),
      },
    );
    for (let n = 1; n <= 8; n++) {
      const doc = run(d0, { type: 'addToolpath', toolpath: { name: 'C', op: 'profileOutside', toolId: 'em500', direction: 'climb', tabs: n, enabled: true, shapes: [key], cutDepth: 18 } });
      const row = planCam(doc).rows[0]!;
      if (row.error) continue;
      const { grid, stock } = simulateJob(doc);
      // Walk just outside the part's wall and count the tabs.
      let tabs = 0;
      let inTab = false;
      let gap = 0;
      for (let i = 0; i < L.length; i++) {
        const [ax, ay] = L[i]!, [bx, by] = L[(i + 1) % L.length]!;
        const len = Math.hypot(bx - ax, by - ay);
        const nx = (by - ay) / len, ny = -(bx - ax) / len;
        for (let t = 0; t < len; t += 0.2) {
          const x = ax + ((bx - ax) * t) / len + nx * 0.6, y = ay + ((by - ay) * t) / len + ny * 0.6;
          const up = (heightAt(grid, x, y) ?? -Infinity) > stock.bottom + 1;
          if (up && !inTab) tabs++;
          gap = up ? 0 : gap + 1;
          inTab = up || (inTab && gap < 4);
        }
      }
      // The inside corner keeps wood the bit can't reach: that's one more.
      expect(tabs, `${n} tabs`).toBe(n + 1);
    }
  });

  it('says so when fewer tabs fit than asked', () => {
    const small = (n: number) => {
      let doc = run(createDocument('mm'), rectCommand(-4, -4, 4, 4));
      const [key] = findLoops(doc, true).map((l) => l.key) as [string];
      doc = run(
        doc,
        { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 18 } },
        { type: 'setStock', stock: centredStock(40) },
        { type: 'addToolpath', toolpath: { name: 'S', op: 'profileOutside', toolId: 'em125', direction: 'climb', tabs: n, enabled: true, shapes: [key], cutDepth: 18 } },
      );
      return planCam(doc).rows[0]!.error;
    };
    expect(small(1)).toBeNull();
    expect(small(4)).toMatch(/^Only [12] of 4 tabs fit on this shape$/);
  });

  it('a pocket counts as cleared only where its bit reached, not in its sharp corners', () => {
    const tri: Command = { type: 'addCurves', points: [{ x: -40, y: -30 }, { x: 30, y: -30 }, { x: -40, y: 35 }], curves: [{ kind: 'line', a: 0, b: 1 }, { kind: 'line', a: 1, b: 2 }, { kind: 'line', a: 2, b: 0 }] };
    const { doc: d0, inner } = part(tri, 12);
    const pk = (name: string, toolId: string, cut: Record<string, number>) => ({ type: 'addToolpath' as const, toolpath: { name, op: 'pocket' as const, toolId, direction: 'climb' as const, tabs: 0, enabled: true, shapes: [inner], ...cut } });
    const doc = run(d0, pk('Big', 'em250', { cutDepth: 8 }), pk('Small', 'em125', { startDepth: 8, cutDepth: 4 }));
    const rows = planCam(doc).rows;
    expect(rows[1]!.error).toBeNull();
    // The big bit left wood in the corners, so the small one's row says so; it still starts at its own start depth.
    expect(rows[1]!.woodAbove).toBeGreaterThan(0);
    const zs = [...new Set(rows[1]!.moves.filter((m) => m.kind === 'cut').map((m) => r4(m.z)))].sort((a, b) => b - a);
    expect(zs[0]).toBeLessThan(18 - 8 + 1e-4);
  });

  it('a start depth is kept whatever is ticked: wood above it is only warned about, and never rapided into', () => {
    const base = run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN) });
    const [inner] = [...findLoops(base, true)].sort((a, b) => a.area - b.area);
    const tp = (name: string, startDepth: number | undefined, cutDepth: number) => ({ type: 'addToolpath' as const, toolpath: { name, op: 'pocket' as const, toolId: 'em250', direction: 'climb' as const, tabs: 0, enabled: true, shapes: [inner!.key], ...(startDepth ? { startDepth } : {}), cutDepth } });
    const levels = (row: { moves: readonly { kind: string; z: number }[] }) => [...new Set(row.moves.filter((m) => m.kind === 'cut').map((m) => r4(m.z)))].sort((a, b) => b - a);
    const firstRapid = (moves: readonly { kind: string; z: number }[]) => Math.min(...moves.slice(0, moves.findIndex((m) => m.kind !== 'rapid')).map((m) => m.z));
    const alone = planCam(run(base, tp('Deep', 0.15 * IN, 0.05 * IN))).rows[0]!;
    const zs = levels(alone);
    expect(alone.woodAbove).toBeGreaterThan(0);
    expect(zs[0]).toBeLessThan(stockTop - 0.15 * IN + 1e-6);
    expect(zs.at(-1)).toBeCloseTo(stockTop - 0.2 * IN, 3);
    expect(firstRapid(alone.moves)).toBeGreaterThanOrEqual(stockTop);
    // Also when the floor finish takes the whole depth and there's no roughing.
    const fin = planCam(run(base, { ...tp('Fin', 0.15 * IN, 0.02 * IN), toolpath: { ...tp('Fin', 0.15 * IN, 0.02 * IN).toolpath, bottomFinish: { passes: 2, leave: 0.03 * IN, stepover: 0.3 } } })).rows[0]!;
    expect(fin.error).toBeNull();
    expect(levels(fin)[0]).toBeLessThan(stockTop - 0.15 * IN + 1e-6);
    expect(firstRapid(fin.moves)).toBeGreaterThanOrEqual(stockTop);
    // Bill (12-27): turning the toolpath above on or off doesn't change this one's moves, only the warning.
    const after = planCam(run(base, tp('Top', undefined, 0.15 * IN), tp('Deep', 0.15 * IN, 0.05 * IN))).rows[1]!;
    expect(after.warning).toBeUndefined();
    expect(after.moves).toEqual(alone.moves);
  });
});

describe('material to leave', () => {
  const base = run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN) });
  const loops = [...findLoops(base, true)].sort((a, b) => a.area - b.area);
  const inner = loops[0]!.key;
  const outer = loops[loops.length - 1]!.key;
  const add = (t: Record<string, unknown>) => run(base, { type: 'addToolpath', toolpath: { name: 'L', toolId: 'em250', direction: 'climb', tabs: 0, enabled: true, ...t } as never });
  const cuts = (d: BilldDocument) => planCam(d).rows[0]!.moves.filter((m) => m.kind === 'cut');
  const extent = (d: BilldDocument) => Math.max(...cuts(d).map((m) => m.x));
  const low = (d: BilldDocument) => Math.min(...cuts(d).map((m) => m.z));

  it('moves the walls and floor of a pocket, both ways', () => {
    const plain = add({ op: 'pocket', shapes: [inner], cutDepth: 0.2 * IN });
    const leave = add({ op: 'pocket', shapes: [inner], cutDepth: 0.2 * IN, leaveSides: 1, leaveBottom: 0.5 });
    expect(extent(plain) - extent(leave)).toBeCloseTo(1, 1);
    expect(low(leave) - low(plain)).toBeCloseTo(0.5, 6);
  });

  it('a negative number on a cutout cuts past the line and into the spoilboard, keeping the tabs on the stock bottom', () => {
    const plain = add({ op: 'profileOutside', shapes: [outer], cutDepth: 0.5 * IN, tabs: 2 });
    const over = add({ op: 'profileOutside', shapes: [outer], cutDepth: 0.5 * IN, tabs: 2, leaveSides: -0.3, leaveBottom: -0.4 });
    const row = planCam(over).rows[0]!;
    expect(row.error).toBeNull();
    expect(extent(plain) - extent(over)).toBeCloseTo(0.3, 1);
    expect(low(over)).toBeCloseTo(-0.4, 6);
    // Tabs still stand 1/8" above the stock bottom, not above the deeper cut.
    const tabTop = 0.125 * IN;
    expect(cuts(plain).some((m) => Math.abs(m.z - tabTop) < 1e-6)).toBe(true);
    expect(cuts(over).some((m) => Math.abs(m.z - tabTop) < 1e-6)).toBe(true);
    expect(cuts(over).some((m) => Math.abs(m.z - (tabTop - 0.4)) < 1e-6)).toBe(false);
  });

  it('an overcut asked for is not called a gouge, but a positive leave still is checked', () => {
    // The pocket's own walls are the part: cutting 0.3 mm past them is what was asked.
    const over = add({ op: 'pocket', shapes: [inner], cutDepth: 0.2 * IN, leaveSides: -0.3 });
    expect(planCam(over).rows[0]!.error).toBeNull();
    expect(planCam(add({ op: 'pocket', shapes: [inner], cutDepth: 0.2 * IN, leaveBottom: 0.2 * IN })).rows[0]!.error).toBe('Material to leave on the bottom is as deep as the cut');
  });

  it('a hole the bit’s own size is drilled, and ticked tabs on it say why they can’t be (seed 7277)', () => {
    let doc = run(createDocument('in'), { type: 'addCurves', points: [{ x: 0, y: 0 }], curves: [{ kind: 'circle', center: 0, r: 3.18 }] });
    const [key] = findLoops(doc, true).map((l) => l.key) as [string];
    doc = run(
      doc,
      { type: 'setStock', stock: centredStock(60, { thickness: { kind: 'custom', t: 0.5 * IN } }) },
      { type: 'addToolpath', toolpath: { name: 'Hole', op: 'profileInside', toolId: 'em250', direction: 'climb', tabs: 2, enabled: true, shapes: [key], cutDepthExpr: 'Stock.thickness' } },
    );
    const row = planCam(doc).rows[0]!;
    expect(row.error).toBe('This hole is the bit’s own size, so it is drilled and has nothing for a tab to hold. Turn tabs off.');
    expect(row.moves).toEqual([]);
    const off = planCam(run(doc, { type: 'updateToolpath', id: doc.toolpaths[0]!.id, patch: { tabs: 0 } })).rows[0]!;
    expect(off.error).toBeNull();
    expect(off.moves.filter((m) => m.kind !== 'rapid').every((m) => Math.hypot(m.x, m.y) < 0.01)).toBe(true);
  });

  it('with holes that aren’t drilled too, evenly spaced tabs go on those; a picked one on the drilled hole says why', () => {
    let doc = run(
      createDocument('in'),
      { type: 'addCurves', points: [{ x: 0, y: 0 }], curves: [{ kind: 'circle', center: 0, r: 3.18 }] },
      { type: 'addCurves', points: [{ x: 40, y: 0 }], curves: [{ kind: 'circle', center: 0, r: 15 }] },
    );
    const keys = findLoops(doc, true).map((l) => l.key);
    doc = run(
      doc,
      { type: 'setStock', stock: centredStock(120, { thickness: { kind: 'custom', t: 0.5 * IN } }) },
      { type: 'addToolpath', toolpath: { name: 'Holes', op: 'profileInside', toolId: 'em250', direction: 'climb', tabs: 2, enabled: true, shapes: keys, cutDepthExpr: 'Stock.thickness' } },
    );
    const id = doc.toolpaths[0]!.id;
    const row = planCam(doc).rows[0]!;
    expect(row.error).toBeNull();
    // Cut round the big hole, rising over its tabs; the small one drilled.
    expect(row.moves.some((m) => m.kind === 'cut' && m.x > 20 && m.z > 0.01 && m.z < 0.2 * IN)).toBe(true);
    expect(row.moves.some((m) => m.kind === 'plunge' && Math.hypot(m.x, m.y) < 0.01)).toBe(true);
    const spot = (...at: [number, number][]) => planCam(run(doc, { type: 'updateToolpath', id, patch: { tabPoints: at.map(([x, y]) => ({ x, y })), tabs: at.length } })).rows[0]!.error;
    // The drilled hole needs no spot of its own.
    expect(spot([40 + 15, 0])).toBeNull();
    expect(spot([40 + 15, 0], [3.18, 0])).toBe('This hole is the bit’s own size, so it is drilled and has nothing for a tab to hold. Turn tabs off.');
  });

  it('works on a job with no 3D steps: a cutout of a drawn shape, straight through, with tabs', () => {
    let doc = run(createDocument('in'), rectCommand(-40, -30, 40, 30));
    const [key] = findLoops(doc, true).map((l) => l.key) as [string];
    doc = run(
      doc,
      { type: 'setStock', stock: centredStock(120, { thickness: { kind: 'custom', t: 0.5 * IN } }) },
      { type: 'addToolpath', toolpath: { name: 'Cut', op: 'profileOutside', toolId: 'em250', direction: 'climb', tabs: 3, enabled: true, shapes: [key], cutDepthExpr: 'Stock.thickness', leaveSides: -0.05 * IN } },
    );
    const row = planCam(doc).rows[0]!;
    expect(row.error).toBeNull();
    expect(row.through).toBe(true);
    const xs = row.moves.filter((m) => m.kind === 'cut').map((m) => m.x);
    expect(Math.max(...xs)).toBeCloseTo(40 + 3.175 - 0.05 * IN, 1);
  });

  it('saves and opens', () => {
    const d = add({ op: 'pocket', shapes: [inner], cutDepth: 0.2 * IN, leaveSides: -0.3, leaveBottom: 0.25 });
    const back = parseDocument(serializeDocument(d));
    expect(back.toolpaths[0]!.leaveSides).toBe(-0.3);
    expect(back.toolpaths[0]!.leaveBottom).toBe(0.25);
  });
});

describe('a round hole the bit’s own size', () => {
  /** A 100 mm square, 18 thick, with holes cut in it by one step, each a circle of diameter `d`. */
  function shelf(d: number, at: readonly (readonly [number, number])[], depth: number | null, patch: object = {}): BilldDocument {
    let doc = run(createDocument('in'), rectCommand(-50, -50, 50, 50));
    for (const [x, y] of at) doc = run(doc, { type: 'addCurves', points: [{ x, y }], curves: [{ kind: 'circle', center: 0, r: d / 2 }] });
    const [part, ...holes] = findLoops(doc, true).sort((a, b) => b.area - a.area);
    doc = run(
      doc,
      { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: part!.key }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 18 } },
      { type: 'addStep', kind: 'cut', profiles: holes.map((h) => ({ kind: 'shape' as const, key: h.key })), start: { kind: 'top' }, go: depth === null ? { kind: 'through' } : { kind: 'distance', d: depth } },
      { type: 'setStock', stock: centredStock(130) },
    );
    const plan = planCam(doc);
    doc = run(doc, { type: 'acceptToolpaths', toolpaths: plan.proposals.map((p) => ({ ...p.spec, toolId: 'em250' })) });
    const t = doc.toolpaths.find((x) => x.op !== 'profileOutside')!;
    return Object.keys(patch).length ? run(doc, { type: 'updateToolpath', id: t.id, patch }) : doc;
  }
  const row = (doc: BilldDocument) => planCam(doc).rows.find((r) => r.spec.op !== 'profileOutside')!;

  it('is drilled straight down in passes, lifting out between them', () => {
    const r = row(shelf(0.25 * IN, [[10, 20]], 10));
    expect(r.error).toBeNull();
    expect(new Set(r.moves.map((m) => `${r4(m.x)},${r4(m.y)}`))).toEqual(new Set(['10,20']));
    expect(new Set(r.moves.map((m) => m.kind))).toEqual(new Set(['rapid', 'plunge']));
    const downs = r.moves.filter((m) => m.kind === 'plunge').map((m) => r4(m.z));
    expect(downs.at(-1)).toBe(8);
    downs.forEach((z, i) => expect((downs[i - 1] ?? 18) - z).toBeLessThanOrEqual(0.125 * IN + 1e-9));
    // Out of the wood after every pass.
    r.moves.forEach((m, i) => m.kind === 'plunge' && expect(r.moves[i + 1]).toMatchObject({ kind: 'rapid', x: m.x, y: m.y }));
  });

  it('goes for every hole of the step, through or not, pocketed or profiled, tabs or not', () => {
    const at = [[-30, 0], [0, 0], [30, 0]] as const;
    for (const op of ['pocket', 'profileInside'] as const) {
      // One toolpath for a step's holes when they stop short, one each when they go through.
      for (const [depth, spots] of [[10, 3], [null, 1]] as const) {
        const r = row(shelf(0.25 * IN, at, depth, { op, tabs: 0 }));
        expect([r.error, new Set(r.moves.map((m) => r4(m.x))).size]).toEqual([null, spots]);
      }
    }
    const tabbed = row(shelf(0.25 * IN, [[0, 0]], null, { op: 'profileInside', tabs: 3, sideFinish: { passes: 1, step: 0.3, reverse: false } }));
    // Bill (12-27): ticked tabs are never dropped without a word.
    expect(tabbed.error).toBe('This hole is the bit’s own size, so it is drilled and has nothing for a tab to hold. Turn tabs off.');
  });

  it('still refuses a bit bigger than the hole, and goes round a hole bigger than the bit', () => {
    expect(row(shelf(6, [[0, 0]], 10)).error).toBe('The bit is too big to fit');
    expect(row(shelf(6.3, [[0, 0]], 10)).error).toBe('The bit is too big to fit');
    expect(row(shelf(6.6, [[0, 0]], 10)).moves.some((m) => m.kind === 'cut' || m.kind === 'ramp')).toBe(true);
  });

  it('follows material to leave on the sides', () => {
    // 0.2 a side off a 6.75 hole leaves 6.35.
    expect(row(shelf(6.75, [[0, 0]], 10, { leaveSides: 0.2 })).moves.every((m) => m.kind === 'rapid' || m.kind === 'plunge')).toBe(true);
    expect(row(shelf(0.25 * IN, [[0, 0]], 10, { leaveSides: 0.2 })).error).toBe('The bit is too big to fit');
  });

  it('only for round holes', () => {
    const doc = run(createDocument('in'), rectCommand(-50, -50, 50, 50), rectCommand(0, 0, 0.25 * IN, 0.25 * IN));
    const [part, slot] = findLoops(doc, true).sort((a, b) => b.area - a.area);
    const d2 = run(
      doc,
      { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: part!.key }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 18 } },
      { type: 'addStep', kind: 'cut', profiles: [{ kind: 'shape', key: slot!.key }], start: { kind: 'top' }, go: { kind: 'distance', d: 5 } },
      { type: 'setStock', stock: centredStock(130) },
    );
    expect(planCam(d2).proposals.find((p) => p.spec.op === 'pocket')!.error).toBe('The bit is too big to fit');
  });

  it('says so when wood is still standing above the start depth, and never rapids into it', () => {
    const r = row(shelf(0.25 * IN, [[0, 0]], 10, { startDepth: 6, cutDepth: 4 }));
    expect(r.error).toBeNull();
    expect(Math.min(...r.moves.slice(0, r.moves.findIndex((m) => m.kind !== 'rapid')).map((m) => m.z))).toBeGreaterThan(18);
    expect(r.woodAbove).toBeGreaterThan(0);
  });
});
