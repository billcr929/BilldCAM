import type { Paths64 } from 'clipper2-ts';
import { describe, expect, it } from 'vitest';
import { SCALE } from './clip';
import { Outline } from './medial';
import { simPrograms } from './export';
import type { Move } from './moves';
import type { CutParams } from './pocket';
import { createGrid, cutLine, cutLineV, heightAt, simulate, type SimGrid } from './sim';
import { SAFE, TOP, flatMill, program, vbit } from './testCuts';
import { SHAPES, box, scribble, star } from './testShapes';
import { vcarve, wallSlope, type VCarveJob, type VCut } from './vcarve';

const V60: VCut = { bit: { angle: 60, diameter: 30 }, stepdown: 3, stepover: 0.4, climb: true };
const MILL: CutParams = { r: 1.5875, stepover: 1.2, stepdown: 2, climb: true };
/** What fitting arcs in the G-code may add in depth, mm: up to 0.006 mm sideways, on a 60° bit's wall. */
const ARC = 0.011;

function carved(region: Paths64, over: Partial<VCarveJob> = {}, cell = 0.17) {
  const job: VCarveJob = { region, top: TOP, flatDepth: null, cut: V60, clearing: null, safe: SAFE, ...over };
  const res = vcarve(job);
  if (typeof res === 'string') throw new Error(res);
  const xs = region.flat().map((p) => p.x / SCALE);
  const ys = region.flat().map((p) => p.y / SCALE);
  const grid = createGrid({ minX: Math.min(...xs) - 2, minY: Math.min(...ys) - 2, maxX: Math.max(...xs) + 2, maxY: Math.max(...ys) + 2 }, -100, TOP, cell);
  const ran = simulate(grid, [...program(res.clear, flatMill(job.clearing?.r ?? 1)), ...program(res.carve, vbit(job.cut.bit.angle, job.cut.bit.diameter))], { x: 0, y: 0, z: TOP });
  if (typeof ran === 'string') throw new Error(ran);
  return { res, grid, job };
}

/** How far the cut surface is below (gouged) and above (left) the perfect carve, at worst. */
function compare(grid: SimGrid, job: VCarveJob): { gouged: number; left: number } {
  const o = new Outline(job.region);
  const slope = wallSlope(job.cut.bit.angle);
  let gouged = 0;
  let left = 0;
  for (let j = 0; j < grid.ny; j++)
    for (let i = 0; i < grid.nx; i++) {
      const [x, y] = [grid.x0 + i * grid.cell, grid.y0 + j * grid.cell];
      const want = TOP - (o.inside(x, y) ? Math.min(job.flatDepth ?? Infinity, o.distance(x, y) / slope) : 0);
      const got = grid.h[j * grid.nx + i]!;
      gouged = Math.max(gouged, want - got);
      left = Math.max(left, got - want);
    }
  return { gouged, left };
}

/** Rapid moves never touch wood: across only at safe height, down only to above what is still standing under the bit. */
function checkRapids(moves: readonly Move[], region: Paths64, bit: { r: number; angle?: number }) {
  const xs = region.flat().map((p) => p.x / SCALE);
  const ys = region.flat().map((p) => p.y / SCALE);
  const cell = 0.25;
  const g = createGrid({ minX: Math.min(...xs) - 1, minY: Math.min(...ys) - 1, maxX: Math.max(...xs) + 1, maxY: Math.max(...ys) + 1 }, -100, TOP, cell);
  let prev: Move | null = null;
  let hits = 0;
  for (const m of moves) {
    if (m.kind === 'rapid') {
      if (prev && (Math.abs(prev.x - m.x) > 1e-9 || Math.abs(prev.y - m.y) > 1e-9)) expect(Math.min(prev.z, m.z)).toBe(SAFE);
      if (m.z <= TOP) {
        for (let j = 0; j < g.ny; j++)
          for (let i = 0; i < g.nx; i++) {
            const d = Math.hypot(g.x0 + i * cell - m.x, g.y0 + j * cell - m.y);
            const under = m.z + (bit.angle ? d / wallSlope(bit.angle) : 0);
            if (d < bit.r - 0.01 && g.h[j * g.nx + i]! > under) hits++;
          }
      }
    } else if (prev) {
      const [a, b] = [[prev.x, prev.y, prev.z] as const, [m.x, m.y, m.z] as const];
      if (bit.angle) cutLineV(g, a, b, bit.r, bit.angle);
      else cutLine(g, a, b, bit.r);
    }
    prev = m;
  }
  expect(hits).toBe(0);
}

describe('V-carve to full depth', () => {
  it.each(SHAPES)('%s matches the perfect carve to 0.02 mm', (_, region) => {
    const { res, grid, job } = carved(region);
    const { gouged, left } = compare(grid, job);
    expect(gouged).toBeLessThan(0.01 + ARC);
    expect(left).toBeLessThan(0.025);
    checkRapids(res.carve, region, { r: 15, angle: 60 });
  });

  it.each([30, 90, 120])('with a %i° bit', (angle) => {
    const { grid, job } = carved(star(5, 20, 8), { cut: { ...V60, bit: { angle, diameter: 60 } } });
    const { gouged, left } = compare(grid, job);
    expect(gouged).toBeLessThan(0.02);
    expect(left).toBeLessThan(0.03);
  });

  it('is as deep as half the width needs', () => {
    const { res } = carved(box(0, 0, 60, 4));
    expect(res.bottom).toBeCloseTo(TOP - 2 / Math.tan(Math.PI / 6), 3);
  });
});

describe('V-carve with a flat floor', () => {
  // A V-bit's tip is a point, so its floor has ridges half a stepover wide.
  const ridge = 0.2 / wallSlope(60);

  it.each(SHAPES)('%s, V-bit alone', (_, region) => {
    const { grid, job, res } = carved(region, { flatDepth: 2.5 });
    const { gouged, left } = compare(grid, job);
    expect(gouged).toBeLessThan(0.015 + ARC);
    expect(left).toBeLessThan(ridge + 0.02);
    checkRapids(res.carve, region, { r: 15, angle: 60 });
  });

  it.each(SHAPES)('%s, cleared by an end mill first', (_, region) => {
    const { grid, job, res } = carved(region, { flatDepth: 2.5, clearing: MILL });
    const { gouged, left } = compare(grid, job);
    expect(gouged).toBeLessThan(0.015 + ARC);
    expect(left).toBeLessThan(ridge + 0.02);
    checkRapids(res.clear, region, { r: MILL.r });
  });

  it('the end mill saves the V-bit most of the floor', () => {
    const len = (moves: readonly Move[]) => moves.reduce((s, m, i) => (i && m.kind !== 'rapid' ? s + Math.hypot(m.x - moves[i - 1]!.x, m.y - moves[i - 1]!.y) : s), 0);
    const region = box(0, 0, 60, 40);
    expect(len(carved(region, { flatDepth: 2.5, clearing: MILL }).res.carve)).toBeLessThan(0.15 * len(carved(region, { flatDepth: 2.5 }).res.carve));
  });
});

describe('passes', () => {
  it.each([
    ['V-bit alone', null],
    ['after an end mill', MILL],
  ] as const)('the tip never has more than one pass depth of material over it, %s', (_, clearing) => {
    const stepdown = 1.5;
    const res = vcarve({ region: star(5, 20, 8), top: TOP, flatDepth: 6, cut: { ...V60, stepdown }, clearing, safe: SAFE });
    if (typeof res === 'string') throw new Error(res);
    const cell = 0.1;
    const grid = createGrid({ minX: -22, minY: -22, maxX: 22, maxY: 22 }, -100, TOP, cell);
    // The grid reads heights up to 0.7 of a cell away from the tip, on walls this steep.
    const tol = (0.71 * cell) / wallSlope(60) + 0.01;
    let at: Move | null = null;
    let worst = 0;
    for (const m of res.carve) {
      if (at && m.kind !== 'rapid') {
        const n = Math.ceil(Math.hypot(m.x - at.x, m.y - at.y) / 0.5) + 1;
        for (let i = 0; i <= n; i++) {
          const [x, y, z] = [at.x + ((m.x - at.x) * i) / n, at.y + ((m.y - at.y) * i) / n, at.z + ((m.z - at.z) * i) / n];
          worst = Math.max(worst, heightAt(grid, x, y)! - z);
        }
        cutLineV(grid, [at.x, at.y, at.z], [m.x, m.y, m.z], 15, 60);
      }
      at = m;
    }
    expect(worst).toBeGreaterThan(1);
    expect(worst).toBeLessThan(stepdown + tol);
  });

  // Bill (12-28): only cutting runs at a feed rate.
  it.each([
    ['V-bit alone', null],
    ['after an end mill', MILL],
  ] as const)('later passes come down at rapid only to just above the stock top, then feed down, never into wood, %s', (_, clearing) => {
    const region = star(5, 20, 8);
    const res = vcarve({ region, top: TOP, flatDepth: 6, cut: { ...V60, stepdown: 1.5 }, clearing, safe: SAFE });
    if (typeof res === 'string') throw new Error(res);
    checkRapids(res.carve, region, { r: 15, angle: 60 });
    const downs = res.carve.filter((m, i) => i > 0 && m.kind === 'plunge' && res.carve[i - 1]!.kind === 'rapid').length;
    expect(downs).toBeGreaterThan(3);
    // Bill (1-2): no rapid below the stock top, even where the wood is gone.
    res.carve.forEach((m, i) => {
      if (i > 0 && m.kind === 'rapid' && m.z < res.carve[i - 1]!.z) expect(m.z).toBeGreaterThanOrEqual(TOP + 1 - 1e-6);
    });
  });
});

describe('cut direction', () => {
  // A square ring: walls outside it at 0 and 40, and round an island from 15 to 25. The floor's edge is 1 mm in.
  const region = [...box(0, 0, 40, 40), ...box(15, 15, 25, 25).map((p) => [...p].reverse())];
  const flatDepth = 1 / wallSlope(60);

  it.each([
    ['climb', true],
    ['conventional', false],
  ] as const)('%s: outer walls and islands are followed opposite ways', (_, climb) => {
    const res = vcarve({ region, top: TOP, flatDepth, cut: { ...V60, climb }, clearing: MILL, safe: SAFE });
    if (typeof res === 'string') throw new Error(res);
    /** Which way the long move along a front wall goes: 1 to the right, -1 to the left. */
    const way = (y: number) => {
      for (let i = 1; i < res.carve.length; i++) {
        const [a, b] = [res.carve[i - 1]!, res.carve[i]!];
        if (b.kind === 'cut' && Math.abs(a.y - y) < 0.01 && Math.abs(b.y - y) < 0.01 && Math.abs(b.x - a.x) > 8) return Math.sign(b.x - a.x);
      }
      return 0;
    };
    // Climb, spindle clockwise: the wall is on the right. Along the front, the outer wall is nearer the
    // user than the bit, so the bit goes right; the island is further away, so it goes left.
    expect([way(1), way(14)]).toEqual(climb ? [1, -1] : [-1, 1]);
  });
});

describe('V-carve problems it explains', () => {
  const base: VCarveJob = { region: box(0, 0, 40, 40), top: TOP, flatDepth: null, cut: V60, clearing: null, safe: SAFE };
  const small = { ...V60, bit: { angle: 60, diameter: 12.7 } };
  it.each([
    ['shape wider than the bit', { cut: small }, 'The bit is too narrow for this shape; enter a flat depth'],
    ['flat depth beyond the bit', { cut: small, flatDepth: 12 }, 'The bit is too narrow to carve this deep'],
    ['no flat depth', { flatDepth: 0 }, 'Flat depth must be more than zero'],
    ['no pass depth', { cut: { ...V60, stepdown: 0 } }, 'Pass depth must be more than zero'],
    ['no stepover', { cut: { ...V60, stepover: 0 } }, 'Stepover must be more than zero'],
    ['a flat bit', { cut: { ...V60, bit: { angle: 180, diameter: 6 } } }, 'V-bit angle must be between 0° and 180°'],
    ['an empty area', { region: [] }, 'Nothing to carve'],
  ] as const)('%s', (_, over, message) => {
    expect(vcarve({ ...base, ...(over as Partial<VCarveJob>) })).toBe(message);
  });
  it('the same wide shape works with a flat depth', () => {
    expect(typeof vcarve({ ...base, cut: small, flatDepth: 5 })).toBe('object');
  });
});

describe('random areas', () => {
  it('carve cleanly, with and without a flat floor', { timeout: 60000 }, () => {
    for (let seed = 1; seed <= 16; seed++) {
      const region = scribble(seed);
      const over: Partial<VCarveJob> = seed % 2 ? {} : { flatDepth: 3, clearing: seed % 4 ? MILL : null };
      const { grid, job } = carved(region, over, 0.23);
      const { gouged, left } = compare(grid, job);
      expect(gouged, `seed ${seed}`).toBeLessThan(0.02 + ARC);
      expect(left, `seed ${seed}`).toBeLessThan((job.flatDepth ? 0.2 / wallSlope(60) : 0) + 0.03);
    }
  });
});

describe('the simulator', () => {
  it('cuts with a cone when the job’s bit is a V-bit', () => {
    const cut = { rpm: 18000, feed: 1000, plunge: 500, stepdown: 1, stepover: 0.4 };
    const moves: Move[] = [
      { kind: 'rapid', x: 0, y: 0, z: SAFE },
      { kind: 'plunge', x: 0, y: 0, z: TOP - 4 },
      { kind: 'cut', x: 10, y: 0, z: TOP - 2 },
    ];
    const zero = { x: 0, y: 0, z: TOP };
    const programs = simPrograms({ programName: 't', units: 'mm', zero, safe: SAFE, operations: [{ name: 'v', tool: vbit(90, 12), cut, moves }] });
    const g = createGrid({ minX: -10, minY: -10, maxX: 20, maxY: 10 }, 0, TOP, 0.5);
    expect(typeof simulate(g, programs, zero)).toBe('object');
    // Compared with the cone placed at many spots along the move.
    for (let j = 0; j < g.ny; j++)
      for (let i = 0; i < g.nx; i++) {
        const [x, y] = [g.x0 + i * g.cell, g.y0 + j * g.cell];
        let want = TOP;
        for (let k = 0; k <= 2000; k++) want = Math.min(want, TOP - 4 + k / 1000 + Math.hypot(x - k / 200, y));
        expect(Math.abs(g.h[j * g.nx + i]! - want)).toBeLessThan(1e-3);
      }
  });
});
