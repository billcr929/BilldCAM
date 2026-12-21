import { describe, expect, it } from 'vitest';
import { applyCommand } from '../core/commands';
import { createDocument } from '../core/model';
import { resolveCurve } from '../core/sketchQuery';
import { buildCommand, preview, readout, type DrawTool, type Pick } from './tools';

const picks = (...pts: [number, number][]): Pick[] => pts.map((p) => ({ p }));

function draw(tool: DrawTool, ps: Pick[], sides = 6) {
  const cmd = buildCommand(tool, ps, { sides });
  if (typeof cmd === 'string') throw new Error(cmd);
  const r = applyCommand(createDocument(), cmd);
  if (!r.ok) throw new Error(r.error);
  return r.doc;
}

describe('drawing tools', () => {
  it('line: two clicks', () => {
    const doc = draw('line', picks([0, 0], [25.4, 0]));
    expect(Object.values(doc.sketch.curves)).toHaveLength(1);
  });

  it('line: joins an existing point', () => {
    const cmd = buildCommand('line', [{ p: [0, 0], pointId: 'P7' }, { p: [1, 1] }]);
    expect(cmd).toMatchObject({ points: [{ id: 'P7' }, { x: 1, y: 1 }] });
  });

  it('rectangle: four lines, counter-clockwise, whichever way it is dragged', () => {
    for (const [a, b] of [
      [[0, 0], [30, 20]],
      [[30, 20], [0, 0]],
      [[0, 20], [30, 0]],
      [[30, 0], [0, 20]],
    ] as [number, number][][]) {
      const doc = draw('rect', picks(a!, b!));
      const pts = Object.values(doc.sketch.points);
      expect(pts).toHaveLength(4);
      let area = 0;
      for (let i = 0; i < 4; i++) {
        const p = pts[i]!;
        const q = pts[(i + 1) % 4]!;
        area += p.x * q.y - q.x * p.y;
      }
      expect(area / 2).toBeCloseTo(600);
    }
    expect(buildCommand('rect', picks([0, 0], [0, 5]))).toBe('Rectangle has no width or height');
  });

  it('circle: centre and a point on it', () => {
    const doc = draw('circle', picks([10, 10], [10, 60.8]));
    expect(Object.values(doc.sketch.curves)[0]).toMatchObject({ kind: 'circle', r: 50.8 });
  });

  it('polygon: centre, first corner, sides', () => {
    const doc = draw('poly', picks([0, 0], [10, 0]), 5);
    expect(Object.values(doc.sketch.curves)).toHaveLength(5);
    for (const p of Object.values(doc.sketch.points)) expect(Math.hypot(p.x, p.y)).toBeCloseTo(10, 9);
    expect(buildCommand('poly', picks([0, 0], [10, 0]), { sides: 2 })).toBe('Sides must be 3 to 64');
  });

  it('arc: start, end, then a point it passes through', () => {
    const doc = draw('arc', picks([10, 0], [-10, 0], [0, -10]));
    const arc = Object.values(doc.sketch.curves)[0]!;
    const r = resolveCurve(doc.sketch, arc);
    expect(r.kind).toBe('arc');
    if (r.kind !== 'arc') return;
    expect(r.r).toBeCloseTo(10, 9);
    // Through the bottom: runs counter-clockwise from (-10,0) to (10,0).
    expect(r.start[0]).toBeCloseTo(-10);
    expect(r.sweep).toBeCloseTo(Math.PI);
    expect(buildCommand('arc', picks([0, 0], [1, 1], [2, 2]))).toBe('Arc points are in a line');
  });

  it('arc: keeps existing end points joined when it flips direction', () => {
    const cmd = buildCommand('arc', [
      { p: [10, 0], pointId: 'P1' },
      { p: [-10, 0], pointId: 'P2' },
      { p: [0, -10] },
    ]);
    expect(cmd).toMatchObject({ points: [{}, { id: 'P2' }, { id: 'P1' }] });
  });

  it('previews and size readouts', () => {
    expect(preview('rect', picks([0, 0]), [10, 10])).toHaveLength(4);
    expect(preview('poly', picks([0, 0]), [10, 0], { sides: 8 })).toHaveLength(8);
    expect(preview('arc', picks([0, 0]), [10, 0])).toEqual([{ kind: 'line', a: [0, 0], b: [10, 0] }]);
    expect(preview('line', [], [1, 1])).toEqual([]);
    expect(readout('rect', picks([0, 0]), [25.4, 12.7], 'in')).toBe('1.000" × 0.500"');
    expect(readout('circle', picks([0, 0]), [50.8, 0], 'in')).toBe('Ø 4.000"');
    expect(readout('line', picks([0, 0]), [30, 40], 'mm')).toBe('50.00 mm');
  });
});

describe('typed sizes', () => {
  it('line: length and angle', async () => {
    const { pickFromValues } = await import('./tools');
    const p = pickFromValues('line', [0, 0], [5, 5], { length: 10, angle: 90 })!;
    expect(p.p[0]).toBeCloseTo(0);
    expect(p.p[1]).toBeCloseTo(10);
    // Angle from the cursor when only the length is typed.
    const q = pickFromValues('line', [0, 0], [5, 0], { length: 10 })!;
    expect(q.p).toEqual([10, 0]);
    expect(pickFromValues('line', [0, 0], [5, 0], { length: 0 })).toBeNull();
  });

  it('rectangle: width and height toward the cursor', async () => {
    const { pickFromValues } = await import('./tools');
    expect(pickFromValues('rect', [10, 10], [0, 20], { width: 4, height: 2 })!.p).toEqual([6, 12]);
    // Only width typed: height follows the cursor.
    expect(pickFromValues('rect', [10, 10], [0, 20], { width: 4 })!.p).toEqual([6, 20]);
  });

  it('circle and polygon', async () => {
    const { pickFromValues, currentValues } = await import('./tools');
    expect(pickFromValues('circle', [0, 0], [0, 0], { diameter: 101.6 })!.p).toEqual([50.8, 0]);
    const poly = pickFromValues('poly', [0, 0], [3, 4], { radius: 10 })!;
    expect(poly.p[0]).toBeCloseTo(6);
    expect(poly.p[1]).toBeCloseTo(8);
    expect(currentValues('line', [0, 0], [0, -1]).angle).toBeCloseTo(270);
  });
});
