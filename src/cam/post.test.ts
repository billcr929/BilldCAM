/// <reference types="node" />
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { BilldDocument } from '../core/model';
import { exportGcode, postJob } from './export';
import { planCam } from './plan';
import { gcodeFiles, slug, writeProgram, type PostJob } from './post';
import { IN, centredStock, coasterWayA, run } from './testJobs';

const here = dirname(fileURLToPath(import.meta.url));
const GOLDEN = join(here, 'golden');

function accepted(doc: BilldDocument): BilldDocument {
  const plan = planCam(doc);
  return run(doc, { type: 'acceptToolpaths', toolpaths: plan.proposals.map((p) => p.spec) });
}

/**
 * Golden G-code: the exact files saved for known jobs. A change that alters a
 * toolpath, even by accident, fails here. When a change is meant to alter
 * them, run `UPDATE_GOLDEN=1 npx vitest run src/cam/post.test.ts`, look at the
 * diff of src/cam/golden, and commit it with the change.
 */
function golden(name: string, text: string) {
  const file = join(GOLDEN, name);
  if (process.env.UPDATE_GOLDEN || !existsSync(file)) {
    mkdirSync(GOLDEN, { recursive: true });
    writeFileSync(file, text);
    if (!process.env.UPDATE_GOLDEN) throw new Error(`Wrote new golden file ${name}; run again`);
  }
  expect(text).toBe(readFileSync(file, 'utf8'));
}

describe('golden G-code', () => {
  it('coaster (inches, zero at the centre and top, one file per bit)', () => {
    const doc = accepted(run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN) }));
    const files = exportGcode(doc, planCam(doc), 'coaster', 'perBit');
    if (typeof files === 'string') throw new Error(files);
    expect(files.map((f) => f.name)).toEqual(['coaster-1-1-4in-flat-end-mill.tap']);
    golden('coaster-inch.tap', files[0]!.text);
  });

  it('coaster (millimetres, zero at the front-left corner and the bottom)', () => {
    const doc = accepted(
      run(coasterWayA(), { type: 'setUnits', units: 'mm' }, { type: 'setStock', stock: centredStock(5 * IN, { xyZero: { kind: 'anchor', fx: 0, fy: 0 }, zZero: 'bottom' }) }),
    );
    const files = exportGcode(doc, planCam(doc), 'coaster', 'perBit');
    if (typeof files === 'string') throw new Error(files);
    golden('coaster-mm-corner-bottom.tap', files[0]!.text);
  });
});

describe('Mach3 program', () => {
  const doc = accepted(run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN) }));
  const job = postJob(doc, planCam(doc), 'coaster') as PostJob;
  const text = writeProgram(job);
  const lines = text.trimEnd().split('\n');

  it('starts with the Mach3 header and ends with the spindle off and M30', () => {
    expect(lines.slice(0, 10)).toEqual([
      'N10 %',
      'N20 O0001 (coaster)',
      'N30 G90 G94 G17 G40 G49 G80',
      'N40 G91.1',
      'N50 G20',
      'N60 G54',
      'N70 ( Operation 1: Pocket1 )',
      'N80 ( Tool 1: 1/4in Flat End Mill )'.replace('1/4in', '1/4"'),
      'N90 M3 S18000',
      'N100 G0 Z0.2000',
    ]);
    expect(lines.slice(-3)).toEqual([expect.stringMatching(/^N\d+ G0 Z0\.2000$/), expect.stringMatching(/^N\d+ M5$/), expect.stringMatching(/^N\d+ M30$/)]);
  });

  it('never goes below the bottom of the stock, and rapids only at or above the top', () => {
    let g = '';
    let z = 0;
    for (const l of lines) {
      const gm = /\b(G[0-3])\b/.exec(l);
      if (gm) g = gm[1]!;
      const zm = /Z(-?\d+\.\d+)/.exec(l);
      if (zm) {
        z = Number(zm[1]);
        expect(z).toBeGreaterThanOrEqual(-0.5);
        // A rapid that moves Z down stops above the top of the stock.
        if (g === 'G0') expect(z).toBeGreaterThan(0);
      }
      if (g === 'G0' && /X|Y/.test(l)) expect(z).toBeCloseTo(0.2, 6);
    }
  });

  it('writes plunges at the plunge rate and cuts at the feed rate, in inches per minute', () => {
    expect(text).toContain('F20.0000');
    expect(text).toContain('F60.0000');
    expect(text).not.toMatch(/F(?!20\.0000|60\.0000)\d/);
  });

  it('splits by bit in cutting order, or writes one file with tool changes', () => {
    const two: PostJob = { ...job, operations: [job.operations[0]!, { ...job.operations[1]!, tool: { ...job.operations[1]!.tool, id: 'em125', number: 2, name: '1/8" Flat End Mill' } }] };
    expect(gcodeFiles(two, 'perBit').map((f) => f.name)).toEqual(['coaster-1-1-4in-flat-end-mill.tap', 'coaster-2-1-8in-flat-end-mill.tap']);
    const single = gcodeFiles(two, 'single');
    expect(single.map((f) => f.name)).toEqual(['coaster.tap']);
    // Lift, change, start the spindle, then lift to safe Z again before any move across.
    expect(single[0]!.text).toMatch(/N\d+ G0 Z0\.2000\nN\d+ M5\nN\d+ M6 T2\nN\d+ G43 H2\nN\d+ M3 S18000\nN\d+ G0 Z0\.2000\nN\d+ X/);
    // The first move after the change states its feed again.
    const after = single[0]!.text.split('M6 T2')[1]!;
    expect(after).toMatch(/F\d/);
  });

  it('starts the spindle at the new speed when the same bit runs at another speed', () => {
    const ops = job.operations;
    const text = writeProgram({ ...job, operations: [ops[0]!, { ...ops[1]!, cut: { ...ops[1]!.cut, rpm: 12000 } }] });
    expect(text).toMatch(/M3 S18000[\s\S]*M3 S12000/);
    expect(text).not.toContain('M6');
  });

  it('refuses two different bits with the same tool number in one job', () => {
    let doc = accepted(run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN) }));
    const m = doc.stock!.material;
    doc = run(doc, { type: 'setStock', stock: { ...doc.stock!, material: { ...m, tools: m.tools.map((t) => ({ ...t, number: 1 })) } } });
    doc = run(doc, { type: 'updateToolpath', id: doc.toolpaths[1]!.id, patch: { toolId: 'em125' } });
    expect(postJob(doc, planCam(doc), 'x')).toBe('1/4" Flat End Mill and 1/8" Flat End Mill have the same tool number (T1)');
  });

  it('keeps brackets out of comments', () => {
    expect(writeProgram({ ...job, programName: 'my (test) job' })).toContain('O0001 (my  test  job)');
  });

  it('makes file names from job and bit names', () => {
    expect(slug('Coaster #2 (maple)')).toBe('coaster-2-maple');
    expect(slug('60° V-Bit')).toBe('60deg-v-bit');
  });
});
