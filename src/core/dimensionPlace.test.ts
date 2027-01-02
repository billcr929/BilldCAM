import { describe, expect, it } from 'vitest';
import { layoutDimension, dimensionText, formatAngle } from '../views/dimensionLayout';
import { applyCommand, type Command } from './commands';
import { fits, measure } from './constraints';
import { canPick, dimensionFor, dimensionShape, labelAt, refAt } from './dimensionPlace';
import { sketchCorners } from './fillets';
import { createDocument, type BilldDocument } from './model';
import { resizeCommand } from './shapeSize';
import { loadSolver } from './solver';

await loadSolver();

const run = (doc: BilldDocument, ...cmds: Command[]): BilldDocument =>
  cmds.reduce((d, cmd) => {
    const r = applyCommand(d, cmd);
    if (!r.ok) throw new Error(`${cmd.type}: ${r.error}`);
    return r.doc;
  }, doc);

// P2 (0,0), P3 (30,0), P4 (30,40), P5 (100,100) a circle's centre; C6 level line, C7 upright line, C8 circle, C9 the slanted line P2-P4.
const doc = run(createDocument('mm'), {
  type: 'addCurves',
  points: [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 40 }, { x: 100, y: 100 }],
  curves: [{ kind: 'line', a: 0, b: 1 }, { kind: 'line', a: 1, b: 2 }, { kind: 'circle', center: 3, r: 10 }, { kind: 'line', a: 0, b: 2 }],
});
const { sketch } = doc;

describe('which dimension the picks mean', () => {
  it('one pick', () => {
    expect(dimensionFor(sketch, ['C6'], [15, -10])).toEqual({ kind: 'distance', refs: ['C6'] });
    expect(dimensionFor(sketch, ['C8'], [120, 120])).toEqual({ kind: 'diameter', refs: ['C8'] });
    expect(dimensionFor(sketch, ['P2'], [5, 5])).toBeNull();
    expect(dimensionFor(sketch, [], [5, 5])).toBeNull();
  });

  it('a slanted line: across, up, or along it, by where the cursor is', () => {
    expect(dimensionFor(sketch, ['C9'], [15, -10])!.kind).toBe('distanceX');
    expect(dimensionFor(sketch, ['C9'], [50, 20])!.kind).toBe('distanceY');
    expect(dimensionFor(sketch, ['C9'], [-10, 50])!.kind).toBe('distance');
    expect(dimensionFor(sketch, ['P2', 'P4'], [15, 60])!.kind).toBe('distanceX');
  });

  it('two lines: the angle on the side the cursor is', () => {
    const angle = (x: number, y: number) => measure(sketch, dimensionFor(sketch, ['C6', 'C9'], [x, y]) as never);
    expect(angle(20, 10)).toBeCloseTo(53.13, 2);
    expect(angle(-20, -10)).toBeCloseTo(53.13, 2);
    expect(angle(-20, 10)).toBeCloseTo(126.87, 2);
    expect(angle(20, -10)).toBeCloseTo(126.87, 2);
  });

  it('something round with something else goes by its centre', () => {
    expect(dimensionFor(sketch, ['C8', 'origin'], [50, 120])).toEqual({ kind: 'distanceX', refs: ['P5', 'origin'] });
    expect(dimensionFor(sketch, ['C8', 'C7'], [60, 50])).toEqual({ kind: 'distance', refs: ['P5', 'C7'] });
    expect(canPick(sketch, ['C8'], 'P5')).toBe(false);
    expect(canPick(sketch, ['C6'], 'C8')).toBe(true);
    expect(canPick(sketch, ['C6', 'C7'], 'P2')).toBe(false);
  });

  it('any two picks measure the same, whichever comes first', () => {
    const ids = ['C6', 'C7', 'C8', 'C9', 'P2', 'P5', 'origin', 'xAxis', 'yAxis'];
    for (const a of ids)
      for (const b of ids) {
        if (!canPick(sketch, [a], b)) continue;
        const [ab, ba] = [dimensionFor(sketch, [a, b], [60, 50])!, dimensionFor(sketch, [b, a], [60, 50])!];
        expect(measure(sketch, ab), `${a} ${b}`).toBeCloseTo(measure(sketch, ba), 6);
        expect(() => dimensionShape(sketch, ab)).not.toThrow();
      }
    expect(measure(sketch, dimensionFor(sketch, ['C7', 'C8'], [60, 50])!)).toBeCloseTo(70);
  });

  it('a click takes the point before the line, and the axes only near the origin', () => {
    const points = Object.values(sketch.points).map((p) => ({ p: [p.x, p.y] as const, pointId: p.id }));
    const any = () => true;
    expect(refAt(sketch, points, 'C6', [29, 0], 2, 15, any)).toBe('P3');
    expect(refAt(sketch, points, 'C6', [15, 0], 2, 15, any)).toBe('C6');
    expect(refAt(sketch, points, null, [0, 0], 2, 15, (id) => id !== 'P2')).toBe('origin');
    expect(refAt(sketch, points, null, [0, 10], 2, 15, any)).toBe('yAxis');
    expect(refAt(sketch, points, null, [0, 25], 2, 15, any)).toBeNull();
  });
});

describe('picks for a constraint', () => {
  it('knows when they are enough, when more are needed, and when they can’t go', () => {
    expect(fits(sketch, ['horizontal'], ['C9'])).toEqual({ kind: 'horizontal', refs: ['C9'] });
    expect(fits(sketch, ['horizontal'], ['P2'])).toBe('more');
    expect(fits(sketch, ['coincident', 'pointOn'], ['C8', 'P2'])).toEqual({ kind: 'pointOn', refs: ['P2', 'C8'] });
    expect(fits(sketch, ['symmetric'], ['C7', 'P2'])).toBe('more');
    expect(fits(sketch, ['concentric'], ['C6'])).toBeNull();
    expect(fits(sketch, ['parallel'], ['C6', 'C6'])).toBeNull();
  });
});

describe('drawing a dimension', () => {
  const cam = { cx: 0, cy: 0, scale: 2 };
  const size = { width: 800, height: 600 };

  it('puts the number where it was dropped, and keeps it there when the size changes', () => {
    for (const d of [dimensionFor(sketch, ['C6'], [10, -12])!, dimensionFor(sketch, ['C9'], [50, 20])!, dimensionFor(sketch, ['C8'], [125, 90])!, dimensionFor(sketch, ['C6', 'C9'], [20, 10])!, dimensionFor(sketch, ['C7', 'P2'], [10, 50])!]) {
      const drop = [50, 20] as const;
      const label = labelAt(sketch, d, d.kind === 'angle' ? [20, 10] : drop);
      const g = layoutDimension(sketch, { ...d, label }, cam, size);
      const want = d.kind === 'angle' ? [440, 280] : [500, 260];
      expect(g.label[0]).toBeCloseTo(want[0]!, 6);
      expect(g.label[1]).toBeCloseTo(want[1]!, 6);
      expect(g.lines + g.arrows).not.toMatch(/NaN|Infinity/);
      expect(layoutDimension(sketch, d, cam, size).lines).not.toMatch(/NaN|Infinity/);
    }
  });

  it('works from the axes', () => {
    for (const d of [dimensionFor(sketch, ['P5', 'xAxis'], [120, 50])!, dimensionFor(sketch, ['C7', 'yAxis'], [10, 60])!, dimensionFor(sketch, ['C9', 'xAxis'], [20, 5])!]) {
      expect(layoutDimension(sketch, d, cam, size).lines).not.toMatch(/NaN|Infinity/);
      expect(dimensionShape(sketch, d).anchor.every(Number.isFinite)).toBe(true);
    }
  });

  it('writes sizes', () => {
    const d = { id: 'K1', kind: 'diameter', refs: ['C8'], value: 20 } as const;
    expect(dimensionText(sketch, d, 'mm')).toBe('⌀ 20.00 mm');
    expect(dimensionText(sketch, { ...d, value: null }, 'in')).toBe('(⌀ 0.787")');
    expect([45, 12.25, 33.3333].map((a) => formatAngle(a))).toEqual(['45.0°', '12.25°', '33.333°']);
  });
});

describe('with the other tools', () => {
  it('typing a size changes the dimension that sets it', () => {
    const held = run(doc, { type: 'addDimension', kind: 'diameter', refs: ['C8'] }, { type: 'addDimension', kind: 'distance', refs: ['C6'] });
    expect(resizeCommand(held, ['C8'], 'diameter', 30)).toMatchObject({ type: 'setDimension', value: 30 });
    expect(resizeCommand(held, ['C6'], 'length', 45)).toMatchObject({ type: 'setDimension', value: 45 });
    expect(resizeCommand(held, ['C6', 'C7'], 'width', 45)).toMatchObject({ type: 'setDimension', value: 45 });
    expect(resizeCommand(held, ['C6', 'C7'], 'height', 45)).toMatchObject({ type: 'transformCurves' });
    expect(resizeCommand(doc, ['C8'], 'diameter', 30)).toMatchObject({ type: 'transformCurves' });
  });

  it('lists corners that can be rounded', () => {
    expect(sketchCorners(doc).map((c) => c.pointId).sort()).toEqual(['P2', 'P3', 'P4']);
    expect(sketchCorners(run(doc, { type: 'deleteCurves', ids: ['C9'] })).map((c) => c.pointId)).toEqual(['P3']);
    expect(sketchCorners(run(doc, { type: 'setLayerLocked', id: 'L1', locked: true }))).toEqual([]);
  });
});
