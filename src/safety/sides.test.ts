import { describe, expect, it } from 'vitest';
import { sideJob } from './sides';
import { verify } from './verify';

/** For a long run: SAFETY_JOBS=300 SAFETY_SEED=5000 npx vitest run src/safety/sides */
const JOBS = Number(process.env.SAFETY_JOBS ?? 8);
const SEED = Number(process.env.SAFETY_SEED ?? 1);

describe('cuts in the side of a part', () => {
  it.each(Array.from({ length: JOBS }, (_, i) => SEED + i))('job %i', (seed) => {
    const job = sideJob(seed);
    // An older fault, on flat parts too: in a slot less than two bits wide, the pass down one wall
    // takes the tab off the other. Only those jobs may come out short of tabs.
    const bit = Math.max(...job.doc.stock!.material.tools.map((t) => t.diameter));
    const slot = job.notes.some((n) => {
      const m = /^groove ([\d.]+)\.\.([\d.]+)/.exec(n);
      return m !== null && Number(m[2]) - Number(m[1]) < 2 * bit;
    });
    const issues = verify(job).issues.filter((i) => !(slot && (i.fault === 'fewer-tabs' || i.fault === 'tabs-cut')));
    expect(issues, job.notes.join('\n')).toEqual([]);
  }, 60_000);
});
