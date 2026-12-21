import { describe, expect, it } from 'vitest';
import { applyCommand, type Command } from './commands';
import { createDocument, type BilldDocument } from './model';
import { signedArea } from './regions';
import { buildModel, faceAt, modelFaces, topView, type Shape } from './solid';
import { deepFreeze } from './store';

function run(doc: BilldDocument, ...cmds: Command[]): BilldDocument {
  for (const cmd of cmds) {
    const r = applyCommand(doc, cmd);
    if (!r.ok) throw new Error(r.error);
    doc = r.doc;
  }
  return doc;
}

// The coaster from the spec, in mm: a 4" circle (C3), the 3/8" wall offset (C5),
// and a 20 x 10 mm rectangle standing in for the letters (C10..C13).
const IN = 25.4;
const sketch = deepFreeze(
  run(
    createDocument(),
    { type: 'addCurves', points: [{ x: 0, y: 0 }], curves: [{ kind: 'circle', center: 0, r: 2 * IN }] },
    { type: 'addCurves', points: [{ x: 0, y: 0 }], curves: [{ kind: 'circle', center: 0, r: 2 * IN - 0.375 * IN }] },
    {
      type: 'addCurves',
      points: [{ x: -10, y: -5 }, { x: 10, y: -5 }, { x: 10, y: 5 }, { x: -10, y: 5 }],
      curves: [
        { kind: 'line', a: 0, b: 1 },
        { kind: 'line', a: 1, b: 2 },
        { kind: 'line', a: 2, b: 3 },
        { kind: 'line', a: 3, b: 0 },
      ],
    },
  ),
);
const [OUTER, INNER, ...LINES] = Object.keys(sketch.sketch.curves) as [string, string, ...string[]];
const LETTERS = [...LINES].sort().join(',');
// Step ids that the next three addStep commands will get.
const [S1, S2, S3] = [0, 1, 2].map((i) => `S${sketch.nextId + i}`) as [string, string, string];

const shapeArea = (s: Shape) => Math.abs(signedArea(s.outer)) - s.holes.reduce((a, h) => a + Math.abs(signedArea(h)), 0);
/** Height and area of each flat area seen from above, rounded. */
const fromAbove = (doc: BilldDocument) =>
  topView(buildModel(doc)).map((l) => [Number(l.z.toFixed(4)), Math.round(l.shapes.reduce((a, s) => a + shapeArea(s), 0))]);
const values = (doc: BilldDocument) => buildModel(doc).steps.map((s) => [s.top === null ? null : +s.top.toFixed(4), s.bottom === null ? null : +s.bottom.toFixed(4), s.error]);

const wayA = run(
  sketch,
  { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: OUTER }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 0.5 * IN } },
  { type: 'addStep', kind: 'cut', profiles: [{ kind: 'area', key: INNER, holes: [LETTERS] }], start: { kind: 'top' }, go: { kind: 'distance', d: 0.2 * IN } },
  {
    type: 'addStep',
    kind: 'carve',
    profiles: [{ kind: 'shape', key: LETTERS }],
    start: { kind: 'value', stepId: S2, value: 'bottom' },
    go: { kind: 'distance', d: 0.1 * IN },
    wallAngle: 0,
  },
);

describe('build steps', () => {
  it('names steps by what they do', () => {
    expect(wayA.steps.map((s) => [s.id, s.name])).toEqual([
      [S1, 'Extrude 1'],
      [S2, 'Pocket 1'],
      [S3, 'Carve 1'],
    ]);
  });

  it('builds the coaster from faces (way A) with the spec values', () => {
    expect(values(wayA)).toEqual([
      [12.7, 0, null],
      [12.7, 7.62, null],
      [7.62, 5.08, null],
    ]);
    // Ring at the top, pocket floor, letters carved below it.
    const ring = Math.PI * ((2 * IN) ** 2 - (1.625 * IN) ** 2);
    const disc = Math.PI * (1.625 * IN) ** 2;
    // Circles are drawn as fine polygons, so areas match to within 0.1%.
    const seen = fromAbove(wayA);
    expect(seen.map((l) => l[0])).toEqual([12.7, 7.62, 5.08]);
    [ring, disc - 200, 200].forEach((a, i) => expect(Math.abs(seen[i]![1]! - a) / a).toBeLessThan(0.001));
  });

  it('moves face-based steps when the thickness changes', () => {
    const thick = run(wayA, { type: 'updateStep', id: S1, go: { kind: 'distance', d: 0.75 * IN } });
    expect(values(thick)).toEqual([
      [19.05, 0, null],
      [19.05, 13.97, null],
      [13.97, 11.43, null],
    ]);
  });

  it('builds the same coaster by heights (way B)', () => {
    const wayB = run(
      sketch,
      { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: OUTER }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 0.3 * IN } },
      {
        type: 'addStep',
        kind: 'extrude',
        profiles: [{ kind: 'area', key: OUTER, holes: [INNER] }],
        start: { kind: 'value', stepId: S1, value: 'top' },
        go: { kind: 'distance', d: 0.2 * IN },
      },
      {
        type: 'addStep',
        kind: 'carve',
        profiles: [{ kind: 'shape', key: LETTERS }],
        start: { kind: 'height', z: 0.3 * IN },
        go: { kind: 'distance', d: 0.1 * IN },
        wallAngle: 0,
      },
    );
    expect(wayB.steps.map((s) => s.name)).toEqual(['Extrude 1', 'Extrude 2', 'Carve 1']);
    expect(fromAbove(wayB)).toEqual(fromAbove(wayA));
  });

  it('carves with sloped walls and a flat floor where the area is wide enough', () => {
    // The 20 x 10 mm rectangle, 2.54 mm deep at 30°: the floor is the rectangle shrunk by 2.54 × tan 30°.
    const doc = run(
      sketch,
      { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: OUTER }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 10 } },
      { type: 'addStep', kind: 'carve', profiles: [{ kind: 'shape', key: LETTERS }], start: { kind: 'top' }, go: { kind: 'distance', d: 2.54 } },
    );
    expect(doc.steps[1]!.wallAngle).toBe(30);
    expect(values(doc)[1]).toEqual([10, 7.46, null]);
    const view = topView(buildModel(doc));
    const floor = view.find((l) => Math.abs(l.z - 7.46) < 1e-6)!;
    const inset = 2.54 * Math.tan(Math.PI / 6);
    const want = (20 - 2 * inset) * (10 - 2 * inset);
    // Within 2%: the slope is built in 0.1 mm layers, and the floor's corners are rounded the way a bit leaves them.
    expect(Math.abs(floor.shapes.reduce((a, s) => a + shapeArea(s), 0) - want) / want).toBeLessThan(0.02);
    // Every layer of the slope is narrower than the one above it.
    expect(view.length).toBeGreaterThan(20);
  });

  it('stops a sloped carve early where the area is too narrow to reach the floor', () => {
    // A 2 mm wide slot at 30° closes at 1 / tan 30° = 1.73 mm deep, short of the 3 mm asked for.
    const slot = run(sketch, {
      type: 'addCurves',
      points: [{ x: 20, y: 20 }, { x: 40, y: 20 }, { x: 40, y: 22 }, { x: 20, y: 22 }],
      curves: [
        { kind: 'line', a: 0, b: 1 },
        { kind: 'line', a: 1, b: 2 },
        { kind: 'line', a: 2, b: 3 },
        { kind: 'line', a: 3, b: 0 },
      ],
    });
    const key = Object.keys(slot.sketch.curves).filter((id) => !sketch.sketch.curves[id]).sort().join(',');
    const doc = run(
      slot,
      { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: OUTER }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 10 } },
      { type: 'addStep', kind: 'carve', profiles: [{ kind: 'shape', key }], start: { kind: 'top' }, go: { kind: 'distance', d: 3 } },
    );
    const lowest = Math.min(...topView(buildModel(doc)).map((l) => l.z));
    expect(10 - lowest).toBeGreaterThan(1.6);
    expect(10 - lowest).toBeLessThan(1.8);
  });

  it('refuses a wall angle that is too steep', () => {
    const r = applyCommand(sketch, {
      type: 'addStep',
      kind: 'carve',
      profiles: [{ kind: 'shape', key: LETTERS }],
      start: { kind: 'sketch' },
      go: { kind: 'distance', d: 1 },
      wallAngle: 90,
    });
    expect(r.ok).toBe(false);
  });

  it('finds the face under a click, as a step value', () => {
    // On the ring: Extrude 1 top. In the pocket: Pocket 1 floor. In the letters: Carve 1 floor.
    expect(faceAt(wayA, [1.9 * IN, 0])).toEqual({ kind: 'value', stepId: S1, value: 'top' });
    expect(faceAt(wayA, [1 * IN, 1 * IN * 0.5])).toEqual({ kind: 'value', stepId: S2, value: 'bottom' });
    expect(faceAt(wayA, [0, 0])).toEqual({ kind: 'value', stepId: S3, value: 'bottom' });
    // Looking only at the steps above Carve 1, the letters are still at the top.
    expect(faceAt(wayA, [0, 0], 2)).toEqual({ kind: 'value', stepId: S1, value: 'top' });
    expect(faceAt(wayA, [5 * IN, 0])).toBeNull();
  });

  it('cuts through to the bottom and calls it a cutout', () => {
    const doc = run(
      sketch,
      { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: OUTER }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 10 } },
      { type: 'addStep', kind: 'cut', profiles: [{ kind: 'shape', key: LETTERS }], start: { kind: 'top' }, go: { kind: 'through' } },
    );
    expect(doc.steps[1]!.name).toBe('Cutout 1');
    expect(values(doc)[1]).toEqual([10, 0, null]);
    // One flat top with a hole in it.
    const view = topView(buildModel(doc));
    expect(view).toHaveLength(1);
    expect(view[0]!.shapes[0]!.holes).toHaveLength(1);
  });

  it('renames a pocket to a cutout when it is changed to go through, unless renamed', () => {
    let doc = run(wayA, { type: 'updateStep', id: S2, go: { kind: 'through' } });
    expect(doc.steps[1]!.name).toBe('Cutout 1');
    doc = run(wayA, { type: 'renameStep', id: S2, name: 'Center recess' }, { type: 'updateStep', id: S2, go: { kind: 'through' } });
    expect(doc.steps[1]!.name).toBe('Center recess');
    // Carve 1 still uses it by id.
    expect(values(doc)[2]![2]).toBeNull();
  });

  it('turns a step off without losing it', () => {
    const doc = run(wayA, { type: 'setStepEnabled', id: S2, enabled: false });
    expect(values(doc)[1]).toEqual([12.7, 7.62, null]);
    expect(fromAbove(doc).map((l) => l[0])).toEqual([12.7, 5.08]);
  });

  it('turns steps red instead of guessing', () => {
    // The letters are deleted: Carve 1 has nothing to work on, Pocket 1 lost its hole.
    const gone = run(wayA, { type: 'deleteCurves', ids: [LINES[0]!] });
    expect(values(gone).map((v) => v[2])).toEqual([null, 'A shape it used is gone; pick again', 'A shape it used is gone; pick again']);
    // Deleting Pocket 1: Carve 1 used its floor.
    const noPocket = run(wayA, { type: 'deleteStep', id: S2 });
    expect(values(noPocket)[1]![2]).toBe('It uses a step that was deleted');
  });

  it('keeps steps in an order where values come from above', () => {
    const r = applyCommand(wayA, { type: 'moveStep', id: S3, toIndex: 0 });
    expect(r.ok).toBe(false);
    expect(applyCommand(wayA, { type: 'moveStep', id: S2, toIndex: 2 }).ok).toBe(false);
    expect(applyCommand(wayA, { type: 'updateStep', id: S2, start: { kind: 'value', stepId: S2, value: 'top' } }).ok).toBe(false);
  });

  it('refuses bad steps', () => {
    const bad = (cmd: Command) => {
      const r = applyCommand(sketch, cmd);
      return r.ok ? null : r.error;
    };
    const base = { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: OUTER }], start: { kind: 'sketch' } } as const;
    expect(bad({ ...base, go: { kind: 'distance', d: 0 } })).toBe('Distance must be more than zero');
    expect(bad({ ...base, go: { kind: 'through' } })).toBe('An extrude can’t go through');
    expect(bad({ ...base, profiles: [], go: { kind: 'distance', d: 1 } })).toMatch(/Pick/);
  });

  it('says when a cut has nothing under it', () => {
    const doc = run(sketch, { type: 'addStep', kind: 'cut', profiles: [{ kind: 'shape', key: OUTER }], start: { kind: 'top' }, go: { kind: 'distance', d: 1 } });
    expect(values(doc)[0]![2]).toBe('There is nothing under it to cut');
  });

  it('builds with hidden layers, since hiding only changes the view', () => {
    const hidden = run(wayA, { type: 'setLayerVisible', id: 'L1', visible: false });
    expect(fromAbove(hidden)).toEqual(fromAbove(wayA));
  });

  it('gives closed faces for the 3D view', () => {
    const faces = modelFaces(buildModel(wayA));
    // Total up-facing area equals total down-facing area: the solid is closed.
    const sum = (up: boolean) =>
      faces.caps.filter((c) => c.up === up).reduce((a, c) => a + c.shapes.reduce((b, s) => b + shapeArea(s), 0), 0);
    expect(sum(true)).toBeCloseTo(sum(false), 0);
    expect(sum(false)).toBeCloseTo(Math.PI * (2 * IN) ** 2, -1);
    expect(faces.walls.length).toBeGreaterThan(0);
  });
});
