import { describe, expect, it } from 'vitest';
import type { Paths64 } from 'clipper2-ts';
import { rectPaths } from './clip';
import { arcCentre, fitArcs, type ArcMove } from './arcs';
import { MoveList, moveSeconds, type Move } from './moves';
import { pocket, type CutParams } from './pocket';
import { profile } from './profile';
import type { Ramp } from './ramp';
import { writeProgram, type PostJob } from './post';
import { createGrid, cutLine, simulate, type SimGrid } from './sim';
import { parseGcodeMotion } from './purecut/gcodeMotionParser';
import { HARD_MAPLE } from './testJobs';

const TOP = 12;
const SAFE = 17;
const R = 3;
const BOX = { minX: -40, minY: -40, maxX: 40, maxY: 40 };
const params = (ramp: Ramp | null, over: Partial<CutParams> = {}): CutParams => ({ r: R, stepover: 2.4, stepdown: 3, climb: true, ramp, ...over });

const circle = (r: number, cx = 0, cy = 0): Paths64 => [
  Array.from({ length: 180 }, (_, i) => ({ x: Math.round(1000 * (cx + r * Math.cos((i * Math.PI) / 90))), y: Math.round(1000 * (cy + r * Math.sin((i * Math.PI) / 90))) })),
];
const slot = rectPaths(-20, -3.4, 20, 3.4);
const ell: Paths64 = [[[-30, -20], [30, -20], [30, 0], [0, 0], [0, 20], [-30, 20]].map(([x, y]) => ({ x: x! * 1000, y: y! * 1000 }))];

function run(cut: (out: MoveList) => string | null): Move[] {
  const out = new MoveList(SAFE);
  expect(cut(out)).toBeNull();
  return out.moves;
}

/** Cut the moves into a block, looking at the wood under the bit before each one. */
function cutBlock(moves: readonly Move[], cell = 0.5) {
  const g = createGrid(BOX, 0, TOP, cell);
  /** Deepest straight plunge into standing wood, and most wood taken in one bite, mm. */
  let plunged = 0;
  let bite = 0;
  for (let i = 1; i < moves.length; i++) {
    const a = moves[i - 1]!;
    const b = moves[i]!;
    const before = Float32Array.from(g.h);
    cutLine(g, [a.x, a.y, a.z], [b.x, b.y, b.z], R);
    let most = 0;
    for (let k = 0; k < before.length; k++) most = Math.max(most, before[k]! - g.h[k]!);
    if (b.kind === 'plunge') plunged = Math.max(plunged, most);
    if (b.kind === 'rapid') expect(most).toBe(0);
    bite = Math.max(bite, most);
  }
  return { g, plunged, bite };
}

const sameCut = (a: SimGrid, b: SimGrid) => {
  let worst = 0;
  for (let k = 0; k < a.h.length; k++) worst = Math.max(worst, Math.abs(a.h[k]! - b.h[k]!));
  return worst;
};

const slopes = (moves: readonly Move[]) =>
  moves.flatMap((b, i) => {
    if (i === 0 || b.kind !== 'ramp') return [];
    const a = moves[i - 1]!;
    return [(Math.atan2(a.z - b.z, Math.hypot(b.x - a.x, b.y - a.y)) * 180) / Math.PI];
  });

const jobs: [string, (p: CutParams, out: MoveList) => string | null][] = [
  ['round pocket', (p, o) => pocket(circle(20), TOP, 5, p, o)],
  ['L pocket', (p, o) => pocket(ell, TOP, 5, p, o)],
  ['narrow slot', (p, o) => pocket(slot, TOP, 5, p, o)],
  ['pocket whose middle ring is tiny', (p, o) => pocket(circle(R + 2.4 * 2 + 0.3), TOP, 5, p, o)],
  ['outside profile', (p, o) => profile(ell, TOP, 0, 'outside', p, null, o)],
  ['inside profile', (p, o) => profile(circle(9), TOP, 0, 'inside', p, null, o)],
];

describe('ramping in', () => {
  for (const [name, cut] of jobs)
    for (const angle of [undefined, 2, 12]) {
      it(`${name}, ${angle ?? 'no'} angle: never plunges into wood, takes no more than a pass, ends with the same cut`, () => {
        const ramped = run((o) => cut(params({ angle }), o));
        const straight = run((o) => cut(params(null), o));
        const a = cutBlock(ramped);
        const b = cutBlock(straight);
        expect(b.plunged).toBeGreaterThan(2);
        expect(a.plunged).toBeLessThan(1e-3);
        expect(a.bite).toBeLessThan(3 + 1e-3);
        expect(sameCut(a.g, b.g)).toBeLessThan(1e-3);
        if (angle) expect(Math.max(...slopes(ramped))).toBeLessThan(angle + 0.01);
      });
    }

  it('uses a helix, narrower than the bit, when the middle ring is tiny', () => {
    const moves = run((o) => pocket(circle(R + 2.4 * 2 + 0.3), TOP, 9, params({}), o));
    const ramp = moves.filter((m) => m.kind === 'ramp');
    expect(ramp.length).toBeGreaterThan(10);
    for (const m of ramp) expect(Math.hypot(m.x, m.y)).toBeCloseTo(0.8 * R, 1);
  });

  it('plunges only where the bit barely fits', () => {
    const moves = run((o) => pocket(circle(R + 0.02), TOP, 9, params({ angle: 2 }), o));
    expect(moves.some((m) => m.kind === 'ramp')).toBe(false);
    expect(moves.some((m) => m.kind === 'plunge')).toBe(true);
  });

  it('keeps tabs whole while ramping past them, whatever the angle', () => {
    for (const angle of [undefined, 1, 2, 5, 20]) {
      const tabs = { count: 4, width: 6, height: 3 };
      const a = cutBlock(run((o) => profile(ell, TOP, 0, 'outside', params({ angle }), tabs, o)), 0.25);
      const b = cutBlock(run((o) => profile(ell, TOP, 0, 'outside', params(null), tabs, o)), 0.25);
      expect(sameCut(a.g, b.g)).toBeLessThan(1e-3);
      expect(a.bite).toBeLessThan(3 + 1e-3);
    }
  });

  it('is slowed so it never sinks faster than the plunge rate', () => {
    const at = (x: number, z: number, kind: Move['kind']): Move => ({ kind, x, y: 0, z });
    // 45° down at feed 1000 would sink at 707; plunge is 100, so it takes 10 mm / 100.
    expect(moveSeconds([at(0, 10, 'rapid'), at(10, 0, 'ramp')], { feed: 1000, plunge: 100, rapid: 5000 })).toBeCloseTo(6, 6);
    expect(moveSeconds([at(0, 10, 'rapid'), at(100, 9, 'ramp')], { feed: 1000, plunge: 100, rapid: 5000 })).toBeCloseTo(6, 2);
  });
});

function program(moves: readonly Move[], units: 'in' | 'mm', zero = { x: 0, y: 0, z: TOP }): string {
  const tool = { ...HARD_MAPLE.tools[0]!, diameter: 2 * R };
  const cut = { rpm: 18000, feed: 1500, plunge: 300, stepdown: 3, stepover: 0.4 };
  const job: PostJob = { programName: 't', units, zero, safe: SAFE, operations: [{ name: 't', tool, cut, moves }] };
  return writeProgram(job);
}

describe('arcs', () => {
  it('turns a circle of short lines into two half turns on the true circle', () => {
    const pts = Array.from({ length: 121 }, (_, i): Move => ({ kind: 'cut', x: 50 * Math.cos((i * Math.PI) / 60), y: 50 * Math.sin((i * Math.PI) / 60), z: 0 }));
    const fine = Array.from({ length: 721 }, (_, i): Move => ({ kind: 'cut', x: 50 * Math.cos((i * Math.PI) / 360), y: 50 * Math.sin((i * Math.PI) / 360), z: 0 }));
    // Coarse pieces bulge too far from the circle: that is a polygon, not a curve.
    expect(fitArcs(pts)).toHaveLength(121);
    const arcs = fitArcs(fine).slice(1) as ArcMove[];
    expect(arcs.length).toBeLessThanOrEqual(3);
    for (const a of arcs) {
      expect(a.arc.r).toBeCloseTo(50, 3);
      expect(a.arc.cw).toBe(false);
    }
  });

  it('leaves corners, straight lines and other kinds of move alone', () => {
    const m = (x: number, y: number, z = 0, kind: Move['kind'] = 'cut'): Move => ({ kind, x, y, z });
    const square = [m(0, 0), m(10, 0), m(10, 10), m(0, 10), m(0, 0)];
    expect(fitArcs(square)).toEqual(square);
    const line = Array.from({ length: 9 }, (_, i) => m(i, i));
    expect(fitArcs(line)).toEqual(line);
    const rapid = Array.from({ length: 40 }, (_, i) => m(5 * Math.cos(i / 50), 5 * Math.sin(i / 50), 0, 'rapid'));
    expect(fitArcs(rapid)).toEqual(rapid);
    expect(fitArcs([])).toEqual([]);
    // A curve that doesn't go down evenly is not a helix.
    const wavy = Array.from({ length: 40 }, (_, i) => m(5 * Math.cos(i / 50), 5 * Math.sin(i / 50), Math.sin(i)));
    expect(fitArcs(wavy)).toEqual(wavy);
  });

  it('puts the centre on the correct side for both directions', () => {
    expect(arcCentre(1, 0, 0, 1, { r: 1, cw: false })!.x).toBeCloseTo(0, 9);
    expect(arcCentre(1, 0, 0, 1, { r: 1, cw: true })!.x).toBeCloseTo(1, 9);
  });

  for (const units of ['in', 'mm'] as const)
    it(`every arc written in ${units} ends as far from its centre as it starts, within Mach3's limit`, () => {
      let arcs = 0;
      let most = 0;
      for (const [, cut] of jobs)
        for (const k of [0, 1, 2]) {
          const moves = run((o) => cut(params({}), o));
          const parsed = parseGcodeMotion(program(moves, units, { x: 0.0137 * k, y: -0.0071 * k, z: TOP }));
          expect(parsed.status).toBe('verified');
          for (const m of parsed.moves) {
            if (m.kind !== 'arc') continue;
            arcs++;
            const d = (q: { x: number; y: number }) => Math.hypot(q.x - m.center.x, q.y - m.center.y);
            most = Math.max(most, Math.abs(d(m.from) - d(m.to)));
          }
        }
      expect(arcs).toBeGreaterThan(100);
      expect(most).toBeLessThan(units === 'in' ? 0.0002 : 0.002);
    });

  it('cuts the same as the short lines did, checked by reading the G-code back', () => {
    for (const [name, cut] of jobs) {
      const moves = run((o) => cut(params({}), o));
      const text = program(moves, 'mm');
      // The narrow slot's ring is a rectangle: nothing round in it.
      if (name === 'narrow slot') expect(text).not.toMatch(/\bG[23] /);
      else expect(text, name).toMatch(/\bG[23] /);
      const g = createGrid(BOX, 0, TOP, 0.25);
      expect(simulate(g, [{ gcode: text, toolRadius: R }], { x: 0, y: 0, z: TOP })).toHaveProperty('moves');
      const lines = createGrid(BOX, 0, TOP, 0.25);
      const lo = createGrid(BOX, 0, TOP, 0.25);
      for (let i = 1; i < moves.length; i++) {
        const a = moves[i - 1]!;
        const b = moves[i]!;
        cutLine(lines, [a.x, a.y, a.z], [b.x, b.y, b.z], R + 0.02);
        cutLine(lo, [a.x, a.y, a.z], [b.x, b.y, b.z], R - 0.02);
      }
      // Between a bit 0.02 mm bigger and one 0.02 mm smaller everywhere.
      let worst = 0;
      for (let k = 0; k < g.h.length; k++) worst = Math.max(worst, lines.h[k]! - g.h[k]!, g.h[k]! - lo.h[k]!);
      expect(worst, name).toBeLessThan(0.01);
    }
  });

  it('says the arc centres are measured from the arc start', () => {
    expect(program(run((o) => pocket(circle(20), TOP, 9, params({}), o)), 'in')).toMatch(/^N\d+ G91\.1$/m);
  });
});
