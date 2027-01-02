// @ts-nocheck
import { describe, expect, it } from 'vitest';
import { createDocument, type BilldDocument, type Stock } from '../../core/model';
import { planCam } from '../../cam/plan';
import { HARD_MAPLE } from '../../cam/testJobs';
import { draw, run, type Cut, type Job } from '../jobs';
import { Rand, circle, randomShape, rectangle, rounded, type Shape } from '../shapes';
import { verify } from '../verify';
const N = Number(process.env.X_JOBS ?? 20), S0 = Number(process.env.X_SEED ?? 1);
const W = 220, H = 160;
const plate = rectangle(0, 0, W, H);
const mk = (r: Rand): Stock => ({ size: { kind: 'box', minX: -W/2-25, minY: -H/2-25, maxX: W/2+25, maxY: H/2+25 }, thickness: r.chance(0.3) ? { kind: 'custom', t: 22 } : { kind: 'model' }, modelAt: r.pick(['top','bottom'] as const), zZero: 'top', xyZero: { kind: 'anchor', fx: 0.5, fy: 0.5 }, safeZ: 5, material: HARD_MAPLE });
function finish(r: Rand, doc: BilldDocument, cuts: Cut[], key: string, notes: string[], seed: number): Job {
  doc = run(doc, { type: 'setStock', stock: mk(r) });
  doc = run(doc, { type: 'acceptToolpaths', toolpaths: planCam(doc).proposals.map((p) => p.spec) });
  const flats = HARD_MAPLE.tools.filter((t) => t.type === 'flat' && HARD_MAPLE.cuts.some((c) => c.toolId === t.id && c.rpm));
  for (const t of doc.toolpaths) {
    const patch: Record<string, unknown> = {};
    if (r.chance(0.5)) patch.toolId = r.pick(flats).id;
    if (r.chance(0.3)) patch.direction = 'conventional';
    if (r.chance(0.4)) patch.stepover = r.num(0.2, 0.8);
    if (t.op !== 'pocket') patch.tabs = r.int(0, 4);
    if (r.chance(0.4)) patch.sideFinish = { passes: r.int(1, 2), step: r.num(0.1, 0.5), reverse: r.chance(0.5) };
    if (t.op === 'pocket' && r.chance(0.3)) patch.bottomFinish = { passes: 1, leave: r.num(0, 1), stepover: 0.4 };
    if (Object.keys(patch).length) doc = run(doc, { type: 'updateToolpath', id: t.id, patch });
  }
  for (const row of planCam(doc).rows) if (row.error) { notes.push('refused: ' + row.spec.name + ': ' + row.error); doc = run(doc, { type: 'deleteToolpath', id: row.toolpath!.id }); }
  return { seed, doc, mode: 'perBit', partTop: 18, parts: [{ key, edge: plate.edge, outline: plate.outline }], cuts, notes };
}
const start = (r: Rand) => { const a = draw(createDocument(r.chance(0.5) ? 'in' : 'mm'), plate); return a; };
const extrude = (doc: BilldDocument, key: string) => run(doc, { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 18 } });
let refusedJobs = 0;
describe('extra', () => { it.each(Array.from({ length: N }, (_, i) => S0 + i))('extra job %i', (seed) => {
  const r = new Rand(seed * 104729 + 7); const notes: string[] = [];
  const job = make(r, seed, notes);
  const v = verify(job); if (!v.toolpaths) refusedJobs++; const bad = process.env.X_BREAK ? verify({ ...job, cuts: job.cuts.map((c) => ({ ...c, edge: (x: number, y: number) => c.edge(x, y) + 0.3 })) }).issues.length : 0;
  expect(v.issues, notes.join('\n')).toEqual([]);
}, 60000); it('ran', () => { console.log('EXTRA jobs with nothing to cut:', refusedJobs, 'of', N); }); });
function make(r: Rand, seed: number, notes: string[]): Job {
  let { doc, key } = start(r);
  const cuts: Cut[] = []; const todo: { key: string; depth: number | null; edge: Shape['edge'] }[] = [];
  for (const cx of [-55, 55]) {
    const w = r.num(30, 80), h = r.num(25, 100); const s = rectangle(cx, 0, w, h);
    const before = new Set(Object.keys(doc.sketch.points)); const a = draw(doc, s); doc = a.doc;
    const pts = Object.keys(doc.sketch.points).filter((p) => !before.has(p));
    const R = r.pick([1.5875, 3.175]); const kind = r.pick(['dogbone', 'fillet'] as const); const size = kind === 'fillet' ? r.num(1, 10) : R;
    doc = run(doc, { type: 'addFillet', kind, size, points: pts });
    const q = (R + 0.02) * Math.SQRT1_2; const round = rounded(cx, 0, w, h, size);
    const edge = kind === 'fillet' ? round.edge : (x: number, y: number) => Math.min(s.edge(x, y), ...[-1, 1].flatMap((i) => [-1, 1].map((j) => Math.hypot(x - (cx + i * (w / 2 - q)), y - j * (h / 2 - q)) - (R + 0.02))));
    todo.push({ key: a.key, depth: r.chance(0.5) ? null : r.num(1, 14), edge }); notes.push(`${kind} ${size.toFixed(2)} on ${s.what}`);
  }
  doc = extrude(doc, key);
  for (const t of todo) { doc = run(doc, { type: 'addStep', kind: 'cut', profiles: [{ kind: 'shape', key: t.key }], start: { kind: 'top' }, go: t.depth === null ? { kind: 'through' } : { kind: 'distance', d: t.depth } }); cuts.push({ stepId: doc.steps.at(-1)!.id, key: t.key, edge: t.edge, floor: t.depth === null ? -Infinity : 18 - t.depth }); }
  return finish(r, doc, cuts, key, notes, seed);
}
