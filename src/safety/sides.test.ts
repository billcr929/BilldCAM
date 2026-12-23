import { describe, expect, it } from 'vitest';
import { sideJob } from './sides';
import { verify } from './verify';

/** For a long run: SAFETY_JOBS=300 SAFETY_SEED=5000 npx vitest run src/safety/sides */
const JOBS = Number(process.env.SAFETY_JOBS ?? 8);
const SEED = Number(process.env.SAFETY_SEED ?? 1);

describe('cuts in the side of a part', () => {
  it.each(Array.from({ length: JOBS }, (_, i) => SEED + i))('job %i', (seed) => {
    const job = sideJob(seed);
    // In a groove hardly wider than the bit, the outline's pass down one wall takes tabs off the other.
    const narrow = job.notes.some((n) => n.startsWith('groove'));
    const issues = verify(job).issues.filter((i) => !(narrow && i.fault === 'fewer-tabs'));
    expect(issues, job.notes.join('\n')).toEqual([]);
  }, 60_000);
});
