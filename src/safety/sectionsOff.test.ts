import { describe, expect, it } from 'vitest';
import type { Command } from '../core/commands';
import { MACHINES } from '../cam/post';
import { machineFor, sectionsUsed } from '../ui/sections';
import { IN, centredStock, coasterWayA } from '../cam/testJobs';
import { planCam } from '../cam/plan';
import { startToolpath } from '../ui/sections';
import { makeJob, run, type Job } from './jobs';
import { cutJob, verify } from './verify';

/** As in safety.test.ts. For a long run: SAFETY_JOBS=1000 SAFETY_SEED=5000 npx vitest run src/safety/sectionsOff */
const JOBS = Number(process.env.SAFETY_JOBS ?? 12);
const SEED = Number(process.env.SAFETY_SEED ?? 1);

/** A made-up job as it comes out with every section switched off in Settings: no ramps, nothing left on. */
function plain(job: Job): Job {
  const patch = { plungeStraight: true, rampAngle: undefined, leaveSides: undefined, leaveBottom: undefined } as const;
  return { ...job, doc: run(job.doc, ...job.doc.toolpaths.map((t): Command => ({ type: 'updateToolpath', id: t.id, patch }))) };
}

describe(`${JOBS} made-up jobs with every section off`, () => {
  it.each(Array.from({ length: JOBS }, (_, i) => SEED + i))('job %i is safe to run', (seed) => {
    const job = plain(makeJob(seed));
    const used = sectionsUsed(job.doc);
    expect(used.has('ramps') || used.has('leave')).toBe(false);
    expect(verify(job, machineFor(MACHINES[0]!, new Set())).issues, job.notes.join('\n')).toEqual([]);
  }, 60_000);
});

describe('the coaster, the first job cut on a real machine, with every section off', () => {
  const machine = machineFor(MACHINES[0]!, new Set());
  /** The same machine without G2 and G3: curves as short lines. */
  const lines = { ...machine, motion: { ...machine.motion, arcInterpolation: false } };
  it.each([
    ['inches', { type: 'setUnits', units: 'in' }, centredStock(5 * IN)],
    ['millimetres, zero on the bottom corner', { type: 'setUnits', units: 'mm' }, centredStock(5 * IN, { xyZero: { kind: 'anchor', fx: 0, fy: 0 }, zZero: 'bottom' })],
  ] as const)('is safe to run in arcs, and comes out as it did in short lines: %s', (_what, units, stock) => {
    let doc = run(coasterWayA(), units, { type: 'setStock', stock });
    doc = run(doc, { type: 'acceptToolpaths', toolpaths: planCam(doc).proposals.map((p) => startToolpath(p.spec, new Set())) });
    const [arcs, straight] = [machine, lines].map((m) => cutJob(doc, 'coaster', 'perBit', () => 0.25, m));
    expect(arcs!.live).toHaveLength(2);
    expect(arcs!.findings).toEqual([]);
    expect(arcs!.files[0]!.text).toMatch(/\bG[23] /);
    expect(straight!.files[0]!.text).not.toMatch(/\bG[23] /);
    expect(arcs!.files[0]!.text.length).toBeLessThan(straight!.files[0]!.text.length / 10);
    // Along the walls a hair decides whether a cell counts as cut, so a few may differ, never a patch.
    const { h: a } = arcs!.grid;
    const { h: b } = straight!.grid;
    const differ = a.reduce((n, h, i) => n + (Math.abs(h - b[i]!) > 0.01 ? 1 : 0), 0);
    expect(differ).toBeLessThan(a.length / 1000);
  }, 60_000);
});
