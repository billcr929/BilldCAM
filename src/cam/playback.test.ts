import { describe, expect, it } from 'vitest';
import { postJob, simPrograms } from './export';
import { planCam } from './plan';
import { Playback, type CellBox } from './playback';
import { createGrid, simulate, type SimProgram } from './sim';
import type { StockBox } from './stock';
import { IN, centredStock, coasterWayA, run } from './testJobs';

const ZERO = { x: 0, y: 0, z: 0 };
const block = () => createGrid({ minX: 0, minY: 0, maxX: 40, maxY: 20 }, -10, 0, 0.5);
const program = (lines: string[], operations?: SimProgram['operations']): SimProgram => ({ gcode: lines.join('\n'), toolRadius: 3, ...(operations ? { operations } : {}) });
const make = (programs: SimProgram[]) => {
  const p = Playback.create(block(), programs, ZERO);
  if (typeof p === 'string') throw new Error(p);
  return p;
};

/** Down at x 10, 20 mm across at 600 mm/min (2 s), and up. */
const SLOT = ['G21', 'G0 Z5', 'X10 Y10', 'Z1', 'G1 Z-2 F180', 'X30 F600', 'G0 Z5'];

describe('playback', () => {
  it('starts with uncut wood and ends with what simulate leaves', () => {
    const play = make([program(SLOT)]);
    expect(play.time).toBe(0);
    expect(play.grid.h.every((z) => z === 0)).toBe(true);
    play.seek(play.duration);
    const g = block();
    simulate(g, [program(SLOT)], ZERO);
    expect(play.grid.h).toEqual(g.h);
  });

  it('takes as long as the feed rates say, with the bit where it should be', () => {
    const play = make([program(SLOT)]);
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
    const play = make([program(SLOT)]);
    play.seek(play.duration - (7 / 5000) * 60 - 1);
    const at = (x: number) => play.grid.h[20 * play.grid.nx + Math.floor(x / 0.5)]!;
    expect(at(20)).toBe(-2);
    expect(at(22.5)).toBe(-2);
    expect(at(23.5)).toBe(0);
  });

  it('reports every cell that changed', () => {
    const play = make([program(SLOT)]);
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
    const bad = make([program(['G21', 'G0 Z5', 'X10 Y10', 'Z-2', 'G1 X20 F600', 'G0 X30', 'Z5'])]);
    expect(bad.hits.map((h) => h.line)).toEqual([4, 6]);
    expect(make([program(SLOT)]).hits).toEqual([]);
    // Back along a slot that is already cut is not a hit.
    expect(make([program([...SLOT.slice(0, 6), 'G0 X10', 'Z5'])]).hits).toEqual([]);
  });

  it('refuses G-code it cannot read', () => {
    expect(Playback.create(block(), [program(['G21', 'G91', 'G0 X5'])], ZERO)).toMatch(/could not be read/);
    expect(Playback.create(block(), [program(['G21'])], ZERO)).toBe('Nothing to simulate');
  });
});

describe('playing the coaster', () => {
  let doc = run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN) });
  doc = run(doc, { type: 'acceptToolpaths', toolpaths: planCam(doc).proposals.map((p) => p.spec) });
  const plan = planCam(doc);
  const stock = plan.stock as StockBox;
  const job = postJob(doc, plan, 'test');
  if (typeof job === 'string') throw new Error(job);
  const programs = simPrograms(job);
  const grid = () => createGrid(stock, stock.bottom, stock.top, 0.5);
  const play = Playback.create(grid(), programs, stock.zero) as Playback;

  it('knows its toolpaths, bits and time', () => {
    expect(play.parts.map((p) => p.name)).toEqual(plan.rows.map((r) => r.spec.name));
    expect(play.parts[0]!.start).toBe(0);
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

  it('shows the same wood however a moment is reached', () => {
    // Jumping about against playing straight through.
    const straight = Playback.create(grid(), programs, stock.zero) as Playback;
    const wood = new Map<number, Float32Array>();
    for (let k = 1; k <= 20; k++) {
      straight.seek((k / 20) * straight.duration);
      wood.set(k, straight.grid.h.slice());
    }
    for (const k of [20, 3, 17, 4, 1, 12, 11, 19, 2]) {
      play.seek((k / 20) * play.duration);
      expect(play.grid.h).toEqual(wood.get(k));
    }
    const whole = grid();
    simulate(whole, programs, stock.zero);
    expect(wood.get(20)).toEqual(whole.h);
  });
});
