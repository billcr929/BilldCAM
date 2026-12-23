import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { SimBit } from './bitCut';
import { postJob, simFiles, simPrograms } from './export';
import { readGcode } from './gcode';
import { planCam } from './plan';
import { Playback, type CellBox } from './playback';
import { createGrid, heightAt, simulate } from './sim';
import { cutExtent, guessStock, stockSides } from './simStock';
import type { StockBox } from './stock';
import { IN, centredStock, coasterWayA, run } from './testJobs';

const BIT: SimBit = { name: '6 mm', type: 'flat', diameter: 6 };
const file = (text: string, bit = BIT, name = 'a.tap') => {
  const motion = readGcode(text, 'mm', name);
  return { name, motion, bits: motion.tools.map(() => bit) };
};
const block = () => createGrid({ minX: 0, minY: 0, maxX: 40, maxY: 20 }, -10, 0, 0.5);
const make = (...lines: string[]) => new Playback(block(), [file(lines.join('\n'))]);

/** Down at x 10, 20 mm across at 600 mm/min (2 s), and up. */
const SLOT = ['G21', 'G0 Z5', 'X10 Y10', 'Z1', 'G1 Z-2 F180', 'X30 F600', 'G0 Z5'];

describe('playback', () => {
  it('starts with uncut wood and ends with what the job checker leaves', () => {
    const play = make(...SLOT);
    expect(play.time).toBe(0);
    expect(play.grid.h.every((z) => z === 0)).toBe(true);
    play.seek(play.duration);
    const g = block();
    simulate(g, [{ gcode: SLOT.join('\n'), toolRadius: 3 }], { x: 0, y: 0, z: 0 });
    expect(play.grid.h).toEqual(g.h);
  });

  it('takes as long as the feed rates say, with the bit where it should be', () => {
    const play = make(...SLOT);
    // The plunge is 3 mm at 180 mm/min (1 s), the slot 2 s, the lift 7 mm at rapid speed.
    const lift = (7 / 5000) * 60;
    play.seek(play.duration - lift - 1);
    expect(play.now().tip[0]).toBeCloseTo(20, 6);
    expect(play.now().tip[2]).toBeCloseTo(-2, 6);
    expect(play.now()).toMatchObject({ rapid: false, line: 6 });
    expect(play.now().feed).toBeCloseTo(600, 6);
    play.seek(play.duration - lift - 2.5);
    expect(play.now().tip).toEqual([10, 10, expect.closeTo(-0.5, 6)]);
    expect(play.now().line).toBe(5);
  });

  it('only cuts as far as the bit has got', () => {
    const play = make(...SLOT);
    play.seek(play.duration - (7 / 5000) * 60 - 1);
    const at = (x: number) => play.grid.h[20 * play.grid.nx + Math.floor(x / 0.5)]!;
    expect(at(20)).toBe(-2);
    expect(at(22.5)).toBe(-2);
    expect(at(23.5)).toBe(0);
  });

  it('reports every cell that changed', () => {
    const play = make(...SLOT);
    let seen = play.grid.h.slice();
    let box: CellBox | null = null;
    play.subscribe((b) => (box = b));
    for (let k = 1; k <= 40; k++) {
      // Forward and back.
      play.seek(play.duration * Math.abs(Math.sin(k)));
      const { h, nx } = play.grid;
      h.forEach((z, c) => {
        if (z === seen[c]) return;
        const [i, j] = [c % nx, Math.floor(c / nx)];
        expect(box && i >= box.i0 && i <= box.i1 && j >= box.j0 && j <= box.j1).toBe(true);
      });
      seen = h.slice();
    }
  });

  it('finds rapids that go through wood', () => {
    expect(make('G21', 'G0 Z5', 'X10 Y10', 'Z-2', 'G1 X20 F600', 'G0 X30', 'Z5').hits.map((h) => h.line)).toEqual([4, 6]);
    expect(make(...SLOT).hits).toEqual([]);
    // Back along a slot that is already cut is not a hit.
    expect(make(...SLOT.slice(0, 6), 'G0 X10', 'Z5').hits).toEqual([]);
  });

  it('plays several files one after another, each with its own bit', () => {
    const wide = { ...BIT, name: '10 mm', diameter: 10 };
    const play = new Playback(block(), [file(SLOT.join('\n')), file(SLOT.join('\n'), wide, 'b.tap')]);
    expect(play.parts.map((p) => p.bit)).toEqual(['6 mm', '10 mm']);
    play.seek(play.duration * 0.25);
    expect(play.now()).toMatchObject({ file: 0, bit: 0, part: 0 });
    play.seek(play.duration * 0.75);
    expect(play.now()).toMatchObject({ file: 1, bit: 1, part: 1 });
    play.seek(play.duration);
    expect(heightAt(play.grid, 20, 14)).toBe(-2);
  });

  it('refuses when there is nothing to play', () => {
    expect(() => make('G21')).toThrow('Nothing to simulate');
  });
});

describe('playing the coaster', () => {
  let doc = run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN) });
  doc = run(doc, { type: 'acceptToolpaths', toolpaths: planCam(doc).proposals.map((p) => p.spec) });
  const plan = planCam(doc);
  const st = plan.stock as StockBox;
  const job = postJob(doc, plan, 'test');
  if (typeof job === 'string') throw new Error(job);
  const files = simFiles(job).map((f) => {
    const motion = readGcode(f.text, 'mm', f.name);
    return { name: f.name, motion, bits: motion.tools.map(() => f.bit) };
  });
  // In the G-code's own coordinates: zero at the centre and the top.
  const grid = () => createGrid({ minX: -2.5 * IN, minY: -2.5 * IN, maxX: 2.5 * IN, maxY: 2.5 * IN }, -0.5 * IN, 0, 0.5);
  const play = new Playback(grid(), files);

  it('reads its own files completely', () => {
    for (const f of files) {
      expect(f.motion.problems).toEqual([]);
      expect(f.motion.units).toBe('in');
      expect(f.motion.tools.map((t) => [t.number, t.hint.type, t.hint.diameter])).toEqual([[1, 'flat', 6.35]]);
    }
  });

  it('knows its toolpaths and time', () => {
    expect(play.parts.map((p) => p.name)).toEqual(plan.rows.map((r) => r.spec.name));
    const planned = plan.rows.reduce((s, r) => s + r.seconds, 0);
    expect(Math.abs(play.duration - planned)).toBeLessThan(0.03 * planned);
    for (const p of play.parts) {
      play.seek(p.start + 0.01);
      expect(play.parts[play.now().part]!.name).toBe(p.name);
    }
  });

  it('never moves fast through wood', () => {
    expect(play.hits).toEqual([]);
  });

  it('agrees with the job checker, which reads the G-code with a different reader', () => {
    play.seek(play.duration);
    const g = createGrid(st, st.bottom, st.top, 0.5);
    simulate(g, simPrograms(job), st.zero);
    let off = 0;
    g.h.forEach((z, c) => Math.abs(z - st.zero.z - play.grid.h[c]!) > 1e-3 && off++);
    // The two turn arcs into lines differently: a few cells on the very edge of a cut.
    expect(off / g.h.length).toBeLessThan(0.0005);
  });

  it('shows the same wood however a moment is reached', () => {
    const straight = new Playback(grid(), files);
    const wood = new Map<number, Float32Array>();
    for (let k = 1; k <= 20; k++) {
      straight.seek((k / 20) * straight.duration);
      wood.set(k, straight.grid.h.slice());
    }
    for (const k of [20, 3, 17, 4, 1, 12, 11, 19, 2]) {
      play.seek((k / 20) * play.duration);
      expect(play.grid.h).toEqual(wood.get(k));
    }
  });
});

describe('estimating the board', () => {
  const guess = (text: string, bit = BIT) => guessStock(cutExtent([file(text, bit)])!);

  it('finds a corner zero, a centre zero, and zero on the spoilboard', () => {
    expect(guess('G21\nG0 X13 Y13 Z5\nG1 Z-8 F100\nX87\nY47')).toMatchObject({ width: 100, length: 60, thickness: 8, zeroX: 0, zeroY: 0, zZero: 'top' });
    expect(guess('G21\nG0 X-47 Y-27 Z5\nG1 Z-8 F100\nX47\nY27')).toMatchObject({ width: 100, length: 60, zeroX: 50, zeroY: 30, zZero: 'top' });
    expect(guess('G21\nG0 X13 Y13 Z25\nG1 Z18 F100\nX87\nZ0')).toMatchObject({ thickness: 18, zZero: 'bottom' });
  });

  it('always holds everything the file cuts', () => {
    for (const f of ['vcarve-style.tap', 'fusion-style.tap']) {
      const e = cutExtent([file(readFileSync(`src/cam/samples/${f}`, 'utf8'))])!;
      const s = stockSides(guessStock(e));
      expect(s.minX <= e.min[0] + 1e-9 && s.maxX >= e.max[0] - 1e-9 && s.minY <= e.min[1] + 1e-9 && s.maxY >= e.max[1] - 1e-9 && s.bottom <= e.min[2] + 1e-9).toBe(true);
    }
  });
});
