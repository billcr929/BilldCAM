import { describe, expect, it } from 'vitest';
import { makeCarvedJob, makeTiledJob, slideTrouble, unlikeWhole } from './tiles';
import { MACHINES } from '../cam/post';
import { makeRestJob } from './rest';
import { sideJob } from './sides';
import { verify } from './verify';

/** As in safety.test.ts. For a long run: SAFETY_JOBS=1000 SAFETY_SEED=5000 npx vitest run src/safety/tiles */
const JOBS = Number(process.env.SAFETY_JOBS ?? 16);
const SEED = Number(process.env.SAFETY_SEED ?? 1);

describe(`${JOBS} made-up jobs longer than the machine`, () => {
  it.each(Array.from({ length: JOBS }, (_, i) => SEED + i))('job %i is safe to run', (seed) => {
    const job = makeTiledJob(seed);
    if (!job) return;
    const { issues, files } = verify(job);
    expect([...issues, ...slideTrouble(job, files)], job.notes.join('\n')).toEqual([]);
  }, 60_000);
});

describe('rest machining across the seams', () => {
  it.each(Array.from({ length: Math.ceil(JOBS / 2) }, (_, i) => SEED + i))('job %i is safe to run', (seed) => {
    const job = makeTiledJob(seed, makeRestJob);
    if (!job) return;
    const { issues, files } = verify(job);
    expect([...issues, ...slideTrouble(job, files)], job.notes.join('\n')).toEqual([]);
  }, 60_000);
});

describe('cuts in the side of a part longer than the machine', () => {
  it.each(Array.from({ length: Math.ceil(JOBS / 4) }, (_, i) => SEED + i))('job %i is safe to run', (seed) => {
    const job = makeTiledJob(seed, sideJob);
    if (!job) return;
    const { issues, files } = verify(job);
    expect([...issues, ...slideTrouble(job, files)], job.notes.join('\n')).toEqual([]);
  }, 60_000);
});

describe.each(MACHINES.slice(1))('tiles for $name', (machine) => {
  it.each(Array.from({ length: Math.ceil(JOBS / 8) }, (_, i) => SEED + i))('job %i is safe to run', (seed) => {
    const job = makeTiledJob(seed);
    if (job) expect(verify(job, machine).issues, job.notes.join('\n')).toEqual([]);
  }, 60_000);
});

describe(`${JOBS} made-up V-carves longer than the machine`, () => {
  it.each(Array.from({ length: JOBS }, (_, i) => SEED + i))('job %i comes out as it does in one go', (seed) => {
    const job = makeTiledJob(seed, makeCarvedJob);
    if (!job) return;
    // The checker presses the bit down every 0.2 mm, so slopes come out up to that far apart (half as much on half the grid).
    const { by, at, findings } = unlikeWhole(job);
    expect(findings, job.notes.join('\n')).toEqual([]);
    expect(by, `${at}\n${job.notes.join('\n')}`).toBeLessThan(0.2);
  }, 60_000);
});

it('most made-up jobs can be tiled', () => {
  const seeds = Array.from({ length: 30 }, (_, i) => i + 1);
  expect(seeds.filter((s) => makeTiledJob(s)).length).toBeGreaterThan(20);
}, 60_000);
