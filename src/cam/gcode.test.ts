import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bitHint, readGcode, type GcodeMotion } from './gcode';

const IN = 25.4;
const read = (...lines: string[]) => readGcode(lines.join('\n'), 'mm');
const ends = (m: GcodeMotion) => Array.from(m.speed, (_, n) => [...m.path.slice(n * 6 + 3, n * 6 + 6)].map((v) => Math.round(v * 1e4) / 1e4 + 0));
const last = (m: GcodeMotion) => ends(m).at(-1);
const stops = (m: GcodeMotion) => m.problems.filter((p) => p.stops).map((p) => [p.line, p.message]);

describe('reading G-code', () => {
  it('follows modal moves, feeds and units', () => {
    const m = read('G21 G90', 'G0 X10 Y5 Z2', 'G1 Z-1 F100', 'X20 F600', 'Y15', 'G20', 'X1');
    expect(ends(m)).toEqual([[10, 5, 2], [10, 5, -1], [20, 5, -1], [20, 15, -1], [25.4, 15, -1]]);
    expect([...m.speed]).toEqual([-5000, 100, 600, 600, 600]);
    expect([...m.line]).toEqual([2, 3, 4, 5, 7]);
    expect(m.problems).toEqual([]);
    expect(m.units).toBe('mm');
  });

  it('uses the given units only when the file has none', () => {
    const text = 'G0 X1\nG1 Y1 F1';
    expect(last(readGcode(text, 'in'))).toEqual([IN, IN, 0]);
    expect(readGcode(text, 'in').units).toBeNull();
    expect(last(readGcode('G21\n' + text, 'in'))).toEqual([1, 1, 0]);
  });

  it('adds up relative moves', () => {
    expect(last(read('G21 G0 X10 Y10 Z5', 'G91', 'G1 X5 F100', 'X5 Z-6', 'G90', 'Y0'))).toEqual([20, 0, -1]);
    expect(stops(read('G21', 'G91', 'G0 X5'))).toEqual([[3, 'A relative move (G91) from a position the file doesn’t give']]);
  });

  it('draws arcs: centre or radius, either way round, full circles, helixes and other planes', () => {
    const start = ['G21 G91.1', 'G0 X10 Y0 Z0'];
    const box = (...l: string[]) => {
      const m = read(...start, ...l);
      expect(m.problems).toEqual([]);
      return { min: m.bounds!.min.map((v) => Math.round(v * 50) / 50 + 0), max: m.bounds!.max.map((v) => Math.round(v * 50) / 50 + 0), last: last(m) };
    };
    expect(box('G3 X0 Y10 I-10 J0 F100')).toEqual({ min: [0, 0, 0], max: [10, 10, 0], last: [0, 10, 0] });
    expect(box('G2 X0 Y10 I-10 J0 F100')).toEqual({ min: [-10, -10, 0], max: [10, 10, 0], last: [0, 10, 0] });
    expect(box('G3 X0 Y10 R10 F100')).toEqual({ min: [0, 0, 0], max: [10, 10, 0], last: [0, 10, 0] });
    expect(box('G3 X0 Y10 R-10 F100').max).toEqual([20, 20, 0]);
    expect(box('G2 X0 Y10 R10 F100').min).toEqual([0, 0, 0]);
    expect(box('G2 I-10 F100')).toEqual({ min: [-10, -10, 0], max: [10, 10, 0], last: [10, 0, 0] });
    expect(box('G3 X-10 Y0 Z-4 I-10 F100')).toEqual({ min: [-10, 0, -4], max: [10, 10, 0], last: [-10, 0, -4] });
    // G18: G3 turns from Z towards X, so from the left of the centre it goes up and over.
    expect(box('G18 G3 X20 I5 K0 F100')).toEqual({ min: [10, 0, 0], max: [20, 0, 5], last: [20, 0, 0] });
    expect(box('G18 G2 X20 I5 K0 F100')).toEqual({ min: [10, 0, -5], max: [20, 0, 0], last: [20, 0, 0] });
    expect(box('G19 G3 Y10 J5 K0 F100')).toEqual({ min: [10, 0, -5], max: [10, 10, 0], last: [10, 10, 0] });
  });

  it('reads absolute arc centres, and says so when it had to work that out', () => {
    const arc = ['G0 X10 Y0 Z0', 'G3 X5 Y5 I5 J0 F100'];
    const stated = read('G21 G90.1', ...arc);
    expect(stated.problems).toEqual([]);
    const found = read('G21', ...arc);
    expect(found.problems.map((p) => [p.stops, p.line])).toEqual([[false, 3]]);
    expect([...found.path]).toEqual([...stated.path]);
    expect(stops(read('G21 G91.1', ...arc))).toEqual([[3, 'This arc’s ends don’t fit its centre']]);
  });

  it('drills holes, going back up to the right height', () => {
    const holes = (g: string) => read('G21', 'G0 X0 Y0 Z10', g, 'X20', 'G80');
    const deep = (m: GcodeMotion) => ends(m).filter((p) => p[2] === -5).map((p) => p[0]);
    expect(deep(holes('G98 G81 X10 Y0 Z-5 R2 F100'))).toEqual([10, 20]);
    expect(last(holes('G98 G81 X10 Y0 Z-5 R2 F100'))).toEqual([20, 0, 10]);
    expect(last(holes('G99 G81 X10 Y0 Z-5 R2 F100'))).toEqual([20, 0, 2]);
    expect(deep(holes('G98 G83 X10 Y0 Z-5 R2 Q3 F100'))).toEqual([10, 20]);
    expect(stops(read('G21', 'G0 X0 Y0 Z10', 'G83 X1 Z-5 R2 F100'))).toEqual([[3, 'G83 drilling without its Q']]);
  });

  it('stops at a line it can’t follow and says which', () => {
    const at = (line: string) => {
      const m = read('G21', 'G0 X1 Y1 Z5', line, 'X50');
      expect(last(m)).toEqual([1, 1, 5]);
      return stops(m)[0];
    };
    expect(at('G41 X5 Y5')).toEqual([3, 'G41: cutter compensation, so the path depends on the machine']);
    expect(at('G92 X0')).toEqual([3, 'G92: changes the zero']);
    expect(at('G5 X1 Y1')).toEqual([3, 'G5 isn’t known']);
    expect(at('M98 P100')).toEqual([3, 'M98: subprogram']);
    expect(at('G0 X#100')).toEqual([3, 'Variables and formulas can’t be read']);
    expect(at('G0 A90')).toEqual([3, 'A axis moves can’t be shown']);
    expect(at('HELLO THERE')![1]).toMatch(/^Can’t read/);
    expect(stops(read('X5'))).toEqual([[1, 'A move before any G0 or G1']]);
  });

  it('lists what is only shown roughly, once each', () => {
    const m = read('G21', 'G1 X5 Z-1', 'X6', 'M101', 'M101', 'G53 G0 Z0', 'G55', 'G56 X7');
    expect(m.problems.map((p) => [p.line, p.stops])).toEqual([[2, false], [4, false], [6, false], [8, false]]);
  });

  it('reads nothing after the program ends', () => {
    expect(last(read('G21', 'G0 X1 Y0 Z0', 'M30', 'X99'))).toEqual([1, 0, 0]);
  });

  it('understands what comments say about bits', () => {
    const h = (c: string, n: number | null = null) => {
      const { text: _, ...rest } = bitHint(c, n, 'in') ?? {};
      return rest;
    };
    expect(h('Tool 1: 1/4" Flat End Mill')).toEqual({ type: 'flat', diameter: 6.35 });
    expect(h('1 = V-Bit {60 deg 0.5 inch}')).toEqual({ type: 'vbit', diameter: 12.7, angle: 60 });
    expect(h('T3 D=0.5 CR=0. TAPER=45DEG - ZMIN=-0.1 - CHAMFER MILL')).toEqual({ type: 'vbit', diameter: 12.7, angle: 90 });
    expect(h('T2 D=0.25 CR=0.125 - ZMIN=-0.1 - BALL END MILL')).toEqual({ type: 'ball', diameter: 6.35 });
    expect(h('2 = Ball Nose {6 mm}')).toEqual({ type: 'ball', diameter: 6 });
    // Shapes the simulator doesn't have are left for the user to decide.
    expect(h('T2 D=0.25 CR=0.03 - BULL NOSE END MILL')).toEqual({ diameter: 6.35 });
    expect(h('2 = Tapered Ball Nose {5.4 deg 0.0625 inch}').type).toBeUndefined();
    expect(bitHint('Tool 1: End Mill', 2, 'in')).toBeNull();
    expect(bitHint('Profile 1', null, 'in')).toBeNull();
  });
});

describe('files laid out like other programs write them', () => {
  const sample = (f: string) => readGcode(readFileSync(`src/cam/samples/${f}`, 'utf8'), 'in', 'file');

  it('VCarve', () => {
    const m = sample('vcarve-style.tap');
    expect(m.problems).toEqual([]);
    expect(m.units).toBe('in');
    expect(m.tools.map((t) => [t.number, t.hint.type, t.hint.diameter, t.hint.angle])).toEqual([[1, 'vbit', 12.7, 60], [2, 'flat', 6.35, undefined]]);
    expect(m.parts.map((p) => p.name)).toEqual(['V-Carve 1', 'Profile 1']);
    expect(m.bounds!.min[2]).toBeCloseTo(-0.25 * IN, 6);
  });

  it('Fusion', () => {
    const m = sample('fusion-style.tap');
    expect(m.problems.map((p) => [p.text, p.stops])).toEqual([['N20 G28 G91 Z0.', false], ['N155 G28 G91 X0. Y0.', false]]);
    expect(m.tools.map((t) => [t.number, t.hint.type, t.hint.diameter, t.hint.angle])).toEqual([[1, 'flat', 6.35, undefined], [3, 'vbit', 12.7, 90]]);
    expect(m.parts.map((p) => p.name)).toEqual(['2D CONTOUR1', '2D CHAMFER1']);
    expect(m.bounds!.min.map((v) => Math.round(v * 100) / 100)).toEqual([10, -15, -2]);
  });
});
