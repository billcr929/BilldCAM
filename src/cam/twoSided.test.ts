import { describe, expect, it } from 'vitest';
import { parseDocument, serializeDocument } from '../core/file';
import type { BilldDocument, Side, Stock, TwoSided } from '../core/model';
import { buildModel, faceAt } from '../core/solid';
import { findLoops } from '../core/regions';
import { createDocument } from '../core/model';
import { exportGcode, postJobs } from './export';
import type { PostJob } from './post';
import { depthsForShapes, planCam, type PlannedRow } from './plan';
import { heightAt } from './sim';
import { simulateJob } from './simulateJob';
import { IN, centredStock, rectCommand, run } from './testJobs';

const LR: TwoSided = { turn: 'leftRight', first: 'top' };
const PINS = { diameter: 0.25 * IN, near: 0.5 * IN, far: 1 * IN, into: 0.25 * IN };

/** A 6" x 4" x 0.75" block, off centre, with a pocket near its left end on top and one near its front right underneath. */
function block(over: Partial<Stock> = {}): { doc: BilldDocument; outer: string; top: string; under: string } {
  let doc = createDocument('in');
  const keys: string[] = [];
  for (const [a, b, c, d] of [[1, 1, 7, 5], [1.5, 2, 3, 4], [4, 1.5, 6.5, 2.5]] as const) {
    const had = new Set(findLoops(doc, true).map((l) => l.key));
    doc = run(doc, rectCommand(a * IN, b * IN, c * IN, d * IN));
    keys.push(findLoops(doc, true).find((l) => !had.has(l.key))!.key);
  }
  const [outer, top, under] = keys as [string, string, string];
  doc = run(
    doc,
    { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: outer }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 0.75 * IN } },
    { type: 'addStep', kind: 'cut', profiles: [{ kind: 'shape', key: top }], start: { kind: 'top' }, go: { kind: 'distance', d: 0.25 * IN } },
    { type: 'addStep', kind: 'cut', side: 'bottom', profiles: [{ kind: 'shape', key: under }], start: { kind: 'top' }, go: { kind: 'distance', d: 0.3 * IN } },
    { type: 'setStock', stock: centredStock(0, { size: { kind: 'box', minX: 0, minY: -1 * IN, maxX: 8 * IN, maxY: 7 * IN }, xyZero: { kind: 'anchor', fx: 0, fy: 0 }, twoSided: LR, ...over }) },
  );
  return { doc, outer, top, under };
}
const suggested = (doc: BilldDocument) => run(doc, { type: 'acceptToolpaths', toolpaths: planCam(doc).proposals.map((p) => p.spec) });
const row = (doc: BilldDocument, name: string): PlannedRow => planCam(doc).rows.find((r) => r.spec.name === name)!;
/** The box its cutting moves cover, inches, in the coordinates the machine sees. */
function reach(doc: BilldDocument, name: string) {
  const plan = planCam(doc);
  const r = plan.rows.find((x) => x.spec.name === name)!;
  const z = plan.two!.boxes[r.side].zero;
  const cut = r.moves.filter((m) => m.kind !== 'rapid');
  const span = (k: 'x' | 'y' | 'z') => [Math.min(...cut.map((m) => m[k])) - z[k], Math.max(...cut.map((m) => m[k])) - z[k]].map((v) => Math.round((v / IN) * 1000) / 1000);
  return { x: span('x'), y: span('y'), z: span('z')[0] };
}

describe('cuts from the bottom', () => {
  it('keep a picked tab where it was picked, with the board turned over', () => {
    const { doc } = block();
    const set = suggested(doc);
    const id = set.toolpaths.find((t) => t.name === 'Extrude1 outline')!.id;
    const plain = run(set, { type: 'updateToolpath', id, patch: { side: 'bottom', tabs: 1, tabPoints: [{ x: 7.1 * IN, y: 4 * IN }] } });
    const r = row(plain, 'Extrude1 outline');
    expect([r.error, r.side]).toEqual([null, 'bottom']);
    const low = Math.min(...r.moves.map((m) => m.z));
    const up = r.moves.filter((m) => m.kind === 'cut' && m.z > low + 0.5 && m.z < low + 0.25 * IN && Math.abs(m.y - 4 * IN) < 0.6 * IN);
    // Left to right: 7.1" from the left is 0.9" from it now.
    expect(up.length).toBeGreaterThan(0);
    for (const m of up) expect(m.x).toBeLessThan(1 * IN);
  });

  it('take wood away from underneath and leave the top alone', () => {
    const { doc } = block();
    const m = buildModel(doc);
    expect(m.steps[2]).toMatchObject({ bottom: 0, error: null });
    expect(m.steps[2]!.top).toBeCloseTo(0.3 * IN);
    expect(faceAt(doc, [5 * IN, 2 * IN])).toEqual({ kind: 'value', stepId: doc.steps[0]!.id, value: 'top' });
    expect(faceAt(doc, [5 * IN, 2 * IN], undefined, 'bottom')).toEqual({ kind: 'value', stepId: doc.steps[2]!.id, value: 'top' });
    expect(faceAt(doc, [2 * IN, 3 * IN], undefined, 'bottom')).toEqual({ kind: 'value', stepId: doc.steps[0]!.id, value: 'bottom' });
  });

  it('are saved and read back with the two-sided setup', () => {
    const { doc } = block({ twoSided: { ...LR, pins: PINS } });
    const next = suggested(doc);
    expect(parseDocument(serializeDocument(next))).toEqual(next);
  });

  it('are listed as not cut while the stock is one-sided', () => {
    const { doc } = block({ twoSided: undefined });
    const plan = planCam(doc);
    expect(plan.uncut.map((s) => s.name)).toEqual(['Pocket2']);
    expect(plan.proposals.map((p) => p.spec.name)).toEqual(['Pocket1', 'Extrude1 outline']);
  });
});

describe('a two-sided job', () => {
  it('cuts each pocket from its own face, and the outline last', () => {
    const { doc } = block();
    expect(planCam(doc).proposals.map((p) => [p.spec.name, p.side, p.error])).toEqual([
      ['Pocket1', 'top', null],
      ['Pocket2', 'bottom', null],
      ['Extrude1 outline', 'bottom', null],
    ]);
  });

  // Pocket2 spans X 4 to 6.5, Y 1.5 to 2.5 on an 8 x 8 stock whose front left corner is 0, -1.
  // The 1/4" bit's centre stays 1/8" inside it.
  it('mirrors the bottom about the turn, with zero on the same corner of the board', () => {
    const doc = suggested(block().doc);
    // Turned left to right, that corner is now front right, so X runs from -8 to 0.
    expect(reach(doc, 'Pocket2')).toEqual({ x: [-6.375, -4.125], y: [2.625, 3.375], z: -0.3 });
    const fb = suggested(block({ twoSided: { turn: 'frontBack', first: 'top' } }).doc);
    expect(reach(fb, 'Pocket2')).toEqual({ x: [4.125, 6.375], y: [-3.375, -2.625], z: -0.3 });
    expect(reach(doc, 'Pocket1')).toEqual({ x: [1.625, 2.875], y: [3.125, 4.875], z: -0.25 });
  });

  it('keeps the machine’s zero where it was when pins hold the board', () => {
    const doc = suggested(block({ twoSided: { ...LR, pins: PINS } }).doc);
    expect(reach(doc, 'Pocket2').x).toEqual([1.625, 3.875]);
  });

  it('puts a zero picked on the sketch on that spot of the board, whichever face is first', () => {
    const at = { kind: 'xy', x: 4 * IN, y: 2 * IN } as const;
    for (const first of ['top', 'bottom'] as const) {
      const doc = suggested(block({ xyZero: at, twoSided: { turn: 'leftRight', first } }).doc);
      expect(reach(doc, 'Pocket2').x).toEqual([-2.375, -0.125]);
      expect(reach(doc, 'Pocket1').x).toEqual([-2.375, -1.125]);
    }
  });

  it('writes a file for each face, in cutting order, never both in one', () => {
    const doc = suggested(block().doc);
    const plan = planCam(doc);
    expect((exportGcode(doc, plan, 'tray', 'single') as { name: string }[]).map((f) => f.name)).toEqual(['tray-side-1-top.tap', 'tray-side-2-bottom.tap']);
    const swapped = suggested(block({ twoSided: { turn: 'leftRight', first: 'bottom' } }).doc);
    const jobs = postJobs(swapped, planCam(swapped), 'tray') as { side: Side; job: PostJob }[];
    expect(jobs.map((j) => [j.side, ...j.job.operations.map((o) => o.name)])).toEqual([
      ['bottom', 'Pocket2'],
      ['top', 'Pocket1', 'Extrude1 outline'],
    ]);
  });

  it('cuts shapes picked by hand on the bottom', () => {
    const { doc, under } = block();
    const plan = planCam(doc);
    expect(depthsForShapes(doc, plan, [under], 'bottom')).toEqual({ cutDepthExpr: 'Pocket2.depth' });
    expect(depthsForShapes(doc, plan, [under], 'top')).toBeNull();
    const spec = { name: 'By hand', op: 'pocket', toolId: 'em250', direction: 'climb', tabs: 0, enabled: true, side: 'bottom', shapes: [under], cutDepthExpr: 'Pocket2.depth', cutDepthUnits: 'in' } as const;
    const made = run(doc, { type: 'addToolpath', toolpath: spec });
    expect(row(made, 'By hand').error).toBeNull();
    expect(reach(made, 'By hand')).toEqual({ x: [-6.375, -4.125], y: [2.625, 3.375], z: -0.3 });
    // Too deep would come through the floor.
    const deep = run(made, { type: 'updateToolpath', id: made.toolpaths[0]!.id, patch: { cutDepthExpr: undefined, cutDepth: 0.5 * IN } });
    expect(row(deep, 'By hand').error).toBe('The bit would cut into the part next to it');
  });

  it('refuses bottom toolpaths once the stock goes back to one side', () => {
    const doc = suggested(block().doc);
    const { twoSided: _two, ...one } = doc.stock!;
    void _two;
    const back = run(doc, { type: 'setStock', stock: one });
    expect(row(back, 'Pocket2').error).toMatch(/one side/);
    expect(postJobs(back, planCam(back), 'x')).toMatch(/one side/);
  });
});

describe('thickness', () => {
  // A 1" board for the 3/4" part, which sits at its bottom: 1/4" comes off the top first.
  const thick = { thickness: { kind: 'custom', t: 1 * IN }, modelAt: 'bottom' } as const;

  it('never cuts into the table after the first face was surfaced', () => {
    const doc = suggested(block(thick).doc);
    expect(planCam(doc).rows.map((r) => [r.spec.name, r.side])).toEqual([
      ['Surface', 'top'],
      ['Pocket1', 'top'],
      ['Pocket2', 'bottom'],
      ['Extrude1 outline', 'bottom'],
    ]);
    // The board is 3/4" thick by then, whichever face Z is set on.
    expect(reach(doc, 'Extrude1 outline').z).toBe(-0.75);
    const low = suggested(block({ ...thick, zZero: 'bottom' }).doc);
    expect(reach(low, 'Extrude1 outline').z).toBe(0);
    expect(reach(low, 'Pocket2').z).toBe(0.45);
    // Bill (12-27): the second face is its own setup. Turning the surfacing off changes nothing on it.
    const off = run(doc, { type: 'updateToolpath', id: doc.toolpaths[0]!.id, patch: { enabled: false } });
    expect(reach(off, 'Extrude1 outline').z).toBe(-0.75);
    const second = (d: typeof doc) => planCam(d).rows.filter((r) => r.side === 'bottom').map((r) => r.moves);
    expect(second(off)).toEqual(second(doc));
    // With Z zero on the table, a board whose surfacing was skipped stands 1/4" higher: rapids stay above it.
    const lowPlan = planCam(low);
    const box = lowPlan.two!.boxes.bottom;
    expect(box.woodTop).toBeCloseTo(box.top + 0.25 * IN, 6);
    for (const r of lowPlan.rows.filter((x) => x.side === 'bottom')) {
      const firstFeed = r.moves.findIndex((m) => m.kind !== 'rapid');
      for (const m of r.moves.slice(0, firstFeed)) expect(m.z).toBeGreaterThan(box.woodTop! - 1e-6);
    }
  });

  it('surfaces past the edges, so no corner is left for the board to rock on', () => {
    // Far enough out for the round bit to pass over the corners.
    const r = reach(suggested(block(thick).doc), 'Surface');
    expect(r.x).toEqual([0.086, 7.914]);
    expect(r.y).toEqual([0.086, 7.914]);
  });
});

describe('holding the part', () => {
  it('needs tabs on an outline cut before the board is turned', () => {
    const doc = suggested(block().doc);
    const t = doc.toolpaths.find((x) => x.name === 'Extrude1 outline')!;
    const first = run(doc, { type: 'updateToolpath', id: t.id, patch: { side: undefined } });
    expect(row(first, t.name)).toMatchObject({ side: 'top', error: null });
    expect(row(run(first, { type: 'updateToolpath', id: t.id, patch: { tabs: 0 } }), t.name).error).toMatch(/^It needs tabs/);
    // On the second face it is the user's call, as in a one-sided job.
    expect(row(run(doc, { type: 'updateToolpath', id: t.id, patch: { tabs: 0 } }), t.name).error).toBeNull();
  });

  it('refuses tabs that stand where the part has no edge', () => {
    // A rebate all round the top: cut from the bottom, the tabs would only touch air.
    const { doc, outer, under } = block();
    const lip = run(doc, { type: 'addStep', kind: 'cut', profiles: [{ kind: 'area', key: outer, holes: [under] }], start: { kind: 'top' }, go: { kind: 'distance', d: 0.2 * IN } });
    const done = suggested(lip);
    const t = done.toolpaths.find((x) => x.op === 'profileOutside')!;
    expect(row(done, t.name).error).toBe('The part has no edge there for the tabs to hold');
    expect(row(run(done, { type: 'updateToolpath', id: t.id, patch: { side: undefined } }), t.name).error).toBeNull();
  });
});

describe('pins', () => {
  const pinned = (over: Partial<typeof PINS> = {}, stock: Partial<Stock> = {}) => block({ twoSided: { ...LR, pins: { ...PINS, ...over } }, ...stock }).doc;

  it('drills the holes first, on the turning line, into the table', () => {
    const doc = suggested(pinned());
    const plan = planCam(doc);
    expect(plan.rows[0]).toMatchObject({ side: 'top', error: null, spec: { name: 'Pin holes', toolId: 'em250' } });
    const holes = [...new Set(plan.rows[0]!.moves.map((m) => `${(m.x / IN).toFixed(3)},${(m.y / IN).toFixed(3)}`))];
    expect(holes).toEqual(['4.000,-0.500', '4.000,6.000']);
    expect(reach(doc, 'Pin holes').z).toBe(-1);
    expect(plan.two!.pinLength! / IN).toBeCloseTo(1);
  });

  it('bores the holes with a smaller bit when none is the pin’s size', () => {
    const doc = suggested(pinned({ diameter: 0.375 * IN }));
    const r = row(doc, 'Pin holes');
    expect(r.error).toBeNull();
    expect(reach(doc, 'Pin holes').x).toEqual([3.937, 4.062]);
  });

  it('says so when a pin is off the stock, in the part, or in the way of a cut', () => {
    expect(planCam(pinned({ near: 0.1 * IN })).stock).toBe('A pin is off the stock');
    expect(planCam(pinned({ far: 3 * IN })).stock).toBe('A pin is inside the part');
    // Clear of the part, but not of the bit going round it.
    expect(row(suggested(pinned({ far: 1.65 * IN })), 'Extrude1 outline').error).toBe('The bit would hit a pin');
  });

  it('gives the longest pin that surfacing the second face clears', () => {
    const doc = suggested(pinned({}, { thickness: { kind: 'custom', t: 1 * IN }, modelAt: 'top' }));
    expect(row(doc, 'Surface').side).toBe('bottom');
    expect(planCam(doc).two!.pinLength! / IN).toBeCloseTo(1);
  });
});

describe('the simulation', () => {
  it.each(['leftRight', 'frontBack'] as const)('puts the bottom back under the top, turned %s', (turn) => {
    const doc = suggested(block({ twoSided: { turn, first: 'top' } }).doc);
    const res = simulateJob(doc, planCam(doc), 'x', 0.5);
    if (typeof res === 'string') throw new Error(res);
    const g = res.grid;
    const at = (x: number, y: number) => [heightAt({ ...g, h: g.under! }, x * IN, y * IN)! / IN, heightAt(g, x * IN, y * IN)! / IN].map((v) => Math.round(v * 1000) / 1000);
    expect(at(2, 3)).toEqual([0, 0.5]); // Pocket1, from the top
    expect(at(5, 2)).toEqual([0.3, 0.75]); // Pocket2, from underneath
    expect(at(6, 4)).toEqual([0, 0.75]); // untouched
    const [lo, hi] = at(4, 0.9); // just outside the part
    expect(lo).toBeGreaterThanOrEqual(hi! - 0.001);
  });
});
