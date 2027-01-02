import { describe, expect, it } from 'vitest';
import { FillRule, union, type Path64 } from 'clipper2-ts';
import type { Vec } from '../core/geometry';
import { areaOf, convexDiff, convexPieces } from './convex';
import { checkInput, checkLayout, nest, type NestInput, type NestPart } from './engine';

const IN = 25.4;
const rect = (w: number, h: number): Vec[] => [[0, 0], [w, 0], [w, h], [0, h]];
const part = (outline: Vec[], qty = 1): NestPart => ({ outline: [outline], qty });
const job = (parts: NestPart[], over: Partial<NestInput> = {}): NestInput => ({ parts, fixed: [], width: 96 * IN, length: 48 * IN, gap: 0.375 * IN, edge: 0.5 * IN, angles: [0, 90, 180, 270], ...over });
const circle = (r: number, n = 200): Vec[] => Array.from({ length: n }, (_, i) => [r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n)]);
/** A wobbly closed outline, never crossing itself. */
const blob = (rnd: () => number, size: number): Vec[] => {
  const n = 5 + Math.floor(rnd() * 30);
  return Array.from({ length: n }, (_, i) => {
    const r = size * (0.35 + 0.65 * rnd());
    return [r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n)];
  });
};
const lcg = (s: number) => () => (s = (s * 48271) % 2147483647) / 2147483647;
const passes = (n: number) => () => n-- <= 0;

describe('convex pieces', () => {
  it('cover exactly the outline, and every piece is convex', () => {
    const rnd = lcg(7);
    for (let k = 0; k < 200; k++) {
      const p: Path64 = blob(rnd, 100000).map(([x, y]) => ({ x: Math.round(x), y: Math.round(y) }));
      const cut = convexPieces(p);
      const sum = cut.reduce((s, q) => s + areaOf(q), 0);
      const joined = union(cut, FillRule.NonZero).reduce((s, q) => s + areaOf(q), 0);
      expect(sum / areaOf(p)).toBeCloseTo(1, 5);
      expect(joined / areaOf(p)).toBeCloseTo(1, 4);
      for (const q of cut)
        q.forEach((a, i) => {
          const b = q[(i + 1) % q.length]!;
          const c = q[(i + 2) % q.length]!;
          expect((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)).toBeGreaterThan(0);
        });
    }
  });

  it('work out where two squares overlap', () => {
    const sq = (s: number) => [{ x: 0, y: 0 }, { x: s, y: 0 }, { x: s, y: s }, { x: 0, y: s }];
    const d = convexDiff(sq(10), sq(4));
    expect(areaOf(d)).toBe(14 * 14);
    expect(Math.min(...d.map((q) => q.x))).toBe(-4);
    expect(Math.max(...d.map((q) => q.x))).toBe(10);
  });
});

describe('nest', () => {
  it('fills a sheet exactly: 32 cabinet sides that only just fit', () => {
    // 11.5 x 11.5 with a 0.375 gap and edges that leave no spare: 8 across, 4 up.
    const n = job([part(rect(11.5 * IN, 11.5 * IN), 32)], { width: (8 * 11.5 + 7 * 0.375 + 1) * IN, length: (4 * 11.5 + 3 * 0.375 + 1) * IN });
    const r = nest(n, passes(200));
    expect(r.unplaced).toEqual([]);
    expect(r.sheets).toBe(1);
    expect(checkLayout(n, r)).toBeNull();
  });

  it('starts another sheet when one is full', () => {
    const n = job([part(rect(30 * IN, 20 * IN), 13)]);
    const r = nest(n, passes(200));
    // Six 30 x 20 fit on a 4 x 8 sheet, so 13 need three.
    expect(r.sheets).toBe(3);
    expect(r.placed).toHaveLength(13);
    expect(checkLayout(n, r)).toBeNull();
  });

  it('uses the space inside an L: two make a block', () => {
    const L: Vec[] = [[0, 0], [20, 0], [20, 5], [5, 5], [5, 20], [0, 20]].map(([x, y]) => [x! * IN, y! * IN]);
    // Boxed in, two would need 40". Hooked together they fit in 27".
    const n = job([part(L, 2)], { width: 27 * IN, length: 27 * IN });
    const r = nest(n, passes(3000));
    expect(r.sheets).toBe(1);
    expect(checkLayout(n, r)).toBeNull();
  });

  it('turns parts only as allowed', () => {
    const tall = part(rect(10 * IN, 40 * IN), 4);
    const only = (angles: number[]) => nest(job([tall], { width: 48 * IN, length: 24 * IN, angles }), passes(100));
    expect(only([0, 180]).unplaced).toEqual([{ part: 0, count: 4 }]);
    const r = only([0, 90]);
    expect(r.unplaced).toEqual([]);
    expect(r.placed.every((p) => p.angle === 90)).toBe(true);
  });

  it('says which parts are too big, and still nests the rest', () => {
    const n = job([part(rect(100 * IN, 60 * IN), 2), part(rect(5 * IN, 5 * IN), 3)]);
    const r = nest(n, passes(50));
    expect(r.unplaced).toEqual([{ part: 0, count: 2 }]);
    expect(r.placed).toHaveLength(3);
  });

  it('goes around parts that stay put', () => {
    const n = job([part(rect(20 * IN, 20 * IN), 4)], { fixed: [{ sheet: 0, outline: [rect(40 * IN, 40 * IN).map(([x, y]) => [x + 10 * IN, y + 4 * IN])] }] });
    const r = nest(n, passes(100));
    expect(checkLayout(n, r)).toBeNull();
    expect(r.unplaced).toEqual([]);
  });

  it('keeps the gap on random shapes, at any turn', () => {
    const rnd = lcg(99);
    for (let k = 0; k < 25; k++) {
      const parts = Array.from({ length: 2 + Math.floor(rnd() * 5) }, () => (rnd() < 0.3 ? part(circle(20 + 80 * rnd()), 1 + Math.floor(rnd() * 4)) : part(blob(rnd, 40 + 200 * rnd()), 1 + Math.floor(rnd() * 3))));
      const n = job(parts, { width: 1000, length: 600, gap: rnd() * 12, edge: rnd() * 12, angles: rnd() < 0.5 ? [0, 90, 180, 270] : Array.from({ length: 24 }, (_, i) => i * 15) });
      const r = nest(n, passes(60));
      expect(checkLayout(n, r), `job ${k}`).toBeNull();
      expect(r.unplaced).toEqual([]);
      expect(r.placed).toHaveLength(parts.reduce((s, p) => s + p.qty, 0));
    }
  });

  it('gives the same layout for the same search', () => {
    const n = job([part(blob(lcg(3), 200), 5), part(rect(300, 80), 6)]);
    expect(nest(n, passes(150))).toEqual(nest(n, passes(150)));
  });

  it('refuses settings that make no sense', () => {
    expect(checkInput(job([]))).toBe('No parts');
    expect(checkInput(job([part(rect(1, 1))], { width: 0 }))).toBe('Enter the sheet size');
    expect(checkInput(job([part(rect(1, 1))], { edge: 700 }))).toBe('The edge margin leaves no room');
  });
});

describe('checkLayout', () => {
  it('catches overlaps and parts off the sheet', () => {
    const n = job([part(rect(100, 100), 2)]);
    const at = (copy: number, x: number) => ({ part: 0, copy, sheet: 0, angle: 0, x, y: 50 });
    const r = (a: number, b: number) => ({ placed: [at(0, a), at(1, b)], unplaced: [], sheets: 1, used: 0 });
    expect(checkLayout(n, r(50, 200))).toBeNull();
    expect(checkLayout(n, r(50, 155))).toBe('Two parts are too close');
    expect(checkLayout(n, r(5, 200))).toBe('A part is off the sheet');
  });
});
