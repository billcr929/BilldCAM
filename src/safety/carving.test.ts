import { describe, expect, it } from 'vitest';
import { bitRise, check, type Asked, type Bit } from './checker';
import { makeCarving, roughOnly, verifyCarving, type Carving } from './carvings';

/** Jobs in a normal run. For a long one: CARVE_JOBS=200 SAFETY_SEED=5000 npx vitest run src/safety/carving */
const JOBS = Number(process.env.CARVE_JOBS ?? 8);
const SEED = Number(process.env.SAFETY_SEED ?? 1);

describe(`${JOBS} made-up 3D carvings`, () => {
  it.each(Array.from({ length: JOBS }, (_, i) => SEED + i))('carving %i is safe to run', (seed) => {
    const job = makeCarving(seed);
    expect(verifyCarving(job).issues, job.notes.join('\n')).toEqual([]);
    const rough = roughOnly(job);
    if (rough) expect(verifyCarving(rough).issues, `Roughing only\n${job.notes.join('\n')}`).toEqual([]);
  }, 120_000);
});

// A neighbouring model gouged, and too-deep bites beside steep walls. The last two shave 0.1 mm off
// a wall with the steep end of a tapered bit's ball, which the check used to call a deep bite.
describe('3D carvings that once went wrong', () => {
  it.each([156, 226, 5305371, 5305390])('carving %i', (seed) => expect(verifyCarving(makeCarving(seed)).issues).toEqual([]), 120_000);
});

describe('the 3D check catches', () => {
  const job = makeCarving(103);
  const faults = (over: Partial<Carving>) => [...new Set(verifyCarving({ ...job, ...over }).issues.map((i) => i.fault))];

  it('nothing in a good job', () => expect(faults({})).toEqual([]));

  it('a model cut too deep: the same G-code against one 0.1 mm bigger all round', () => {
    // The triangles say how things should be; stretch the job's size after the fact.
    const { doc } = job;
    const [r] = doc.reliefs!;
    const v = verifyCarving(job, { ...doc, reliefs: [{ ...r!, size: [r!.size[0] + 0.2, r!.size[1] + 0.2, r!.size[2]] }, ...doc.reliefs!.slice(1)] });
    expect(v.issues.map((i) => i.fault)).toContain('gouge');
  });

  it('wood left standing: the same G-code against a model 0.3 mm lower', () => {
    const { doc } = job;
    const v = verifyCarving(job, { ...doc, reliefs: doc.reliefs!.map((r) => ({ ...r, depth: r.depth + 0.3 })) });
    expect(v.issues.map((i) => i.fault)).toContain('not-cleared');
  });
});

describe('the shank and collet nut', () => {
  const body = { cutLength: 5, shank: 6, stickOut: 9, nut: 20 };
  const go = (bit: Bit, depth: number) => {
    const asked: Asked = { name: 'Cut', bit, rpm: 18000, feed: 1000, plunge: 300, passDepth: 20 };
    const gcode = ['G90 G94 G17 G40 G49 G80', 'G91.1', 'G21', '( Operation 1: Cut )', 'M3 S18000', 'G0 Z5', 'G0 X20 Y20', 'G0 Z1', `G1 Z-${depth} F300`, 'G1 X40 F1000', 'G0 Z5', 'M5', 'M30'].join('\n');
    return check([{ gcode, bit, operations: [asked] }], { minX: 0, minY: 0, maxX: 60, maxY: 60, bottom: -20, top: 0 }, 0.5).findings.map((f) => f.danger);
  };
  const bit: Bit = { number: 1, type: 'flat', diameter: 6, body };
  it('clear the wood in a shallow slot', () => expect(go(bit, 4)).toEqual([]));
  it('a slot deeper than the cutting edge rubs the shank', () => expect(go(bit, 7)).toEqual(['shank-hit']));
  it('deeper still, the nut hits', () => expect(go(bit, 11)).toEqual(['shank-hit', 'nut-hit']));
  it('a shank wider than the bit hits the sides', () => expect(go({ ...bit, diameter: 3 }, 7)).toEqual(['shank-hit']));
});

describe('the shape of a tapered ball nose', () => {
  it('is round at the tip, then straight', () => {
    const bit: Bit = { number: 1, type: 'taperball', diameter: 6, tip: 2, taper: 10 };
    expect(bitRise(bit, 0)).toBe(0);
    expect(bitRise(bit, 0.5)).toBeCloseTo(1 - Math.sqrt(0.75), 9);
    const slope = (bitRise(bit, 3) - bitRise(bit, 2)) / 1;
    expect(slope).toBeCloseTo(1 / Math.tan(Math.PI / 18), 6);
    // No step where they meet.
    const join = Math.cos(Math.PI / 18);
    expect(bitRise(bit, join + 1e-6) - bitRise(bit, join - 1e-6)).toBeLessThan(2e-5);
  });
});
