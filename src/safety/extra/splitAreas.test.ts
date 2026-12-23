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
import { findAreas } from '../../core/areas';
import { regionAt } from '../../core/regions';
function make(r: Rand, seed: number, notes: string[]): Job {
  let { doc, key } = start(r); doc = extrude(doc, key);
  const one = () => r.chance(0.5) ? circle(r.num(-30, 30), r.num(-15, 15), r.num(22, 42)) : rectangle(r.num(-30, 30), r.num(-15, 15), r.num(40, 110), r.num(35, 80));
  const A = one(), B = one();
  doc = draw(doc, A).doc; doc = run(doc, B.add);
  const both = (x: number, y: number) => Math.max(A.edge(x, y), B.edge(x, y)); const only = (x: number, y: number) => Math.max(A.edge(x, y), -B.edge(x, y));
  const cuts: Cut[] = []; const areas = findAreas(doc);
  for (const edge of [both, only]) {
    let best = [0, 0], d = -1; for (let x = -100; x <= 100; x += 2) for (let y = -75; y <= 75; y += 2) if (edge(x, y) < d) { d = edge(x, y); best = [x, y]; }
    if (d > -4) continue; const g = regionAt(areas, best as [number, number]); if (!g) throw new Error('no area');
    // A leftover in two pieces: only the picked piece is cut.
    if (edge === only) { const hit = new Set<string>(); for (let x = -109; x <= 109; x += 1) for (let y = -79; y <= 79; y += 1) if (edge(x, y) < -0.2) hit.add(regionAt(areas, [x, y])?.key ?? ''); if (hit.size !== 1) continue; }
    const depth = r.chance(0.3) ? null : r.num(1, 12);
    doc = run(doc, { type: 'addStep', kind: 'cut', profiles: [{ kind: 'area', key: g.key, holes: g.holes.map((q) => q.key) }], start: { kind: 'sketch' }, go: depth === null ? { kind: 'through' } : { kind: 'distance', d: depth } });
    if (depth !== null) { const id = doc.steps.at(-1)!.id; doc = { ...doc, steps: doc.steps.map((q) => q.id === id ? { ...q, start: { kind: 'top' } } : q) } as BilldDocument; }
    cuts.push({ stepId: doc.steps.at(-1)!.id, key: g.key, edge, floor: depth === null ? -Infinity : 18 - depth });
    notes.push(`${edge === both ? 'overlap' : 'rest'} of ${A.what} and ${B.what}, ${depth ?? 'through'}`);
  }
  return finish(r, doc, cuts, key, notes, seed);
}
