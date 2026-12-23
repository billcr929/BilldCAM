import { appendFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cutHalf, fit, makeInlay } from './inlays';

/** For a long run: SAFETY_JOBS=200 SAFETY_SEED=5000 npx vitest run src/safety/inlays */
const JOBS = Number(process.env.SAFETY_JOBS ?? 6);
const SEED = Number(process.env.SAFETY_SEED ?? 1);

describe('made-up inlays', () => {
  it.each(Array.from({ length: JOBS }, (_, i) => SEED + i))('job %i: both halves are safe to cut and fit', (seed) => {
    const { doc, inlay, notes } = makeInlay(seed);
    // The even gap round a straight insert is a fraction of a cell, so it takes a finer grid to measure.
    const cell = inlay.kind === 'v' ? 0.2 : 0.1;
    const pocket = cutHalf(doc, 'pocket', cell);
    const plug = cutHalf(doc, 'plug', cell);
    expect([...pocket.findings, ...plug.findings], notes).toEqual([]);
    const f = fit(doc, pocket.grid, plug.grid);
    if (process.env.SAFETY_JOBS) appendFileSync('/tmp/inlays.log', `${seed} ${inlay.kind} ${inlay.glueGap.toFixed(2)} ${inlay.sawGap.toFixed(2)} ${JSON.stringify(f)}\n`);
    // A grid cell on a 60° wall is off by up to 0.1 mm. With next to no glue gap, so are the V-bit's ridges.
    expect(f.clash, notes).toBeLessThan(inlay.glueGap < 0.2 ? 0.2 : 0.1);
    expect(f.seam, notes).toBeLessThan(inlay.kind === 'v' ? 0.08 : inlay.clearance + 0.06);
    if (inlay.kind === 'v') expect(f.saw, notes).toBeGreaterThan(inlay.sawGap / 4);
  }, 120_000);
});
