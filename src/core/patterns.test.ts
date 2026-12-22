import { describe, expect, it } from 'vitest';
import { rectCommand, run } from '../cam/testJobs';
import { applyCommand, type Command } from './commands';
import { rotateAbout, scaleAbout, stretchAbout, translate, mirrorAbout } from './editCommands';
import { parseDocument, serializeDocument } from './file';
import { createDocument, type BilldDocument, type PatternLayout } from './model';
import { copyOf } from './patterns';
import { findLoops } from './regions';
import { buildModel, topView } from './solid';

const grid = (cols: number, dx: number, rows = 1, dy = 10, angle = 0): PatternLayout => ({ kind: 'grid', cols, dx, rows, dy, angle });
const ring = (count: number, over: object = {}): PatternLayout => ({ kind: 'circle', count, x: 0, y: 0, sweep: 360, turn: true, ...over });
const circleAt = (x: number, y: number, r = 2): Command => ({ type: 'addCurves', points: [{ x, y }], curves: [{ kind: 'circle', center: 0, r }] });
const mm = () => createDocument('mm');
const ids = (doc: BilldDocument) => Object.keys(doc.sketch.curves);
const refused = (doc: BilldDocument, cmd: Command) => {
  const r = applyCommand(doc, cmd);
  expect(r.ok).toBe(false);
  return r.ok ? '' : r.error;
};
/** Centres of all circles, sorted. */
const centres = (doc: BilldDocument) =>
  Object.values(doc.sketch.curves)
    .flatMap((c) => (c.kind === 'circle' ? [doc.sketch.points[c.center]!] : []))
    .map((p) => [+p.x.toFixed(6) + 0, +p.y.toFixed(6) + 0])
    .sort((a, b) => a[1]! - b[1]! || a[0]! - b[0]!);

/** One circle at (10, 0) in a pattern. */
function holes(layout: PatternLayout, extra: object = {}) {
  const drawn = run(mm(), circleAt(10, 0));
  const id = ids(drawn)[0]!;
  const doc = run(drawn, { type: 'addPattern', ids: [id], layout, ...extra });
  return { doc, id, pat: doc.patterns[0]!.id };
}

describe('layouts', () => {
  it('repeats in rows and columns, also at an angle', () => {
    expect(centres(holes(grid(3, 5, 2, 7)).doc)).toEqual([[10, 0], [15, 0], [20, 0], [10, 7], [15, 7], [20, 7]]);
    expect(centres(holes(grid(2, 5, 2, 7, 90)).doc)).toEqual([[3, 0], [10, 0], [3, 5], [10, 5]]);
    expect(centres(holes(grid(3, -5)).doc)).toEqual([[0, 0], [5, 0], [10, 0]]);
  });

  it('repeats around a centre, all the way or part of it', () => {
    expect(centres(holes(ring(4)).doc)).toEqual([[0, -10], [-10, 0], [10, 0], [0, 10]]);
    expect(centres(holes(ring(3, { sweep: 180 })).doc)).toEqual([[-10, 0], [10, 0], [0, 10]]);
    expect(centres(holes(ring(2, { sweep: -90 })).doc)).toEqual([[0, -10], [10, 0]]);
  });

  it('turns copies as they go around, or keeps them upright', () => {
    const drawn = run(mm(), rectCommand(8, -1, 12, 1));
    const box = (turn: boolean) => {
      const doc = run(drawn, { type: 'addPattern', ids: ids(drawn), layout: ring(4, { turn }) });
      const xs = Object.values(doc.sketch.points).filter((p) => p.id.endsWith('.1')).map((p) => p.x);
      return Math.max(...xs) - Math.min(...xs);
    };
    expect(box(true)).toBeCloseTo(2);
    expect(box(false)).toBeCloseTo(4);
  });

  it('refuses numbers that make no pattern', () => {
    const { doc, id } = holes(grid(2, 5));
    const add = (layout: PatternLayout) => refused(doc, { type: 'addPattern', ids: [id], layout });
    expect(add(grid(2.5, 5))).toBe('Columns must be a whole number, 1 or more');
    expect(add(grid(0, 5))).toBe('Columns must be a whole number, 1 or more');
    expect(add(grid(2, 0))).toBe('Column spacing can’t be zero');
    expect(add(grid(100, 5, 100))).toBe('A pattern can have up to 1000 shapes');
    expect(add(ring(4, { sweep: 400 }))).toBe('Angle must be up to 360°, and not zero');
    expect(add(ring(4, { x: 10 }))).toBe('Pattern2: a copy lands on the original');
    expect(refused(doc, { type: 'addPattern', ids: [], layout: grid(2, 5) })).toBe('No shapes selected');
  });
});

describe('staying editable', () => {
  it('changes counts and keeps the ids of the places that stay', () => {
    const { doc, pat, id } = holes(grid(3, 5));
    const more = run(doc, { type: 'updatePattern', id: pat, layout: grid(5, 6, 2) });
    expect(ids(more)).toHaveLength(10);
    expect(ids(doc).every((x) => more.sketch.curves[x])).toBe(true);
    const fewer = run(more, { type: 'updatePattern', id: pat, layout: grid(1, 6) });
    expect(ids(fewer)).toEqual([id]);
    expect(Object.keys(fewer.sketch.points)).toHaveLength(1);
  });

  it('follows the original when it is moved or resized', () => {
    const { doc, id } = holes(grid(3, 5));
    const moved = run(doc, { type: 'transformCurves', ids: [id], m: translate(0, 3) });
    expect(centres(moved)).toEqual([[10, 3], [15, 3], [20, 3]]);
    const bigger = run(doc, { type: 'transformCurves', ids: [id], m: scaleAbout([10, 0], 2) });
    expect(Object.values(bigger.sketch.curves).map((c) => c.kind === 'circle' && c.r)).toEqual([4, 4, 4]);
  });

  it('follows equations, rounding counts down', () => {
    const start = run(mm(), { type: 'addVariable', name: 'width', text: '32' }, { type: 'addVariable', name: 'gap', text: '10' }, circleAt(0, 0));
    const doc = run(start, { type: 'addPattern', ids: ids(start), layout: grid(3.2, 10), exprs: { cols: 'width / gap', dx: 'gap' } });
    expect(centres(doc)).toHaveLength(3);
    const width = doc.variables[0]!.id;
    const wide = run(doc, { type: 'updateVariable', id: width, text: '50' });
    expect(centres(wide).map((c) => c[0])).toEqual([0, 10, 20, 30, 40]);
    // 6 x 0.1 is a hair under 0.6 in a computer, and still six.
    const tenth = run(doc, { type: 'updateVariable', id: doc.variables[1]!.id, text: '0.1' }, { type: 'updateVariable', id: width, text: '0.6' });
    expect(centres(tenth)).toHaveLength(6);
    expect(refused(doc, { type: 'updateVariable', id: width, text: '5' })).toBe('Pattern1: Columns must be a whole number, 1 or more');
    expect(refused(doc, { type: 'deleteVariable', id: width })).toBe('width is used by Pattern1');
    const inches = run(doc, { type: 'setUnits', units: 'in' });
    expect(centres(inches)).toEqual(centres(doc));
    const renamed = run(doc, { type: 'updateVariable', id: width, name: 'board' });
    expect(renamed.patterns[0]!.exprs).toEqual({ cols: 'board / gap', dx: 'gap' });
  });

  it('keeps the centre on the point it was picked from', () => {
    const start = run(mm(), circleAt(0, 0, 30), circleAt(20, 0));
    const [disc, hole] = ids(start) as [string, string];
    const pointId = (start.sketch.curves[disc] as { center: string }).center;
    const doc = run(start, { type: 'addPattern', ids: [hole], layout: ring(2, { pointId }) });
    expect(centres(doc)).toEqual([[-20, 0], [0, 0], [20, 0]]);
    const moved = run(doc, { type: 'transformCurves', ids: [disc], m: translate(5, 0) });
    expect(centres(moved)).toEqual([[-10, 0], [5, 0], [20, 0]]);
    // With the disc gone the centre stays where it was.
    const gone = run(moved, { type: 'deleteCurves', ids: [disc] });
    expect(gone.patterns[0]!.layout).toEqual({ kind: 'circle', count: 2, x: 5, y: 0, sweep: 360, turn: true });
  });
});

describe('editing copies', () => {
  it('refuses to edit a copy by itself', () => {
    const { doc } = holes(grid(3, 5));
    const copy = ids(doc)[1]!;
    expect(refused(doc, { type: 'transformCurves', ids: [copy], m: translate(1, 0) })).toBe('Part of Pattern1; edit the original');
    const pt = (doc.sketch.curves[copy] as { center: string }).center;
    expect(refused(doc, { type: 'movePoints', moves: [{ id: pt, x: 0, y: 0 }] })).toBe('Part of Pattern1; edit the original');
  });

  it('leaves a place empty when its copy is deleted', () => {
    const { doc, pat } = holes(grid(4, 5));
    const less = run(doc, { type: 'deleteCurves', ids: [ids(doc)[2]!] });
    expect(centres(less).map((c) => c[0])).toEqual([10, 15, 25]);
    expect(centres(run(less, { type: 'updatePattern', id: pat, layout: grid(5, 5) })).map((c) => c[0])).toEqual([10, 15, 25, 30]);
    expect(centres(run(less, { type: 'updatePattern', id: pat, skip: [] }))).toHaveLength(4);
  });

  it('goes when its original is deleted', () => {
    const { doc, id } = holes(grid(4, 5));
    const gone = run(doc, { type: 'deleteCurves', ids: [id] });
    expect([ids(gone).length, gone.patterns.length, Object.keys(gone.sketch.points).length]).toEqual([0, 0, 0]);
    expect(run(doc, { type: 'deleteCurves', ids: ids(doc) }).patterns).toEqual([]);
  });

  /** Moving everything must put every curve where moving plain shapes would. */
  it('moves, turns, scales and flips as a whole', () => {
    for (const layout of [grid(3, 5, 2, 7, 30), ring(5, { x: 3, y: 4, sweep: 200 }), ring(6)]) {
      const drawn = run(mm(), rectCommand(8, 1, 12, 2));
      const doc = run(drawn, { type: 'addPattern', ids: ids(drawn), layout });
      const loose = run(doc, { type: 'deletePattern', id: doc.patterns[0]!.id, keep: true });
      expect(loose.patterns).toEqual([]);
      for (const m of [translate(3, -2), rotateAbout([1, 2], 37), scaleAbout([4, 4], 1.5), mirrorAbout([2, 0], 'x'), mirrorAbout([0, 1], 'y')]) {
        const a = run(doc, { type: 'transformCurves', ids: ids(doc), m });
        const b = run(loose, { type: 'transformCurves', ids: ids(loose), m });
        expect(a.patterns).toHaveLength(1);
        for (const p of Object.values(b.sketch.points)) {
          expect(a.sketch.points[p.id]!.x).toBeCloseTo(p.x, 6);
          expect(a.sketch.points[p.id]!.y).toBeCloseTo(p.y, 6);
        }
      }
    }
  });

  it('stretches along its rows, and refuses at an angle', () => {
    const drawn = run(mm(), rectCommand(0, 0, 2, 2));
    const add = (angle: number) => run(drawn, { type: 'addPattern', ids: ids(drawn), layout: grid(3, 5, 1, 5, angle) });
    const straight = add(0);
    expect(run(straight, { type: 'transformCurves', ids: ids(straight), m: stretchAbout([0, 0], 2, 1) }).patterns[0]!.layout).toMatchObject({ dx: 10, dy: 5 });
    const turned = add(30);
    expect(refused(turned, { type: 'transformCurves', ids: ids(turned), m: stretchAbout([0, 0], 2, 1) })).toBe('Pattern1 can’t be stretched at an angle');
  });

  it('keeps equations working after the whole pattern is flipped or scaled', () => {
    const start = run(mm(), { type: 'addVariable', name: 'gap', text: '10' }, circleAt(0, 0));
    const doc = run(start, { type: 'addPattern', ids: ids(start), layout: grid(1, 10, 3, 10), exprs: { dy: 'gap' } });
    const flipped = run(doc, { type: 'transformCurves', ids: ids(doc), m: mirrorAbout([0, 0], 'y') });
    expect(centres(flipped).map((c) => c[1])).toEqual([-20, -10, 0]);
    const twice = run(flipped, { type: 'transformCurves', ids: ids(flipped), m: scaleAbout([0, 0], 2) }, { type: 'updateVariable', id: doc.variables[0]!.id, text: '5' });
    expect(centres(twice).map((c) => c[1])).toEqual([-20, -10, 0]);
  });
});

describe('joining', () => {
  it('joins copies that touch, so a repeated wedge closes into one shape', () => {
    // A quarter circle, four times around.
    const drawn = run(mm(), { type: 'addCurves', points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }], curves: [{ kind: 'arc', center: 0, start: 1, end: 2 }] });
    const doc = run(drawn, { type: 'addPattern', ids: ids(drawn), layout: ring(4) });
    const loops = findLoops(doc);
    expect(loops).toHaveLength(1);
    expect(loops[0]!.area).toBeCloseTo(Math.PI * 100, 0);
    expect(parseDocument(serializeDocument(doc))).toEqual(doc);
  });

  it('carries along lines drawn from a copy, and leaves them when the copy goes', () => {
    const { doc, pat } = holes(grid(3, 5));
    const last = ids(doc)[2]!;
    const pt = (doc.sketch.curves[last] as { center: string }).center;
    const lined = run(doc, { type: 'addCurves', points: [{ id: pt }, { x: 50, y: 50 }], curves: [{ kind: 'line', a: 0, b: 1 }] });
    const wide = run(lined, { type: 'updatePattern', id: pat, layout: grid(3, 8) });
    expect(wide.sketch.points[pt]).toMatchObject({ x: 26, y: 0 });
    const line = Object.values(lined.sketch.curves).find((c) => c.kind === 'line')!;
    expect(refused(lined, { type: 'transformCurves', ids: [line.id], m: translate(1, 1) })).toBe('Joined to Pattern1');
    const short = run(wide, { type: 'updatePattern', id: pat, layout: grid(2, 8) });
    expect(short.sketch.points[pt]).toMatchObject({ x: 26, y: 0 });
    expect(short.sketch.curves[line.id]).toBeDefined();
  });
});

describe('patterns of patterns', () => {
  const nested = () => {
    const { doc } = holes(grid(2, 5));
    return run(doc, { type: 'addPattern', ids: ids(doc), layout: grid(1, 1, 3, 20) });
  };
  it('repeats a whole pattern and follows its count', () => {
    const doc = nested();
    expect(centres(doc)).toHaveLength(6);
    expect(centres(run(doc, { type: 'updatePattern', id: doc.patterns[0]!.id, layout: grid(4, 5) }))).toHaveLength(12);
    expect(parseDocument(serializeDocument(doc))).toEqual(doc);
  });
  it('refuses part of a pattern', () => {
    const { doc } = holes(grid(3, 5));
    expect(refused(doc, { type: 'addPattern', ids: ids(doc).slice(0, 2), layout: grid(1, 1, 2, 20) })).toBe('Select all of Pattern1, or only its original');
  });
  it('separates and deletes the inner one', () => {
    const doc = nested();
    const inner = doc.patterns[0]!.id;
    const loose = run(doc, { type: 'deletePattern', id: inner, keep: true });
    expect(centres(loose)).toEqual(centres(doc));
    expect(ids(loose).sort()).toEqual(ids(doc).sort());
    expect(loose.patterns[0]!.sources).toHaveLength(2);
    expect(centres(run(doc, { type: 'deletePattern', id: inner, keep: false }))).toHaveLength(3);
  });
});

describe('steps follow the pattern', () => {
  /** A 100 x 40 plate, 10 thick, with a 2-hole pattern cut through or into it. */
  const plate = (kind: 'shape' | 'area') => {
    const base = run(mm(), rectCommand(0, 0, 100, 40), circleAt(10, 10, 3));
    const all = ids(base);
    const doc = run(base, { type: 'addPattern', ids: [all[4]!], layout: grid(2, 15) });
    const outline = findLoops(doc).find((l) => l.curveIds.length === 4)!.key;
    const go = { kind: 'distance', d: 10 } as const;
    const holeKeys = findLoops(doc).filter((l) => l.curveIds.length === 1).map((l) => l.key);
    if (kind === 'area') return run(doc, { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'area', key: outline, holes: holeKeys }], start: { kind: 'sketch' }, go });
    return run(
      doc,
      { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: outline }], start: { kind: 'sketch' }, go },
      { type: 'addStep', kind: 'cut', profiles: holeKeys.map((key) => ({ kind: 'shape', key })), start: { kind: 'top' }, go: { kind: 'distance', d: 4 } },
    );
  };
  const topHoles = (doc: BilldDocument) => topView(buildModel(doc))[0]!.shapes[0]!.holes.length;

  it.each(['shape', 'area'] as const)('cuts more or fewer as the count changes (%s)', (kind) => {
    const doc = plate(kind);
    const pat = doc.patterns[0]!.id;
    expect(topHoles(doc)).toBe(2);
    const six = run(doc, { type: 'updatePattern', id: pat, layout: grid(3, 15, 2, 15) });
    expect(topHoles(six)).toBe(6);
    const one = run(six, { type: 'updatePattern', id: pat, layout: grid(1, 15) });
    expect(topHoles(one)).toBe(1);
    expect(buildModel(one).steps.every((s) => s.error === null)).toBe(true);
    const loose = run(six, { type: 'deletePattern', id: pat, keep: true });
    expect(topHoles(loose)).toBe(6);
  });

  it('leaves the copies alone when told to', () => {
    const doc = plate('shape');
    const pat = doc.patterns[0]!.id;
    expect(topHoles(run(doc, { type: 'updatePattern', id: pat, cuts: false }))).toBe(1);
  });

  it('keeps a pick of one copy to that copy', () => {
    const { doc } = holes(grid(3, 15));
    const copy = ids(doc)[1]!;
    const built = run(doc, { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: copy }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 5 } });
    expect(topView(buildModel(built))[0]!.shapes).toHaveLength(1);
    // Its copy gone, the step says so instead of picking something else.
    const gone = run(built, { type: 'updatePattern', id: doc.patterns[0]!.id, layout: grid(1, 15) });
    expect(buildModel(gone).steps[0]!.error).toBe('A shape it used is gone; pick again');
  });
});

describe('files', () => {
  it('saves and opens patterns, and refuses damaged ones', () => {
    const { doc } = holes(ring(5));
    const text = serializeDocument(doc);
    expect(parseDocument(text)).toEqual(doc);
    const raw = JSON.parse(text);
    // Copies are made again from the original, whatever the file says.
    const [, copy] = Object.keys(raw.sketch.curves) as [string, string];
    delete raw.sketch.curves[copy];
    expect(ids(parseDocument(JSON.stringify(raw)))).toHaveLength(5);
    raw.patterns[0].layout.count = 0;
    expect(() => parseDocument(JSON.stringify(raw))).toThrow('Pattern 1 is damaged');
    delete raw.patterns;
    delete raw.variables;
    expect(parseDocument(JSON.stringify(raw)).patterns).toEqual([]);
  });

  it('gives new things ids the pattern hasn’t used', () => {
    const { doc, pat } = holes(grid(2, 5));
    const raw = { ...JSON.parse(serializeDocument(doc)), nextId: 0 };
    expect(parseDocument(JSON.stringify(raw)).nextId).toBeGreaterThan(Number(pat.slice(1)));
    expect(copyOf(ids(doc)[1]!)).toEqual({ pattern: pat, place: '1.0' });
  });
});

it('stays quick with a thousand holes', () => {
  const { doc } = holes(grid(40, 5, 25, 5));
  const t = performance.now();
  run(doc, { type: 'updatePattern', id: doc.patterns[0]!.id, layout: grid(40, 6, 25, 6) });
  expect(performance.now() - t).toBeLessThan(500);
  expect(ids(doc)).toHaveLength(1000);
});
