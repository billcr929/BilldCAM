import { describe, expect, it } from 'vitest';
import { planCam } from '../cam/plan';
import type { StockBox } from '../cam/stock';
import { makeTwoSidedJob, verifyTwoSided } from './twoSided';

/** As in safety.test.ts. For a long run: SAFETY_JOBS=1000 SAFETY_SEED=5000 npx vitest run src/safety/twoSided */
const JOBS = Number(process.env.SAFETY_JOBS ?? 16);
const SEED = Number(process.env.SAFETY_SEED ?? 1);

describe(`${JOBS} made-up two-sided jobs`, () => {
  it.each(Array.from({ length: JOBS }, (_, i) => SEED + i))('job %i is safe to run', (seed) => {
    const job = makeTwoSidedJob(seed);
    expect(verifyTwoSided(job).issues, job.notes.join('\n')).toEqual([]);
  }, 60_000);
});

it('notices a board that was turned the wrong way', () => {
  // Turned about the other axis, the bottom comes out half a turn round from where it belongs.
  const wrong = [1, 2, 3, 4, 5, 6].filter((seed) => {
    const job = makeTwoSidedJob(seed);
    const box = planCam(job.doc).stock as StockBox;
    const under = job.under.map((c) => ({ ...c, edge: (x: number, y: number) => c.edge(box.minX + box.maxX - x, box.minY + box.maxY - y) }));
    return verifyTwoSided({ ...job, under }).issues.length > 0;
  });
  expect(wrong.length).toBeGreaterThan(3);
}, 60_000);
