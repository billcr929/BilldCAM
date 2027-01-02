import { describe, expect, it } from 'vitest';
import { createDocument, type BilldDocument, type Stock } from '../core/model';
import { exportGcode } from '../cam/export';
import { MACHINES } from '../cam/post';
import { planCam } from '../cam/plan';
import { HARD_MAPLE } from '../cam/testJobs';
import { check, type Asked, type Bit, type Block } from './checker';
import { interpret, type Dialect } from './interpreter';
import { draw, makeJob, run, type Job } from './jobs';
import { polygon, rectangle, type Shape } from './shapes';
import { verify } from './verify';

/** Jobs in a normal run. For a long one: SAFETY_JOBS=2000 SAFETY_SEED=5000 npx vitest run src/safety */
const JOBS = Number(process.env.SAFETY_JOBS ?? 24);
const SEED = Number(process.env.SAFETY_SEED ?? 1);

const BLOCK: Block = { minX: 0, minY: 0, maxX: 60, maxY: 60, bottom: -10, top: 0 };
const BIT: Bit = { number: 1, type: 'flat', diameter: 6 };
const ASKED: Asked = { name: 'Cut', bit: BIT, rpm: 18000, feed: 1000, plunge: 300, passDepth: 3 };
const HEAD = ['G90 G94 G17 G40 G49 G80', 'G91.1', 'G21', '( Operation 1: Cut )', 'M3 S18000', 'G0 Z5'];

/** What the checker says about a short program. */
function dangers(lines: string[], { asked = [ASKED], head = HEAD, bit = BIT } = {}) {
  return check([{ gcode: [...head, ...lines, 'G0 Z5', 'M5', 'M30'].join('\n'), bit, operations: asked }], BLOCK, 0.5);
}
const names = (r: { findings: { danger: string }[] }) => [...new Set(r.findings.map((f) => f.danger))];

describe('the checker catches bad moves', () => {
  const good = ['G0 X20 Y20', 'G0 Z1', 'G1 Z-3 F300', 'G1 X40 F1000', 'G1 Z-6 F300', 'G1 X20 F1000'];

  it('passes a good program', () => expect(dangers(good).findings).toEqual([]));

  it.each([
    ['a rapid down into wood', ['G0 X20 Y20', 'G0 Z-2'], ['rapid-below-top', 'rapid-into-wood']],
    ['a rapid across below the top, even where it is cleared', [...good, 'G0 X40'], ['rapid-below-top', 'rapid-into-wood']],
    // Bill (1-2): never at rapid below the stock top, even down into a cut already made. Straight up out of one is fine.
    ['a rapid down into a cleared cut', [...good, 'G0 Z5', 'G0 Z-1', 'G1 Z-6 F300'], ['rapid-below-top']],
    ['a rapid straight up out of the cut, then down above the top', [...good, 'G0 Z5', 'G0 Z1', 'G1 Z-6 F300'], []],
    ['a bite deeper than the pass depth', ['G0 X20 Y20', 'G1 Z-4 F300'], ['too-deep']],
    ['cutting below the stock', [...good, 'G1 Z-9 F300', 'G1 Z-11'], ['below-stock']],
    ['a plunge at the cutting feed', ['G0 X20 Y20', 'G1 Z-3 F1000'], ['plunge-too-fast']],
    ['a ramp that sinks too fast', ['G0 X20 Y20', 'G1 Z0 F300', 'G1 X22 Z-2 F1000'], ['plunge-too-fast']],
    ['a feed faster than asked', ['G0 X20 Y20', 'G1 Z-3 F300', 'G1 X40 F2000'], ['wrong-feed']],
    ['cutting with no feed', ['G0 X20 Y20', 'G1 Z-3'], ['wrong-feed']],
    ['a stopped spindle', ['M5', 'G0 X20 Y20', 'G1 Z-3 F300'], ['spindle']],
    ['the wrong spindle speed', ['S9000', 'G0 X20 Y20', 'G1 Z-3 F300'], ['spindle']],
    ['a word it doesn’t know', ['G0 X20 Y20 A5'], ['unreadable']],
    ['a code it doesn’t know', ['G28', 'G0 X20 Y20'], ['unreadable']],
  ])('%s', (_what, lines, want) => expect(names(dangers(lines))).toEqual(want));

  it('a sideways move before lifting, at the start', () => {
    expect(names(dangers(['G0 X20 Y20'], { head: HEAD.slice(0, -1) }))).toContain('unknown-position');
    for (const l of ['G0 X20 Z5', 'G0 Y20 Z5']) expect(names(dangers([l], { head: HEAD.slice(0, -1) }))).toContain('unknown-position');
  });

  it('a sideways move after a bit change, until it lifts again', () => {
    const two: Asked = { ...ASKED, name: 'Next', bit: { ...BIT, number: 2, diameter: 3 } };
    const change = ['G0 Z5', 'M5', '( Operation 2: Next )', 'M6 T2', 'G43 H2', 'M3 S18000'];
    const asked = [ASKED, two];
    expect(names(dangers([...good, ...change, 'G0 X10 Y10', 'G0 Z1'], { asked }))).toEqual(['unknown-position']);
    expect(dangers([...good, ...change, 'G0 Z5', 'G0 X10 Y10', 'G0 Z1'], { asked }).findings).toEqual([]);
  });

  it('an operation run with another operation’s bit', () => {
    const other: Asked = { ...ASKED, bit: { ...BIT, diameter: 3 } };
    expect(names(dangers(good, { asked: [other] }))).toEqual(['wrong-bit']);
  });
});

describe('too-deep bites', () => {
  // Two slots 6 mm wide leave a wall between them; a last cut at full depth goes along it.
  const wall = (gap: number) => {
    const slot = (y: number) => ['G0 X20 Y' + y, 'G0 Z1', 'G1 Z-3 F300', 'G1 X40 F1000', 'G1 Z-6 F300', 'G1 X20 F1000', 'G0 Z5'];
    return [...slot(20.25), ...slot(26.25 + gap), `G0 X17 Y${23.25 + gap / 2}`, 'G0 Z1', 'G1 Z-3 F300', 'G1 Z-6', 'G1 X40 F1000'];
  };
  it('a thin wall is a real bite', () => expect(names(dangers(wall(1)))).toEqual(['too-deep']));

  it('a splinter at the corners of wide-spaced rings isn’t', () => {
    // The 0.16 mm splinters stand 7.18 mm tall; the pass depth is 1.7 mm.
    expect(verify(makeJob(5042)).issues).toEqual([]);
  });
});

describe('arcs', () => {
  it('cuts where the arc goes: a half circle the short, right way round', () => {
    const { findings, grid } = dangers(['G0 X20 Y30', 'G1 Z-3 F300', 'G2 X40 Y30 I10 J0 F1000']);
    expect(findings).toEqual([]);
    const at = (x: number, y: number) => grid.h[Math.floor(y / 0.5) * grid.nx + Math.floor(x / 0.5)];
    // Clockwise from the left end goes over the top.
    expect(at(30, 40)).toBe(-3);
    expect(at(30, 20)).toBe(0);
  });

  it('refuses arcs Mach3 would stop on, or might read the other way', () => {
    const says = (line: string, head = HEAD) => interpret([...head, 'G0 X20 Y30', line, 'M5', 'M30'].join('\n')).problems.map((p) => p.text);
    expect(says('G2 X40 Y30 I10 J0')).toEqual([]);
    expect(says('G2 X40.01 Y30 I10 J0')).toEqual([expect.stringContaining('off its circle')]);
    expect(says('G2 X40 Y30 I10 J0', HEAD.filter((h) => h !== 'G91.1'))).toEqual([expect.stringContaining('G91.1')]);
  });
});

describe(`${JOBS} made-up jobs`, () => {
  it.each(Array.from({ length: JOBS }, (_, i) => SEED + i))('made-up job %i: turning a toolpath off leaves the others’ moves alone', (seed) => {
    const { doc } = makeJob(seed, { drill: true });
    // Cuts lift over the tabs beside them, so with tabs they do change.
    const plain = doc.toolpaths.reduce((d, t) => (t.tabs ? run(d, { type: 'updateToolpath', id: t.id, patch: { tabs: 0 } }) : d), doc);
    const cuts = (d: BilldDocument) => new Map(planCam(d).rows.filter((r) => !r.error).map((r) => [r.toolpath!.id, r.moves]));
    const all = cuts(plain);
    for (const t of plain.toolpaths.filter((t) => t.enabled)) {
      const now = cuts(run(plain, { type: 'updateToolpath', id: t.id, patch: { enabled: false } }));
      for (const [id, moves] of all) if (id !== t.id && now.has(id)) expect(now.get(id), `${id} with ${t.name} off`).toEqual(moves);
    }
  });

  // One test per job, so a failure names its seed: makeJob(seed) builds it again.
  it.each(Array.from({ length: JOBS }, (_, i) => SEED + i))('job %i is safe to run', (seed) => {
    const job = makeJob(seed);
    const issues = verify(job).issues;
    expect(issues, job.notes.join('\n')).toEqual([]);
  }, 60_000);
});

describe(`${JOBS} made-up jobs with holes the bit’s own size`, () => {
  it.each(Array.from({ length: JOBS }, (_, i) => SEED + i))('job %i is safe to run', (seed) => {
    const job = makeJob(seed, { drill: true });
    expect(verify(job).issues, job.notes.join('\n')).toEqual([]);
  }, 60_000);
});

describe('each machine’s own rules', () => {
  const says = (dialect: Dialect, lines: string[]) => interpret([...lines, 'G0 Z5', 'M5', 'M30'].join('\n'), dialect).problems.map((p) => p.text);
  const start = ['G90 G94 G17', 'G91.1', 'G21', 'G54'];
  it('passes a plain start', () => {
    expect(says('grbl', [...start, 'M3 S18000', 'G4 P3'])).toEqual([]);
    expect(says('mach4', [...start, 'T1 M6', 'G43 H1'])).toEqual([]);
    expect(says('linuxcnc', [...start, 'G64 P0.025', 'T1 M6', 'G43 H1'])).toEqual([]);
  });
  it.each<[Dialect, string, string]>([
    ['grbl', 'T2 M6', 'can’t change bits'],
    ['grbl', 'G43 H2', 'no G43'],
    ['grbl', '%', '%'],
    ['grbl', 'O0001 (x)', 'O word'],
    ['grbl', '( Sign! )', 'live command'],
    ['grbl', '( 60° V-Bit )', 'plain text'],
    ['grbl', `( ${'x'.repeat(80)} )`, 'too long'],
    ['grbl', 'G4', 'no sensible length'],
    ['mach4', 'G4 P3', 'depends on the machine'],
    ['mach4', 'G49', 'drops the bit length'],
    ['linuxcnc', 'O0001 (x)', 'O word'],
    ['linuxcnc', '(MSG, hello)', 'act on'],
    ['linuxcnc', '(x)', 'corner rounding'],
    ['linuxcnc', 'G64', 'corner rounding'],
    ['linuxcnc', 'G64 P0.5', 'corner rounding'],
  ])('%s refuses %s', (dialect, line, want) => expect(says(dialect, [...start, line]).join('; ')).toContain(want));
});

// The same made-up jobs, written for each other machine and read by its own rules.
// Fewer of them: the moves are the ones checked above, only the lines around them differ.
const OTHER_JOBS = Math.ceil(JOBS / 4);
describe.each(MACHINES.slice(1))(`${OTHER_JOBS} made-up jobs for $name`, (machine) => {
  it.each(Array.from({ length: OTHER_JOBS }, (_, i) => SEED + i))('job %i is safe to run', (seed) => {
    const job = makeJob(seed);
    expect(verify(job, machine).issues, job.notes.join('\n')).toEqual([]);
  }, 60_000);
});

/** One part with one cut in it, cut with the 1/4" bit and the test numbers in testJobs.ts. */
function onePart(inner: Shape, depth: number | null, height = 18): Job {
  const part = rectangle(0, 0, 120, 80);
  const a = draw(createDocument('mm'), part);
  const b = draw(a.doc, inner);
  const stock: Stock = {
    size: { kind: 'box', minX: -85, minY: -65, maxX: 85, maxY: 65 },
    thickness: { kind: 'model' },
    modelAt: 'top',
    zZero: 'top',
    xyZero: { kind: 'anchor', fx: 0.5, fy: 0.5 },
    safeZ: 5,
    material: HARD_MAPLE,
  };
  let doc = run(
    b.doc,
    { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: a.key }], start: { kind: 'sketch' }, go: { kind: 'distance', d: height } },
    { type: 'addStep', kind: 'cut', profiles: [{ kind: 'shape', key: b.key }], start: { kind: 'top' }, go: depth === null ? { kind: 'through' } : { kind: 'distance', d: depth } },
    { type: 'setStock', stock },
  );
  doc = run(doc, { type: 'acceptToolpaths', toolpaths: planCam(doc).proposals.map((p) => p.spec) });
  const cut = { stepId: doc.steps[1]!.id, key: b.key, edge: inner.edge, floor: depth === null ? -Infinity : height - depth };
  return { seed: 0, doc, mode: 'perBit', partTop: height, parts: [{ key: a.key, edge: part.edge, outline: part.outline }], cuts: [cut], notes: [] };
}

const change = (job: Job, i: number, patch: object): Job => ({ ...job, doc: run(job.doc, { type: 'updateToolpath', id: job.doc.toolpaths[i]!.id, patch }) as BilldDocument });
const faults = (job: Job) => [...new Set(verify(job).issues.map((i) => i.fault))];

describe('a plain job', () => {
  it('has nothing wrong with it', () => {
    const job = onePart(rectangle(0, 0, 80, 20), 10);
    expect(exportGcode(job.doc, planCam(job.doc), 'x', 'perBit')).toHaveLength(1);
    expect(faults(job)).toEqual([]);
  });
});

describe('faults this check found, now fixed', () => {
  it('a stepover over half the bit clears the whole pocket', () => {
    const job = change(onePart(rectangle(0, 0, 80, 13.9), 10), 0, { stepover: 0.6, bottomFinish: { passes: 1, leave: 0.5, stepover: 0.4 } });
    expect(faults(job)).toEqual([]);
  });

  it('side finish passes leave the tabs standing', () => {
    const hole = polygon([[-35, -20], [35, -12], [-5, 25]]);
    for (const reverse of [false, true]) expect(faults(change(onePart(hole, null), 0, { tabs: 2, sideFinish: { passes: 2, step: 0.4, reverse } }))).toEqual([]);
  });

  it('a cut that starts below uncleared wood keeps its start depth, says so, and never rapids into the wood', () => {
    // Bill's choice (12-27): turning one toolpath off never changes another's moves.
    const job = change(onePart(rectangle(0, 0, 80, 20), 10), 0, { startDepth: 7, cutDepth: 3 });
    expect(planCam(job.doc).rows[0]!.woodAbove).toBeGreaterThan(0);
    expect(faults(job).filter((f) => f !== 'not-cleared')).toEqual([]);
  });

  it('a small cut-out gets the tabs asked for, or an error', () => {
    const job = change(onePart(rectangle(0, 0, 14, 12), null), 0, { tabs: 4 });
    expect(planCam(job.doc).rows[0]!.error ?? faults(job)).toMatch(/tabs/i);
  });
});
