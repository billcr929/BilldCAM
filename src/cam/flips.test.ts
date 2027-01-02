import { describe, expect, it } from 'vitest';
import { loopTable, splitLoops } from '../core/areas';
import { mirrorAbout, rotateAbout, scaleAbout, translate, type Affine } from '../core/editCommands';
import { parseDocument, serializeDocument } from '../core/file';
import { createDocument, type BilldDocument, type SketchCurve } from '../core/model';
import { findLoops } from '../core/regions';
import { settleHoles } from './boards';
import { centre } from './clip';
import { SCALE } from '../core/solid';
import { planCam } from './plan';
import { IN, centredStock, rectCommand, run } from './testJobs';

const circle = (x: number, y: number, r: number) => ({ type: 'addCurves', points: [{ x, y }], curves: [{ kind: 'circle', center: 0, r }] }) as const;
const all = (doc: BilldDocument) => Object.keys(doc.sketch.curves);
const move = (doc: BilldDocument, m: Affine, ids = all(doc)) => run(doc, { type: 'transformCurves', ids, m });

/** An 8 x 4" plate with a 1" hole on the left and a 1.5" hole on the right, each with its own bit. `around`: extruded round the holes instead of cut. */
function plate(around: boolean) {
  let doc = run(createDocument('in'), rectCommand(-4 * IN, -2 * IN, 4 * IN, 2 * IN));
  const outline = findLoops(doc)[0]!.key;
  doc = run(doc, circle(-2 * IN, 0, 0.5 * IN), circle(2 * IN, 0, 0.75 * IN));
  const holes = Object.values(doc.sketch.curves).filter((c) => c.kind === 'circle').map((c) => c.id);
  doc = run(
    doc,
    { type: 'addStep', kind: 'extrude', profiles: [around ? { kind: 'area', key: outline, holes } : { kind: 'shape', key: outline }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 0.5 * IN } },
    ...(around ? [] : [{ type: 'addStep', kind: 'cut', profiles: holes.map((key) => ({ kind: 'shape', key }) as const), start: { kind: 'top' }, go: { kind: 'through' } } as const]),
    { type: 'setStock', stock: { ...centredStock(12 * IN) } },
  );
  doc = run(doc, { type: 'acceptToolpaths', toolpaths: planCam(doc).proposals.map((p) => p.spec) });
  const small = planCam(doc).rows.find((r) => r.feature?.kind === 'hole' && centre(r.feature.region)[0] < 0)!.toolpath!;
  return { small: small.id, holes, doc: run(doc, { type: 'updateToolpath', id: small.id, patch: { toolId: 'em125', leaveSides: -0.5 } }) };
}
/** How wide the hole is that a toolpath cuts now, in inches; null when it is lost. */
function widthOf(doc: BilldDocument, id: string) {
  const f = planCam(doc).rows.find((r) => r.toolpath?.id === id)!.feature;
  const xs = f?.region.flat().map((p) => p.x / SCALE);
  return xs ? (Math.max(...xs) - Math.min(...xs)) / IN : null;
}

describe.each([['cut through', false], ['left by the extrude', true]])('holes %s', (_how, around) => {
  it.each<[string, Affine]>([
    ['flipped left to right', mirrorAbout([0, 0], 'x')],
    ['flipped front to back', mirrorAbout([0, 0], 'y')],
    ['turned half round', rotateAbout([0, 0], 180)],
    ['moved', translate(0.3 * IN, 0.2 * IN)],
  ])('keep their own toolpath when %s', (_what, m) => {
    const { doc, small } = plate(around);
    const next = move(doc, m);
    expect(widthOf(next, small)).toBeCloseTo(1, 2);
    const plan = planCam(next);
    expect(plan.rows.map((r) => r.error)).toEqual(plan.rows.map(() => null));
    expect(plan.proposals).toEqual([]);
  });

  it('keep it when the hole gets another size', () => {
    const { doc, small, holes } = plate(around);
    expect(widthOf(move(doc, scaleAbout([-2 * IN, 0], 0.8), [holes[0]!]), small)).toBeCloseTo(0.8, 2);
  });

  it('keep it when their outline gets nodes', () => {
    const { doc, small, holes } = plate(around);
    const next = run(doc, { type: 'insertNodes', at: [{ curveId: holes[0]!, t: 0.25 }, { curveId: holes[0]!, t: 0.6 }] });
    expect(widthOf(next, small)).toBeCloseTo(1, 2);
    expect(widthOf(move(next, mirrorAbout([0, 0], 'x')), small)).toBeCloseTo(1, 2);
  });

  it('are known by their shape once an older file is opened', () => {
    const { doc, small } = plate(around);
    const cut = around ? '' : `${doc.steps[1]!.id}:`;
    const old = { ...doc, toolpaths: doc.toolpaths.map((t) => (t.key.startsWith('hole:') ? { ...t, key: `hole:${cut}${t.id === small ? -50.8 : 50.8},0` } : t)) };
    expect(planCam(old).rows.map((r) => r.error)).toEqual(planCam(doc).rows.map((r) => r.error));
    const opened = settleHoles(parseDocument(serializeDocument(old)));
    expect(opened.toolpaths.map((t) => t.key)).toEqual(doc.toolpaths.map((t) => t.key));
    expect(settleHoles(opened)).toBe(opened);
    expect(widthOf(move(opened, mirrorAbout([0, 0], 'x')), small)).toBeCloseTo(1, 2);
  });
});

describe('areas between crossing lines', () => {
  /** Random overlapping circles, arcs and rectangles. */
  function drawing(seed: number): BilldDocument {
    let s = seed;
    const rnd = (a: number, b: number) => ((s = (s * 16807) % 2147483647), a + ((b - a) * (s % 10007)) / 10007);
    let doc = createDocument('mm');
    for (let i = 0; i < 2 + (seed % 2); i++) {
      const [x, y] = [rnd(-12, 12), rnd(-12, 12)];
      if (rnd(0, 1) < 0.35) doc = run(doc, circle(x, y, rnd(8, 18)));
      else if (rnd(0, 1) < 0.5) doc = run(doc, rectCommand(x - rnd(8, 18), y - rnd(8, 18), x + rnd(8, 18), y + rnd(8, 18)));
      else {
        const r = rnd(8, 18);
        // Half a disc.
        doc = run(doc, { type: 'addCurves', points: [{ x, y }, { x: x + r, y }, { x: x - r, y }], curves: [{ kind: 'arc', center: 0, start: 1, end: 2 }, { kind: 'line', a: 2, b: 1 }] } as never);
      }
    }
    return doc;
  }
  const middle = (l: { polygon: readonly (readonly [number, number])[] }) => {
    const box = [0, 1].map((k) => l.polygon.map((p) => p[k as 0 | 1]));
    return box.map((v) => (Math.min(...v) + Math.max(...v)) / 2);
  };

  it('a flip keeps every pick on its own area', () => {
    let checked = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const start = drawing(seed);
      const keys = splitLoops(start, true).map((l) => l.key).filter((k) => k.includes('['));
      if (!keys.length) continue;
      const tp = { name: 'P', op: 'pocket', toolId: 'em125', direction: 'climb', tabs: 0, enabled: true, cutDepth: 2 } as const;
      const doc = run(start, { type: 'setStock', stock: centredStock(5 * IN) }, ...keys.map((k) => ({ type: 'addToolpath', toolpath: { ...tp, shapes: [k] } }) as const));
      for (const axis of ['x', 'y'] as const) {
        const m = mirrorAbout([3, -2], axis);
        const next = move(doc, m);
        const [before, after] = [loopTable(doc), loopTable(next)];
        doc.toolpaths.forEach((t, i) => {
          const was = before.get(t.shapes![0]!)!;
          const now = after.get(next.toolpaths[i]!.shapes![0]!);
          expect(now, `drawing ${seed}, ${t.shapes![0]}`).toBeDefined();
          const [x, y] = middle(was);
          const [u, v] = middle(now!);
          expect(Math.hypot(m[0] * x! + m[1] * y! + m[4] - u!, m[2] * x! + m[3] * y! + m[5] - v!)).toBeLessThan(0.05);
          expect(Math.abs(now!.area - was.area)).toBeLessThan(0.01 * was.area + 0.01);
          checked++;
        });
      }
    }
    expect(checked).toBeGreaterThan(300);
  });

  it('flipping only one of the crossing shapes turns the pick red instead of moving it next door', () => {
    let doc = run(createDocument('in'), rectCommand(-2 * IN, -IN, IN, IN), circle(IN, 0, 0.6 * IN), { type: 'setStock', stock: { ...centredStock(8 * IN), thickness: { kind: 'custom', t: 0.75 * IN } } });
    const round = Object.values(doc.sketch.curves).find((c: SketchCurve) => c.kind === 'circle')!.id;
    for (const l of splitLoops(doc, true)) doc = run(doc, { type: 'addToolpath', toolpath: { name: 'P', op: 'pocket', toolId: 'em125', direction: 'climb', tabs: 0, enabled: true, cutDepth: 2, shapes: [l.key] } });
    const next = move(doc, mirrorAbout([IN, 0], 'x'), [round]);
    const errors = (d: BilldDocument) => planCam(d).rows.map((r) => r.error !== null);
    expect(errors(doc)).toEqual([false, false, false]);
    expect(errors(next)).toEqual([true, true, true]);
    expect(errors(parseDocument(serializeDocument(next)))).toEqual([true, true, true]);
  });
});
