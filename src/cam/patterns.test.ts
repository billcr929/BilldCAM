import { describe, expect, it } from 'vitest';
import type { BilldDocument, PatternLayout } from '../core/model';
import { createDocument } from '../core/model';
import { findLoops, type Loop } from '../core/regions';
import { postJob, simPrograms } from './export';
import { planCam } from './plan';
import { createGrid, heightAt, simulate } from './sim';
import { HARD_MAPLE, IN, centredStock, rectCommand, run } from './testJobs';

const grid = (cols: number, dx: number, rows = 1, dy = IN): PatternLayout => ({ kind: 'grid', cols, dx: dx * IN, rows, dy: dy, angle: 0 });
const errors = (doc: BilldDocument) => planCam(doc).rows.map((r) => r.error);

/** A 5" x 3" plate, 1/2" thick, in 6" stock, with a 1/2" hole or pocket repeated from the front left. */
function plate(through: boolean, layout: PatternLayout) {
  let doc = run(createDocument('in'), rectCommand(-2.5 * IN, -1.5 * IN, 2.5 * IN, 1.5 * IN));
  const outline = findLoops(doc)[0]!.key;
  doc = run(doc, { type: 'addCurves', points: [{ x: -2 * IN, y: -IN }], curves: [{ kind: 'circle', center: 0, r: 0.25 * IN }] });
  const hole = Object.values(doc.sketch.curves).find((c) => c.kind === 'circle')!.id;
  doc = run(
    doc,
    { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: outline }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 0.5 * IN } },
    { type: 'addStep', kind: 'cut', profiles: [{ kind: 'shape', key: hole }], start: { kind: 'top' }, go: through ? { kind: 'through' } : { kind: 'distance', d: 0.2 * IN } },
    { type: 'setStock', stock: centredStock(6 * IN) },
  );
  return { before: doc, hole, doc: run(doc, { type: 'addPattern', ids: [hole], layout }) };
}
const accept = (doc: BilldDocument) => run(doc, { type: 'acceptToolpaths', toolpaths: planCam(doc).proposals.map((p) => p.spec) });

/** The stock after the job's G-code has run in the simulator. */
function cutJob(doc: BilldDocument) {
  const plan = planCam(doc);
  expect(plan.rows.map((r) => r.error)).toEqual(plan.rows.map(() => null));
  const job = postJob(doc, plan, 'test');
  if (typeof job === 'string') throw new Error(job);
  const st = plan.stock;
  if (typeof st === 'string') throw new Error(st);
  const g = createGrid(st, st.bottom, st.top, 0.5);
  expect(simulate(g, simPrograms(job), st.zero)).not.toBeTypeOf('string');
  return g;
}

describe('toolpaths follow a pattern', () => {
  it.each([true, false])('one toolpath cuts every hole, and more when there are more (through: %s)', (through) => {
    const doc = accept(plate(through, grid(3, 1)).doc);
    expect(doc.toolpaths).toHaveLength(2);
    const count = (d: BilldDocument) => planCam(d).rows[0]!.feature!.region.length;
    expect(count(doc)).toBe(3);
    const pat = doc.patterns[0]!.id;
    const more = run(doc, { type: 'updatePattern', id: pat, layout: grid(5, 0.9, 2, IN) });
    expect(count(more)).toBe(10);
    expect(errors(more)).toEqual([null, null]);
    expect(planCam(more).proposals).toEqual([]);
    const g = cutJob(more);
    const at = (x: number, y: number) => heightAt(g, x * IN, y * IN)!;
    const floor = through ? 0 : 0.3 * IN;
    for (let c = 0; c < 5; c++) for (let r = 0; r < 2; r++) expect(at(-2 + 0.9 * c, -1 + r)).toBeLessThan(floor + 0.02);
    // The wood between the holes stands.
    for (let c = 0; c < 4; c++) expect(at(-1.55 + 0.9 * c, -1)).toBeCloseTo(0.5 * IN, 3);
  });

  it('a toolpath made for one hole takes on the pattern made of it later', () => {
    const { before, hole } = plate(true, grid(3, 1));
    const doc = run(accept(before), { type: 'addPattern', ids: [hole], layout: grid(4, 1) });
    const p = planCam(doc);
    expect(p.rows.map((r) => r.error)).toEqual([null, null]);
    expect(p.rows[0]!.feature!.region).toHaveLength(4);
    expect(p.proposals).toEqual([]);
  });

  it('holes the plate was extruded around are one toolpath too, and follow the pattern', () => {
    let doc = run(createDocument('in'), rectCommand(-2.5 * IN, -1.5 * IN, 2.5 * IN, 1.5 * IN));
    const outline = findLoops(doc)[0]!.key;
    doc = run(doc, { type: 'addCurves', points: [{ x: -2 * IN, y: -IN }], curves: [{ kind: 'circle', center: 0, r: 0.25 * IN }] });
    const hole = Object.values(doc.sketch.curves).find((c) => c.kind === 'circle')!.id;
    doc = run(
      doc,
      { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'area', key: outline, holes: [hole] }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 0.5 * IN } },
      { type: 'setStock', stock: centredStock(6 * IN) },
    );
    const patterned = run(doc, { type: 'addPattern', ids: [hole], layout: grid(4, 1) });
    // Suggested before the pattern was made, or after: either way one toolpath for the holes.
    for (const d of [accept(patterned), run(accept(doc), { type: 'addPattern', ids: [hole], layout: grid(4, 1) })]) {
      expect(d.toolpaths).toHaveLength(2);
      const more = run(d, { type: 'updatePattern', id: d.patterns[0]!.id, layout: grid(5, 0.9) });
      const plan = planCam(more);
      expect(plan.rows.map((r) => r.error)).toEqual([null, null]);
      expect(plan.proposals).toEqual([]);
      expect(plan.rows[0]!.feature!.region).toHaveLength(5);
      const g = cutJob(more);
      for (let c = 0; c < 5; c++) expect(heightAt(g, (-2 + 0.9 * c) * IN, -IN)!).toBeLessThan(0.02);
    }
  });

  it('hand-picked shapes bring their copies once', () => {
    const { doc, hole } = plate(false, grid(3, 1));
    const circles = Object.values(doc.sketch.curves).filter((c) => c.kind === 'circle').map((c) => c.id);
    const base = { name: 'P', op: 'pocket', toolId: 'em250', direction: 'climb', tabs: 0, enabled: true, cutDepth: 0.2 * IN } as const;
    const one = run(doc, { type: 'addToolpath', toolpath: { ...base, shapes: [hole] } });
    const all = run(doc, { type: 'addToolpath', toolpath: { ...base, shapes: circles } });
    expect(all.toolpaths[0]!.shapes).toEqual([hole]);
    expect(planCam(one).rows[0]!.moves).toEqual(planCam(all).rows[0]!.moves);
    const x = planCam(one).rows[0]!.moves.map((m) => m.x);
    expect(Math.max(...x) - Math.min(...x)).toBeGreaterThan(2 * IN);
  });
});

describe('several shapes in one toolpath', () => {
  /** A 1" and a 0.2" circle, pocketed together with the 1/4" bit, which only fits the big one. */
  const twoCircles = () => {
    const doc = run(createDocument('in'), { type: 'addCurves', points: [{ x: -IN, y: 0 }, { x: IN, y: 0 }], curves: [{ kind: 'circle', center: 0, r: 0.5 * IN }, { kind: 'circle', center: 1, r: 0.1 * IN }] }, { type: 'setStock', stock: { ...centredStock(6 * IN), thickness: { kind: 'custom', t: 0.75 * IN } } });
    const [big, small] = Object.values(doc.sketch.curves).map((c) => c.id) as [string, string];
    const spec = { name: 'Both', op: 'pocket' as const, toolId: 'q', tabs: 0, direction: 'climb' as const, enabled: true, shapes: [big, small], startDepth: 0, cutDepth: 5 };
    return { doc, big, small, spec };
  };
  const quarter = HARD_MAPLE.tools.find((t) => t.type === 'flat' && t.diameter === 6.35)!.id;
  const eighth = HARD_MAPLE.tools.find((t) => t.type === 'flat' && t.diameter === 3.175)!.id;

  it('one the bit doesn’t fit in still has its wood for the next toolpath', () => {
    const { doc, small, spec } = twoCircles();
    const both = run(doc, { type: 'addToolpath', toolpath: { ...spec, toolId: quarter } }, { type: 'addToolpath', toolpath: { ...spec, name: 'Small', toolId: eighth, shapes: [small], startDepth: 5, cutDepth: 2 } });
    const rows = planCam(both).rows;
    expect(rows.map((r) => r.error)).toEqual([null, null]);
    const stock = planCam(both).stock;
    if (typeof stock === 'string') throw new Error(stock);
    // It still starts at its own start depth, but says the wood above it is there, and never rapids into it.
    expect(rows[1]!.warning).toBeUndefined();
    const moves = rows[1]!.moves;
    expect(Math.min(...moves.slice(0, moves.findIndex((m) => m.kind !== 'rapid')).map((m) => m.z))).toBeGreaterThanOrEqual(stock.top);
  });

  it('says so when the bit doesn’t fit in one of them', () => {
    const { doc, big, spec } = twoCircles();
    const warnings = (shapes: string[]) => planCam(run(doc, { type: 'addToolpath', toolpath: { ...spec, toolId: quarter, shapes } })).rows.map((r) => r.warning);
    expect(warnings(spec.shapes)).toEqual(['The bit doesn’t fit in part of it']);
    expect(warnings([big])).toEqual([undefined]);
  });

  it('says nothing of wood above its start (Bill: the G-code just does its job), but tells the checker', () => {
    const { doc, spec } = twoCircles();
    const row = planCam(run(doc, { type: 'addToolpath', toolpath: { ...spec, toolId: quarter, startDepth: 3, cutDepth: 2 } })).rows[0]!;
    expect(row.warning).toBe('The bit doesn’t fit in part of it');
    expect(row.woodAbove).toBeCloseTo(3);
  });

  it('needs a picked tab on each of them', () => {
    const { doc, spec } = twoCircles();
    const cut = (tabPoints: { x: number; y: number }[]) => planCam(run(doc, { type: 'addToolpath', toolpath: { ...spec, op: 'profileOutside', toolId: eighth, cutDepth: 0.75 * IN, tabs: 1, tabWidth: 1, tabPoints } })).rows[0]!;
    expect(cut([{ x: -1.5 * IN, y: 0 }]).error).toBe('Pick a tab spot on every shape');
    expect(cut([{ x: -1.5 * IN, y: 0 }, { x: 1.1 * IN, y: 0 }]).error).toBeNull();
  });

  it('is refused under wood the model keeps, however deep it starts', () => {
    // A 10 mm board standing on nothing, 10 mm up: the bit can't get under it.
    const drawn = run(createDocument('in'), rectCommand(-40, -40, 40, 40), rectCommand(-20, -20, 20, 20));
    const [outer, inner] = findLoops(drawn).sort((a, b) => b.area - a.area) as [Loop, Loop];
    const doc = run(
      drawn,
      { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: outer.key }], start: { kind: 'height', z: 10 }, go: { kind: 'distance', d: 10 } },
      { type: 'setStock', stock: { ...centredStock(6 * IN), thickness: { kind: 'custom', t: 20 } } },
      { type: 'addToolpath', toolpath: { name: 'Under', op: 'pocket', toolId: quarter, tabs: 0, direction: 'climb', enabled: true, shapes: [inner.key], startDepth: 10, cutDepth: 5 } },
    );
    expect(planCam(doc).rows[0]!.error).toBe('The bit would cut into the part next to it');
  });

  it('one with no room for its tabs is an error, not left out', () => {
    const { doc, spec } = twoCircles();
    const through = run(doc, { type: 'addToolpath', toolpath: { ...spec, op: 'profileInside', toolId: eighth, tabs: 3, cutDepth: 0.75 * IN } });
    expect(errors(through)[0]).toMatch(/tabs/i);
  });
});

describe('repeated parts', () => {
  const parts = (dx: number) => {
    const drawn = run(createDocument('in'), rectCommand(-2.5 * IN, -IN, -1.5 * IN, IN));
    const key = findLoops(drawn)[0]!.key;
    return accept(
      run(
        drawn,
        { type: 'addPattern', ids: Object.keys(drawn.sketch.curves), layout: grid(3, dx) },
        { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 0.5 * IN } },
        { type: 'setStock', stock: centredStock(6 * IN) },
      ),
    );
  };
  it('are cut out by one toolpath, each with its own tabs', () => {
    const doc = parts(1.5);
    expect(doc.toolpaths).toHaveLength(1);
    const g = cutJob(doc);
    const at = (x: number, y: number) => heightAt(g, x * IN, y * IN)!;
    for (const x of [-2, -0.5, 1]) expect(at(x, 0)).toBeCloseTo(0.5 * IN, 3);
    for (const x of [-1.25, 0.25]) expect(at(x, 0.01)).toBeLessThan(0.5 * IN);
  });
  it('closer than the bit are refused', () => {
    expect(errors(parts(1.2))).toEqual(['The bit doesn’t fit between the parts']);
    expect(errors(parts(1.26))).toEqual([null]);
  });
});

it('plans a plate with 200 holes quickly', () => {
  const doc = accept(plate(true, grid(2, 1)).doc);
  const many = run(doc, { type: 'updateStep', id: doc.steps[1]!.id }, { type: 'transformCurves', ids: doc.patterns[0]!.sources, m: [0.52, 0, 0, 0.52, -0.96 * IN, -0.48 * IN] });
  const t = performance.now();
  planCam(run(many, { type: 'updatePattern', id: doc.patterns[0]!.id, layout: grid(20, 0.2, 10, 0.2 * IN) }));
  expect(performance.now() - t).toBeLessThan(5000);
});
