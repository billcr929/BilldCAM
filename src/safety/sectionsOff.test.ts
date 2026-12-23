import { describe, expect, it } from 'vitest';
import type { Command } from '../core/commands';
import { allToolpaths } from '../core/setups';
import { MACHINES } from '../cam/post';
import { machineFor, sectionsUsed } from '../ui/sections';
import { makeJob, run, type Job } from './jobs';
import { verify } from './verify';

/** As in safety.test.ts. For a long run: SAFETY_JOBS=1000 SAFETY_SEED=5000 npx vitest run src/safety/sectionsOff */
const JOBS = Number(process.env.SAFETY_JOBS ?? 12);
const SEED = Number(process.env.SAFETY_SEED ?? 1);

/** A made-up job as it comes out with every section of the Developer menu off: no ramps, nothing left on, arcs as lines. */
function plain(job: Job): Job {
  const patch = { plungeStraight: true, rampAngle: undefined, leaveSides: undefined, leaveBottom: undefined } as const;
  return { ...job, doc: run(job.doc, ...job.doc.toolpaths.map((t): Command => ({ type: 'updateToolpath', id: t.id, patch }))) };
}

describe(`${JOBS} made-up jobs with every section off`, () => {
  it.each(Array.from({ length: JOBS }, (_, i) => SEED + i))('job %i is safe to run', (seed) => {
    const job = plain(makeJob(seed));
    const used = sectionsUsed(job.doc);
    expect(allToolpaths(job.doc).length).toBeGreaterThan(0);
    expect(used.has('ramps') || used.has('leave')).toBe(false);
    expect(verify(job, machineFor(MACHINES[0]!, new Set())).issues, job.notes.join('\n')).toEqual([]);
  }, 60_000);
});
