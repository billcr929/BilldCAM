import { appendFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { planCam, type PlannedRow } from '../cam/plan';
import { centredStock } from '../cam/testJobs';
import { createDocument, type BilldDocument } from '../core/model';
import { exportGcode } from '../cam/export';
import { check } from './checker';
import { draw, run } from './jobs';
import { makeRestJob } from './rest';
import { rectangle } from './shapes';
import { asked, verify } from './verify';

/** For a long run: SAFETY_JOBS=300 SAFETY_SEED=5000 npx vitest run src/safety/rest. SAFETY_LOG=file notes what each job held. */
const JOBS = Number(process.env.SAFETY_JOBS ?? 16);
const SEED = Number(process.env.SAFETY_SEED ?? 1);

describe('made-up jobs with rest machining', () => {
  it.each(Array.from({ length: JOBS }, (_, i) => SEED + i))('job %i is safe and complete', (seed) => {
    const job = makeRestJob(seed);
    if (process.env.SAFETY_LOG) {
      const rests = planCam(job.doc).rows.filter((r) => r.spec.rest);
      appendFileSync(process.env.SAFETY_LOG, `${JSON.stringify({ seed, rests: rests.length, whole: rests.filter((r) => r.warning).length, nothing: rests.filter((r) => r.nothing).length, notes: job.notes.filter((n) => /rest|refused/.test(n)) })}\n`);
    }
    expect(verify(job).issues, job.notes.join('\n')).toEqual([]);
  }, 120_000);
});

/** What the checker says when only the small bit's file is run, on a fresh block. */
function alone(doc: BilldDocument, row: PlannedRow): string[] {
  const plan = planCam(doc);
  if (typeof plan.stock === 'string') throw new Error(plan.stock);
  const files = exportGcode(doc, { ...plan, rows: [row] }, 'alone', 'perBit');
  if (typeof files === 'string') throw new Error(files);
  const { zero: o, ...s } = plan.stock;
  const op = asked(row);
  const { findings } = check([{ gcode: files[0]!.text, bit: op.bit, operations: [op] }], { minX: s.minX - o.x, maxX: s.maxX - o.x, minY: s.minY - o.y, maxY: s.maxY - o.y, bottom: s.bottom - o.z, top: s.top - o.z }, 0.25);
  return [...new Set(findings.map((f) => f.danger))];
}

describe('the big bit’s file is forgotten at the machine', () => {
  it('the small bit still steps down pass by pass', () => {
    let tried = 0;
    for (let seed = 1; tried < 4 && seed < 200; seed++) {
      const { doc, notes } = makeRestJob(seed);
      const row = planCam(doc).rows.find((r) => r.spec.rest && !r.error && r.moves.length > 0 && r.cut!.stepdown < r.depth! * 0.8);
      if (!row || notes.some((n) => n.endsWith('then shallow'))) continue;
      tried++;
      expect(alone(doc, row), `job ${seed}`).toEqual([]);
    }
  }, 60_000);

  // Bill (12-27): each toolpath does its own job, so the small bit steps down from the top whatever went first.
  it('the small bit steps down even where only a shallower cut went first', () => {
    let { doc, key } = draw(createDocument('in'), rectangle(0, 0, 40, 30));
    doc = run(doc, { type: 'setStock', stock: centredStock(90, { thickness: { kind: 'custom', t: 18 } }) });
    const cut = { op: 'pocket', direction: 'climb', tabs: 0, enabled: true, shapes: [key], toolId: 'em250' } as const;
    doc = run(doc, { type: 'addToolpath', toolpath: { ...cut, name: 'Shallow', cutDepth: 6 } }, { type: 'addToolpath', toolpath: { ...cut, name: 'Pocket', cutDepth: 9, enabled: false } });
    doc = run(doc, { type: 'setRest', id: doc.toolpaths[1]!.id, toolId: 'em125' });
    expect(alone(doc, planCam(doc).rows.find((r) => r.spec.rest)!)).toEqual([]);
  });
});
