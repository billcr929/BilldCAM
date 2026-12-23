import { describe, expect, it } from 'vitest';
import { findAreas, loopTable, splitLoops } from './areas';
import { applyCommand, type Command } from './commands';
import type { Vec } from './geometry';
import { createDocument, type BilldDocument, type CornerKind } from './model';
import { regionArea, regionAt } from './regions';
import { buildModel } from './solid';
import { curvePolyline, distToCurve, visibleCurves } from './sketchQuery';
import { loadSolver } from './solver';
import { plainCorners, trimmableCurves, trimPreview } from './trim';

// Rounded corners and dimensions together with split areas and Trim.

await loadSolver();

function run(doc: BilldDocument, ...cmds: Command[]): BilldDocument {
  for (const cmd of cmds) {
    const r = applyCommand(doc, cmd);
    if (!r.ok) throw new Error(r.error);
    doc = r.doc;
  }
  return doc;
}
const poly = (...pts: Vec[]): Command => ({ type: 'addCurves', points: pts.map(([x, y]) => ({ x, y })), curves: pts.map((_, i) => ({ kind: 'line' as const, a: i, b: (i + 1) % pts.length })) });
const line = (x0: number, y0: number, x1: number, y1: number): Command => ({ type: 'addCurves', points: [{ x: x0, y: y0 }, { x: x1, y: y1 }], curves: [{ kind: 'line', a: 0, b: 1 }] });
const circle = (x: number, y: number, r: number): Command => ({ type: 'addCurves', points: [{ x, y }], curves: [{ kind: 'circle', center: 0, r }] });
const fillet = (size: number, points: string[], kind: CornerKind = 'fillet'): Command => ({ type: 'addFillet', kind, size, points });
/** Click the line under a point, as the tool will. */
const trim = (doc: BilldDocument, x: number, y: number): BilldDocument => {
  const [c] = trimmableCurves(doc).sort((a, b) => distToCurve(a, [x, y]) - distToCurve(b, [x, y]));
  return run(doc, { type: 'trimCurve', id: c!.id, x, y });
};
const areaAt = (doc: BilldDocument, p: Vec) => regionArea(regionAt(findAreas(doc), p)!);
const extrudeAt = (doc: BilldDocument, p: Vec) => {
  const r = regionAt(findAreas(doc), p)!;
  return run(doc, { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'area', key: r.key, holes: [] }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 5 } });
};
const stepError = (doc: BilldDocument) => buildModel(doc).steps[0]!.error;
const lengths = (doc: BilldDocument) => visibleCurves(doc).reduce((s, c) => s + curvePolyline(c, 0.001).reduce((l, p, i, a) => l + (i ? Math.hypot(p[0] - a[i - 1]![0], p[1] - a[i - 1]![1]) : 0), 0), 0);

/** 100 x 60, corners P2 (0,0), P3, P4, P5; sides C6 to C9. */
const box = run(createDocument(), poly([0, 0], [100, 0], [100, 60], [0, 60]));
const ROUND = 100 * (1 - Math.PI / 4); // what a 10 mm corner takes off

describe('split areas with finished corners', () => {
  it('follows the rounding, and an extrude survives adding, changing and removing it', () => {
    let doc = extrudeAt(run(box, line(50, -10, 50, 70)), [20, 30]);
    const key = doc.steps[0]!.profiles[0]!;
    for (const kind of ['fillet', 'chamfer', 'dogbone', 'tbone'] as const) {
      doc = run(doc, fillet(10, ['P2', 'P5', 'P3'], kind));
      expect(stepError(doc), kind).toBeNull();
      expect('key' in key && regionAt(findAreas(doc), [20, 30])!.key, kind).toBe('key' in key && key.key);
    }
    doc = run(doc, fillet(10, ['P2', 'P5', 'P3']));
    expect(areaAt(doc, [20, 30])).toBeCloseTo(3000 - 2 * ROUND, 0);
    expect(areaAt(doc, [80, 30])).toBeCloseTo(3000 - ROUND, 0);
    for (const f of doc.fillets) doc = run(doc, { type: 'deleteFillet', id: f.id });
    expect(stepError(doc)).toBeNull();
    expect(areaAt(doc, [20, 30])).toBeCloseTo(3000, 6);
  });

  it('a slot with round ends, split across', () => {
    const doc = extrudeAt(run(box, fillet(30, ['P2', 'P3', 'P4', 'P5']), line(50, -10, 50, 70)), [20, 30]);
    expect(stepError(doc)).toBeNull();
    expect(areaAt(doc, [20, 30])).toBeCloseTo(20 * 60 + (Math.PI * 900) / 2, 0);
  });

  it('a line across the rounding itself', () => {
    const doc = extrudeAt(run(box, fillet(30, ['P2']), line(-5, 30, 30, -5)), [50, 30]);
    expect(stepError(doc)).toBeNull();
    // The corner beyond the line is a space of its own.
    expect(findAreas(doc)).toHaveLength(2);
  });
});

describe('trim with finished corners', () => {
  const rounded = run(box, fillet(10, ['P2', 'P3', 'P4', 'P5']));

  it('removes one side of a rounded rectangle and leaves the rest as it looked', () => {
    const doc = trim(rounded, 50, 0);
    expect(lengths(rounded) - lengths(doc)).toBeCloseTo(80, 3);
    // The two corners it ran into are plain arcs now; the other two can still be changed.
    expect(doc.fillets.map((f) => f.points)).toEqual([['P4', 'P5']]);
    expect(trimPreview(rounded, 'C6', [50, 0], 0.01)).toEqual([[10, 0], [90, 0]]);
  });

  it('removes a rounding on its own', () => {
    const doc = trim(rounded, 2.93, 2.93);
    expect(lengths(rounded) - lengths(doc)).toBeCloseTo(5 * Math.PI, 2);
    expect(doc.fillets[0]!.points).toEqual(['P3', 'P4', 'P5']);
    expect(Object.values(doc.sketch.curves).filter((c) => c.kind === 'arc')).toHaveLength(0);
  });

  it('keeps corners the trim doesn’t reach', () => {
    const doc = trim(run(rounded, line(30, -10, 30, 10), line(60, -10, 60, 10)), 45, 0);
    expect(doc.fillets).toEqual(rounded.fillets);
  });

  it('a slot loses one side: both round ends stay', () => {
    const slot = run(box, fillet(30, ['P2', 'P3', 'P4', 'P5']));
    const doc = trim(slot, 50, 0);
    expect(lengths(slot) - lengths(doc)).toBeCloseTo(40, 3);
    expect(doc.fillets).toEqual([]);
  });
});

describe('trim with dimensions', () => {
  const sized = run(
    box,
    { type: 'addConstraint', kind: 'horizontal', refs: ['C6'] },
    { type: 'addDimension', kind: 'distance', refs: ['C6'] },
    { type: 'addDimension', kind: 'distance', refs: ['C7'] },
  );
  const kinds = (doc: BilldDocument) => Object.values(doc.constraints).map((c) => `${c.kind} ${c.refs.join()}`);

  it('drops the length of a line cut short, keeps the rest, and moves nothing', () => {
    const doc = trim(run(sized, line(70, -10, 70, 20)), 90, 0);
    expect(lengths(sized) + 30 - 30 - lengths(doc)).toBeCloseTo(0, 6);
    expect(kinds(doc)).toEqual(['horizontal C6', 'distance C7']);
    const now = run(doc, { type: 'addDimension', kind: 'distance', refs: ['C6'] });
    expect(Object.values(now.constraints).at(-1)).toMatchObject({ value: 70 });
  });

  it('a circle keeps its diameter when it becomes an arc', () => {
    let doc = run(createDocument(), circle(0, 0, 20), line(-30, 5, 30, 5));
    const id = Object.values(doc.sketch.curves).find((c) => c.kind === 'circle')!.id;
    doc = trim(run(doc, { type: 'addDimension', kind: 'radius', refs: [id] }), 0, 20);
    expect(Object.values(doc.constraints)).toHaveLength(1);
    expect(doc.sketch.curves[id]!.kind).toBe('arc');
  });
});

describe('random drawings with finished corners', () => {
  const rounds = Number(process.env.FUZZ ?? 150);
  it('areas match the same drawing with plain arcs, keys find them again, and trims only take the piece shown', () => {
    const wrong: string[] = [];
    const check = (ok: boolean, what: string) => ok || wrong.push(what);
    for (let seed = 1; seed <= rounds; seed++) {
      let s = seed * 7919;
      const r = () => (s = (s * 16807) % 2147483647) / 2147483647;
      const kinds: CornerKind[] = ['fillet', 'fillet', 'chamfer', 'dogbone', 'tbone'];
      let doc = createDocument();
      for (let i = 0; i < 2 + Math.floor(r() * 2); i++) {
        const [x, y, w, h] = [r() * 60, r() * 60, 15 + r() * 50, 15 + r() * 50];
        doc = run(doc, r() < 0.7 ? poly([x, y], [x + w, y], [x + w, y + h], [x, y + h]) : poly([x, y], [x + w, y + r() * 9], [x + w / 2, y + h]));
      }
      if (r() < 0.6) doc = run(doc, line(r() * 100, r() * 100, r() * 100, r() * 100));
      if (r() < 0.4) doc = run(doc, circle(r() * 80, r() * 80, 5 + r() * 25));
      for (const p of Object.keys(doc.sketch.points)) {
        if (r() < 0.4) continue;
        const res = applyCommand(doc, fillet(1 + r() * 9, [p], kinds[Math.floor(r() * kinds.length)]!));
        if (res.ok) doc = res.doc;
      }
      const all = new Set(doc.fillets.flatMap((f) => f.points));
      const sum = (d: BilldDocument) => splitLoops(d).map((l) => l.area).sort((a, b) => a - b);
      const [a, b] = [sum(doc), sum(plainCorners(doc, all).doc)];
      check(a.length === b.length && a.every((v, i) => Math.abs(v - b[i]!) < 0.01), `seed ${seed}: areas`);
      const table = loopTable(doc);
      const seen = new Set<string>();
      for (const l of splitLoops(doc)) {
        check(!seen.has(l.key), `seed ${seed}: ${l.key} twice`);
        seen.add(l.key);
        check(Math.abs((table.get(l.key)?.area ?? 0) - l.area) < 0.01, `seed ${seed}: ${l.key}`);
      }
      for (let i = 0; i < 4; i++) {
        const cs = visibleCurves(doc);
        const c = cs[Math.floor(r() * cs.length)];
        if (!c) break;
        const pts = curvePolyline(c, 0.01);
        const k = Math.floor(r() * (pts.length - 1));
        const f = r();
        const [x, y] = [pts[k]![0] * f + pts[k + 1]![0] * (1 - f), pts[k]![1] * f + pts[k + 1]![1] * (1 - f)];
        const gone = trimPreview(doc, c.id, [x, y], 0.001)!.reduce((l, p, j, q) => l + (j ? Math.hypot(p[0] - q[j - 1]![0], p[1] - q[j - 1]![1]) : 0), 0);
        const next = run(doc, { type: 'trimCurve', id: c.id, x, y });
        check(Math.abs(lengths(doc) - lengths(next) - gone) < 0.02, `seed ${seed}: trim ${i} of ${c.id}`);
        doc = next;
      }
    }
    expect(wrong).toEqual([]);
  }, 60_000);
});
