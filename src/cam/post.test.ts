import { describe, expect, it } from 'vitest';
import type { BilldDocument } from '../core/model';
import { exportGcode, postJob, simPrograms } from './export';
import { planCam } from './plan';
import { createGrid, simulate } from './sim';
import type { StockBox } from './stock';
import { GRBL, LINUXCNC, MACH4, MACHINES, gcodeFiles, operationsOf, slug, writeProgram, type PostDefinition, type PostJob, type PostOperation } from './post';
import { golden } from './testGolden';
import { IN, centredStock, coasterWayA, run } from './testJobs';

function accepted(doc: BilldDocument): BilldDocument {
  const plan = planCam(doc);
  return run(doc, { type: 'acceptToolpaths', toolpaths: plan.proposals.map((p) => p.spec) });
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

  it.each([
    ['in', GRBL],
    ['mm', GRBL],
    ['in', MACH4],
    ['mm', LINUXCNC],
    ['in', LINUXCNC],
  ] as const)('coaster (%s) for $name', (units, machine) => {
    const doc = accepted(run(coasterWayA(), { type: 'setUnits', units }, { type: 'setStock', stock: centredStock(5 * IN) }));
    const files = exportGcode(doc, planCam(doc), 'coaster', 'perBit', machine);
    if (typeof files === 'string') throw new Error(files);
    expect(files).toHaveLength(1);
    // The moves are the Mach3 file's own, so the golden file holds the first and last lines only.
    const mach3 = exportGcode(doc, planCam(doc), 'coaster', 'perBit');
    if (typeof mach3 === 'string') throw new Error(mach3);
    const moves = (t: string) => t.split('\n').map((l) => l.replace(/^N\d+ /, '')).filter((l) => /^(G[0-3] )?[XYZ]/.test(l));
    expect(moves(files[0]!.text)).toEqual(moves(mach3[0]!.text));
    const lines = files[0]!.text.trimEnd().split('\n');
    golden(`coaster-${machine.id}-${units}-ends.${machine.fileExtension}`, [...lines.slice(0, 14), '( ... )', ...lines.slice(-3)].join('\n') + '\n');
  });
});

describe('Mach3 program', () => {
  const doc = accepted(run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN) }));
  const job = postJob(doc, planCam(doc), 'coaster') as PostJob;
  const text = writeProgram(job);
  const lines = text.trimEnd().split('\n');

  it('starts with the Mach3 header and ends with the spindle off and M30', () => {
    expect(lines.slice(0, 10)).toEqual([
      'N10 ( Job: coaster )',
      'N20 G90 G94 G17 G40 G49 G80',
      'N30 G91.1',
      'N40 G20',
      'N50 G54',
      'N60 ( Operation 1: Pocket1 )',
      'N70 ( Tool 1: 1/4in Flat End Mill )'.replace('1/4in', '1/4"'),
      'N80 M3 S18000',
      'N90 G0 Z0.2000',
      'N100 X0.0044 Y-0.0997',
    ]);
    expect(lines.slice(-3)).toEqual([expect.stringMatching(/^N\d+ G0 Z0\.2000$/), expect.stringMatching(/^N\d+ M5$/), expect.stringMatching(/^N\d+ M30$/)]);
  });

  it('never goes below the bottom of the stock, and rapids stay clear of the wood', () => {
    let g = '';
    let z = 0;
    let floor = 0;
    for (const l of lines) {
      const gm = /\b(G[0-3])\b/.exec(l);
      if (gm) g = gm[1]!;
      const zm = /Z(-?\d+\.\d+)/.exec(l);
      if (zm) {
        const was = z;
        z = Number(zm[1]);
        expect(z).toBeGreaterThanOrEqual(-0.5);
        // A rapid straight down stops 1 mm above the floor cut so far, or the top of the stock; one may go straight up out of the cut.
        if (g === 'G0') expect(z > floor + 0.039 || (z > was && !/X|Y/.test(l))).toBe(true);
        else floor = Math.min(floor, z);
      }
      if (g === 'G0' && /X|Y/.test(l)) expect(z).toBeCloseTo(0.2, 6);
    }
  });

  it('starts line numbers over before they reach six digits', () => {
    const op = job.operations[0]!;
    const moves = Array.from({ length: 12_000 }, (_, i) => ({ ...op.moves[op.moves.length - 1]!, x: i % 2, y: 0 }));
    const numbers = gcodeFiles({ ...job, operations: [{ ...op, moves }] }, 'perBit')[0]!.text.split('\n').flatMap((l) => /^N(\d+)/.exec(l)?.[1] ?? []).map(Number);
    expect(numbers.length).toBeGreaterThan(12_000);
    expect(Math.max(...numbers)).toBe(99_990);
    expect(numbers[9999]).toBe(10);
  });

  it('writes plunges at the plunge rate and cuts at the feed rate, in inches per minute', () => {
    expect(text).toContain('F20.0000');
    expect(text).toContain('F60.0000');
    expect(text).not.toMatch(/F(?!20\.0000|60\.0000)\d/);
  });

  it('splits by bit in cutting order, or writes one file that pauses to change bits', () => {
    const two: PostJob = { ...job, operations: [job.operations[0]!, { ...job.operations[1]!, tool: { ...job.operations[1]!.tool, id: 'em125', number: 2, name: '1/8" Flat End Mill' } }] };
    expect(gcodeFiles(two, 'perBit').map((f) => f.name)).toEqual(['coaster-1-1-4in-flat-end-mill.tap', 'coaster-2-1-8in-flat-end-mill.tap']);
    const single = gcodeFiles(two, 'single');
    expect(single.map((f) => f.name)).toEqual(['coaster.tap']);
    // Bill (12-28): lift, stop the spindle, say which bit, pause; then start the spindle and lift to safe Z before any move across.
    expect(single[0]!.text).toMatch(/N\d+ G0 Z0\.2000\nN\d+ M5\nN\d+ \( Change to T2 1\/8" Flat End Mill, set Z zero, then Cycle Start \)\nN\d+ M0\nN\d+ M3 S18000\nN\d+ G0 Z0\.2000\nN\d+ X/);
    expect(single[0]!.text).not.toMatch(/M6|G43/);
    // The first move after the change states its feed again.
    const after = single[0]!.text.split('M0')[1]!;
    expect(after).toMatch(/F\d/);
    // The tool table way, for machines set up for it.
    expect(writeProgram(two)).toMatch(/N\d+ G0 Z0\.2000\nN\d+ M5\nN\d+ M6 T2\nN\d+ G43 H2\nN\d+ M3 S18000/);
  });

  it('pauses where the job ends, when an end position is set', () => {
    const two: PostJob = { ...job, end: { x: 0, y: 100, z: job.safe + 50 }, operations: [job.operations[0]!, { ...job.operations[1]!, tool: { ...job.operations[1]!.tool, id: 'em125', number: 2, name: '1/8" Flat End Mill' } }] };
    expect(gcodeFiles(two, 'single')[0]!.text).toMatch(/G0 Z0\.2000\nN\d+ M5\nN\d+ G0 Z2\.1685\nN\d+ G0 X0\.0000 Y3\.9370\nN\d+ \( Change to T2 [^)]*\)\nN\d+ M0\n/);
  });

  it('one file per bit takes in every toolpath with that bit; one per toolpath keeps them apart', () => {
    const [a, b] = job.operations as [PostOperation, PostOperation];
    const small = { ...b.tool, id: 'em125', number: 2, name: '1/8" Flat End Mill' };
    const three: PostJob = { ...job, operations: [a, { ...b, tool: small }, { ...a, name: 'Again' }] };
    const perTool = gcodeFiles(three, 'perTool');
    expect(perTool.map((f) => f.name)).toEqual(['coaster-1-1-4in-flat-end-mill.tap', 'coaster-2-1-8in-flat-end-mill.tap']);
    expect(perTool.map((f) => operationsOf(f)!.map((o) => o.name))).toEqual([[a.name, 'Again'], [b.name]]);
    expect(perTool[0]!.text).not.toMatch(/M6|M0\n/);
    expect(gcodeFiles(three, 'perBit')).toHaveLength(3);
    const each = gcodeFiles(three, 'perToolpath');
    expect(each.map((f) => f.name)).toEqual([`coaster-1-${slug(a.name)}.tap`, `coaster-2-${slug(b.name)}.tap`, 'coaster-3-again.tap']);
    for (const f of each) expect(f.text.match(/\( Operation \d+:/g)).toHaveLength(1);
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
    expect(writeProgram({ ...job, programName: 'my (test) job' })).toContain('( Job: my  test  job )');
  });

  it('makes file names from job and bit names', () => {
    expect(slug('Coaster #2 (maple)')).toBe('coaster-2-maple');
    expect(slug('60° V-Bit')).toBe('60deg-v-bit');
  });
});

describe('other machines', () => {
  const doc = accepted(run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN) }));
  const job = postJob(doc, planCam(doc), 'coaster') as PostJob;
  const two: PostJob = { ...job, operations: [job.operations[0]!, { ...job.operations[1]!, tool: { ...job.operations[1]!.tool, id: 'em125', number: 2, name: '1/8" Flat End Mill' } }] };

  it('GRBL gets one file per bit, even when one file is asked for', () => {
    const files = gcodeFiles(two, 'single', GRBL);
    expect(files.map((f) => f.name)).toEqual(['coaster-1-1-4in-flat-end-mill.nc', 'coaster-2-1-8in-flat-end-mill.nc']);
    for (const f of files) expect(f.text).not.toMatch(/M6|G43|%|^O/m);
    expect(() => writeProgram(two, GRBL)).toThrow("can't change bits");
  });

  it.each(MACHINES.slice(1))('Simulate reads the $name file and cuts the same as for Mach3', (machine) => {
    const stock = planCam(doc).stock as StockBox;
    const cut = (m: PostDefinition) => {
      const grid = createGrid(stock, stock.bottom, stock.top, 0.5);
      expect(simulate(grid, simPrograms(two, m), stock.zero)).toEqual({ moves: expect.any(Number), hits: [] });
      return grid.h;
    };
    expect(cut(machine)).toEqual(cut(MACHINES[0]!));
  });

  it('GRBL waits for the spindle each time its speed changes', () => {
    const ops = job.operations;
    const text = writeProgram({ ...job, operations: [ops[0]!, { ...ops[1]!, cut: { ...ops[1]!.cut, rpm: 12000 } }] }, GRBL);
    expect(text.match(/M3 S\d+\nG4 P3\n/g)).toHaveLength(2);
  });

  it.each([MACH4, LINUXCNC])('$name loads every bit, the first too, in one file', (machine) => {
    // The tool table way: the machine takes each bit's length from its table.
    const file = { text: writeProgram(two, machine) };
    expect(file.text).toMatch(/M5\nT1 M6\nG43 H1\nM3 S18000\nG0 Z0\.2000\nX/);
    expect(file.text).toMatch(/G0 Z0\.2000\nM5\nT2 M6\nG43 H2\nM3 S18000\nG0 Z0\.2000\nX/);
    // One bit in the job: it is already in, zeroed by hand.
    expect(writeProgram(job, machine)).not.toMatch(/M6|G43/);
  });

  it('LinuxCNC limits corner rounding in the units of the job', () => {
    expect(writeProgram(job, LINUXCNC)).toMatch(/G20\nG54\nG64 P0\.001\n/);
    expect(writeProgram({ ...job, units: 'mm' }, LINUXCNC)).toMatch(/G21\nG54\nG64 P0\.025\n/);
  });

  it.each(MACHINES.slice(1))('$name comments are short, plain text', (machine) => {
    const op = job.operations[0]!;
    const text = writeProgram({ ...job, programName: 'MSG, Señor’s sign! (50% ~ ok?) — für Zoë', operations: [{ ...op, name: 'Pocket '.repeat(40), tool: { ...op.tool, name: '60° V-Bit 1/2"' } }] }, machine);
    expect(text).toContain('( Tool 1: 60deg V-Bit 1/2in )');
    expect(text).toMatch(/^\( Job: MSG, Sen/);
    expect(text).not.toMatch(/[^\x20-\x7e\n]|[!?~%]/);
    expect(Math.max(...text.split('\n').map((l) => l.length))).toBeLessThan(80);
  });
});
