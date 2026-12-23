// Inlays together with patterns, crossing lines, node edits, text, variables,
// nesting and two-sided stock.
import { describe, expect, it } from 'vitest';
import { findAreas, isSplit } from '../core/areas';
import { openBoard } from '../core/boardCommands';
import { applyCommand, type Command } from '../core/commands';
import { parseDocument, serializeDocument } from '../core/file';
import { plugBoard, workBoard } from '../core/inlayCommands';
import { createDocument, type BilldDocument, type Stock } from '../core/model';
import { findLoops } from '../core/regions';
import { unreadSettings } from '../core/unread';
import { nested, settings } from '../nest/testJobs';
import { plugArt } from './inlayPlan';
import { planCam } from './plan';
import { stockRect } from './stock';
import { IN, centredStock, rectCommand, run } from './testJobs';

const stock = (over: Partial<Stock> = {}): Stock =>
  centredStock(1, { size: { kind: 'box', minX: 0, minY: 0, maxX: 20 * IN, maxY: 10 * IN }, thickness: { kind: 'custom', t: 0.75 * IN }, xyZero: { kind: 'anchor', fx: 0, fy: 0 }, ...over });
const inlay = (shapes: readonly string[], kind: 'v' | 'straight' = 'v'): Command => ({ type: 'addInlay', kind, shapes, pocketDepth: 0.2 * IN, glueGap: 0.02 * IN, sawGap: 0.1 * IN, clearance: 0.005 * IN, thickness: 0.5 * IN });
const square = (over: Partial<Stock> = {}) => run(createDocument('in'), rectCommand(2 * IN, 2 * IN, 4 * IN, 4 * IN), { type: 'setStock', stock: stock(over) });
const outer = (doc: BilldDocument) => findLoops(doc, true)[0]!.key;
const half = (doc: BilldDocument, which: 'pocket' | 'plug') => openBoard(doc, (which === 'plug' ? plugBoard : workBoard)(doc, doc.inlays![0]!.id)!.id);
const errors = (doc: BilldDocument) => (['pocket', 'plug'] as const).map((h) => planCam(half(doc, h)).rows.map((r) => r.error));
/** Both halves cut, and the job comes back whole from its file. */
function good(doc: BilldDocument) {
  for (const h of ['pocket', 'plug'] as const) {
    const plan = planCam(half(doc, h));
    expect(plan.stock).toBeTypeOf('object');
    expect(plan.rows.map((r) => [r.spec.name, r.error, r.moves.length > 0 || !!r.nothing])).toEqual(plan.rows.map((r) => [r.spec.name, null, true]));
  }
  const text = serializeDocument(doc);
  const back = parseDocument(text);
  expect(back).toEqual(doc);
  expect(unreadSettings(text, back)).toEqual([]);
}
const plugWidth = (doc: BilldDocument) => {
  const on = half(doc, 'plug');
  const r = stockRect(on, on.stock!);
  if (typeof r === 'string') throw new Error(r);
  return (r.maxX - r.minX) / IN;
};
const outlines = (doc: BilldDocument) => plugArt(half(doc, 'plug')).reduce((n, a) => n + a.lines.length, 0);
const row3: Command['type'] = 'addPattern';
const three = (doc: BilldDocument): Command => ({ type: row3, ids: Object.keys(doc.sketch.curves), layout: { kind: 'grid', cols: 3, rows: 1, dx: 4 * IN, dy: 0, angle: 0 } }) as Command;

describe('an inlay', () => {
  it.each(['v', 'straight'] as const)('takes in the copies a pattern makes, before or after: %s', (kind) => {
    const plain = square();
    const alone = run(plain, inlay([outer(plain)], kind));
    good(alone);
    const after = run(alone, three(alone));
    good(after);
    expect(plugWidth(after)).toBeCloseTo(plugWidth(alone) + 8, 6);
    expect(outlines(after)).toBe(3);
    const copied = run(plain, three(plain));
    expect(plugWidth(run(copied, inlay([outer(plain)], kind)))).toBeCloseTo(plugWidth(after), 6);
    // Copies made ordinary stay in the inlay.
    const kept = run(after, { type: 'deletePattern', id: after.patterns[0]!.id, keep: true });
    expect(kept.inlays![0]!.shapes).toHaveLength(3);
    good(kept);
    expect(plugWidth(kept)).toBeCloseTo(plugWidth(after), 6);
  });

  it('can be an area between crossing lines', () => {
    const doc = run(square(), rectCommand(3 * IN, 3 * IN, 6 * IN, 6 * IN));
    const split = findAreas(doc).map((a) => a.key).filter(isSplit);
    expect(split.length).toBeGreaterThan(0);
    for (const key of split) good(run(doc, inlay([key])));
  });

  it('keeps its shapes when their nodes change', () => {
    const doc = square();
    const inlaid = run(doc, inlay([outer(doc)]));
    const curve = Object.keys(doc.sketch.curves)[0]!;
    for (const on of ['pocket', 'plug'] as const) {
      const edited = run(half(inlaid, on), { type: 'insertNodes', at: [{ curveId: curve, t: 0.5 }] });
      expect(edited.inlays![0]!.shapes).toEqual([outer(edited)]);
      good(edited);
    }
  });

  it('follows variables in its toolpaths, the plug’s stock too', () => {
    const doc = square();
    let job = run(doc, inlay([outer(doc)]), { type: 'addVariable', name: 'over', text: '20', kind: 'number' } as Command);
    job = half(job, 'plug');
    const carve = job.toolpaths.find((t) => t.op === 'vcarve')!;
    const clear = job.toolpaths.find((t) => t.clears)!;
    const cutout = job.toolpaths.find((t) => t.op === 'profileOutside')!;
    const typed = run(job, { type: 'updateToolpath', id: cutout.id, patch: { sideFinish: { passes: 1, step: 0.05 * IN, reverse: false } } });
    const linked = run(
      job,
      { type: 'addVariable', name: 'skin', text: '0.05' } as Command,
      { type: 'updateToolpath', id: cutout.id, patch: { sideFinish: { passes: 1, step: 0.01 * IN, reverse: false }, exprs: { 'side.step': 'skin' } } },
      { type: 'updateToolpath', id: clear.id, patch: { stepover: 0.2, exprs: { stepover: 'over' } } },
      { type: 'updateToolpath', id: carve.id, patch: { stepover: 0.1, exprs: { stepover: 'over / 2' } } },
    );
    good(linked);
    expect(plugWidth(linked)).toBeCloseTo(plugWidth(typed), 6);
    const skin = linked.variables.find((v) => v.name === 'skin')!;
    const thick = run(linked, { type: 'updateVariable', id: skin.id, text: '0.1' });
    expect(plugWidth(thick)).toBeCloseTo(plugWidth(linked) + 0.1, 6);
    good(thick);
  });

  it.each(['v', 'straight'] as const)('goes into either face of two-sided stock, and the other half still matches: %s', (kind) => {
    // A right-angled triangle, so its mirror image can be told apart.
    const triangle: Command = { type: 'addCurves', points: [{ x: 2 * IN, y: 2 * IN }, { x: 5 * IN, y: 2 * IN }, { x: 2 * IN, y: 4 * IN }], curves: [0, 1, 2].map((a) => ({ kind: 'line' as const, a, b: (a + 1) % 3 })) };
    const doc = run(createDocument('in'), triangle, { type: 'setStock', stock: stock({ twoSided: { turn: 'leftRight', first: 'top' } }) });
    const job = run(doc, inlay([outer(doc)], kind));
    const turned = job.toolpaths.filter((t) => !t.clears).reduce((d, t) => run(d, { type: 'updateToolpath', id: t.id, patch: { side: 'bottom' } }), job);
    good(job);
    good(turned);
    /** Where the cuts are from side to side, and which half of that the most of them are in: the triangle's tall end. */
    const place = (d: BilldDocument, h: 'pocket' | 'plug') => {
      const rows = planCam(half(d, h)).rows.filter((r) => r.spec.op !== 'profileOutside' || kind === 'straight');
      const ys = rows.flatMap((r) => r.moves).filter((m) => m.kind !== 'rapid');
      const top = ys.reduce((a, m) => (m.y > a.y ? m : a));
      const xs = ys.map((m) => m.x);
      const [a, b] = [Math.min(...xs), Math.max(...xs)];
      return { from: a / IN, tallEnd: top.x < (a + b) / 2 ? 'left' : 'right' };
    };
    expect(place(job, 'pocket').from).toBeLessThan(5);
    expect(place(turned, 'pocket').from).toBeGreaterThan(14);
    expect([place(job, 'pocket').tallEnd, place(turned, 'pocket').tallEnd]).toEqual(['left', 'right']);
    // A V-carved plug is the mirror image of its pocket; an insert goes in the way up it was cut.
    if (kind === 'straight') expect([place(job, 'plug').tallEnd, place(turned, 'plug').tallEnd]).toEqual(['left', 'right']);
    const lean = (d: BilldDocument) => {
      const line = plugArt(half(d, 'plug'))[0]!.lines[0]!;
      const xs = line.map((p) => p[0]);
      return line.reduce((a, p) => (p[1] > a[1] ? p : a))[0] < (Math.min(...xs) + Math.max(...xs)) / 2 ? 'left' : 'right';
    };
    expect([lean(job), lean(turned)]).toEqual(kind === 'v' ? ['right', 'left'] : ['left', 'right']);
  });

  it('goes along when its part is nested, one for every copy', () => {
    const doc = run(square(), rectCommand(1 * IN, 1 * IN, 5 * IN, 5 * IN));
    const art = findLoops(doc, true).find((l) => l.polygon.every(([x]) => x > 1.5 * IN && x < 4.5 * IN))!.key;
    const job = run(doc, inlay([art]));
    const sheet = settings(20, 10);
    const done = nested(job, [2], sheet);
    expect(done.inlays![0]!.shapes).toHaveLength(2);
    expect(done.sheets!.count).toBe(1);
    good(done);
  });

  it('says so when its art is deleted', () => {
    const doc = square();
    const job = run(doc, inlay([outer(doc)]));
    const gone = applyCommand(job, { type: 'deleteCurves', ids: Object.keys(job.sketch.curves) } as Command);
    if (!gone.ok) return expect(gone.error).toBeTruthy();
    expect(errors(gone.doc).flat().every((e) => e !== null)).toBe(true);
  });
});
