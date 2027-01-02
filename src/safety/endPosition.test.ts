import { describe, expect, it } from 'vitest';
import { MACHINES } from '../cam/post';
import { interpret, type Dialect } from './interpreter';
import { makeJob, run } from './jobs';
import { Rand } from './shapes';
import { verify } from './verify';

/** As in safety.test.ts. For a long run: SAFETY_JOBS=1000 SAFETY_SEED=5000 npx vitest run src/safety/endPosition */
const JOBS = Number(process.env.SAFETY_JOBS ?? 12);
const SEED = Number(process.env.SAFETY_SEED ?? 1);

// Made-up jobs that send the bit somewhere at the end: the cut itself must stay
// safe, and every file must lift first, stop the spindle, then go to the spot.
describe.each(MACHINES.map((m) => [m.name, m] as const))('end position on %s', (_name, machine) => {
  it.each(Array.from({ length: JOBS }, (_, i) => SEED + i))('job %i', (seed) => {
    const made = makeJob(seed);
    const r = new Rand(seed + 777);
    const stock = made.doc.stock!;
    // Now and then lower than safe Z, which must win.
    const endAt = { x: r.num(-900, 900), y: r.num(-900, 900), z: r.num(0.5, 90) };
    const job = { ...made, doc: run(made.doc, { type: 'setStock', stock: { ...stock, endAt } }) };
    const verdict = verify(job, machine);
    expect(verdict.issues, job.notes.join('\n')).toEqual([]);
    for (const f of verdict.files) {
      const { motions, problems } = interpret(f.text, machine.id as Dialect);
      expect(problems).toEqual([]);
      const last = motions[motions.length - 1]!;
      expect(last).toMatchObject({ kind: 'rapid', rpm: 0 });
      expect(last.to.x).toBeCloseTo(endAt.x, 2);
      expect(last.to.y).toBeCloseTo(endAt.y, 2);
      expect(last.from.z).toBe(last.to.z);
      // Heights are above Z zero, which may be the top or the bottom of the stock.
      // The trips there to change bits (Bill 12-28), and the lift before each, don't count.
      // Inch files are rounded to 0.0001", so not quite there.
      const atEnd = (m: (typeof motions)[number]) => Math.abs(m.to.x - endAt.x) < 0.005 && Math.abs(m.to.y - endAt.y) < 0.005;
      const trip = new Set(motions.flatMap((m, i) => (atEnd(m) ? [m, motions[i - 1]] : [])));
      const cutTop = Math.max(...motions.filter((m) => m.kind === 'rapid' && !trip.has(m)).map((m) => m.to.z));
      expect(last.to.z).toBeCloseTo(cutTop + Math.max(0, endAt.z - stock.safeZ), 1);
      const lift = motions[motions.length - 2]!;
      expect([lift.to.x, lift.to.y]).toEqual([lift.from.x, lift.from.y]);
    }
  }, 60_000);
});
