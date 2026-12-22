import { describe, expect, it } from 'vitest';
import { depthsForShapes, planCam } from '../cam/plan';
import { IN, centredStock, coasterSketch, coasterWayA, run } from '../cam/testJobs';
import { applyCommand, type Command } from './commands';
import { parseDocument, serializeDocument } from './file';
import { createDocument, type BilldDocument } from './model';
import { buildModel } from './solid';
import { DocumentStore } from './store';

const add = (name: string, text: string, kind?: 'length' | 'number'): Command => ({ type: 'addVariable', name, text, ...(kind ? { kind } : {}) });
const error = (doc: BilldDocument, cmd: Command) => {
  const r = applyCommand(doc, cmd);
  return r.ok ? null : r.error;
};
const idOf = (doc: BilldDocument, name: string) => doc.variables.find((v) => v.name === name)!.id;
const worth = (doc: BilldDocument, name: string) => doc.variables.find((v) => v.name === name)!.value;
const set = (doc: BilldDocument, name: string, text: string): Command => ({ type: 'updateVariable', id: idOf(doc, name), text });

/** The coaster with its height, pocket depth and stock margin set from variables. */
function coaster(): BilldDocument {
  const { doc, outer, inner } = coasterSketch();
  return run(
    doc,
    add('thick', '0.5'),
    add('floor', 'thick - 0.3'),
    { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: outer }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 1 }, exprs: { d: 'thick' } },
    { type: 'addStep', kind: 'cut', profiles: [{ kind: 'shape', key: inner }], start: { kind: 'top' }, go: { kind: 'distance', d: 1 }, exprs: { d: 'floor' } },
    { type: 'setStock', stock: centredStock(5 * IN, { size: { kind: 'shape', key: outer, margin: 1 }, exprs: { margin: 'thick' } }) },
  );
}

describe('variables', () => {
  it('holds lengths, plain numbers and values worked out from others', () => {
    const doc = run(createDocument('in'), add('wall', '0.375'), add('parts', '3', 'number'), add('total', 'wall * parts'), add('double', 'parts * 2'));
    expect(worth(doc, 'wall')).toBeCloseTo(9.525);
    expect(worth(doc, 'total')).toBeCloseTo(28.575);
    expect(doc.variables.map((v) => v.kind)).toEqual(['length', 'number', 'length', 'length']);
    const next = run(doc, set(doc, 'wall', '1/2'));
    expect(worth(next, 'total')).toBeCloseTo(38.1);
  });
  it('refuses names that can’t be used', () => {
    const doc = run(coasterWayA(), add('wall', '0.375'));
    expect(error(doc, add('my wall', '1'))).toBe('No spaces in names');
    expect(error(doc, add('2wall', '1'))).toBe('Names start with a letter');
    expect(error(doc, add('wall-2', '1'))).toBe('Use only letters, numbers and _ in names');
    expect(error(doc, add('WALL', '1'))).toBe('wall already exists');
    for (const n of ['Stock', 'in', 'Pocket1', 'Extrude9']) expect(error(doc, add(n, '1'))).toBe(`${n} is kept for BilldCAM`);
    expect(error(doc, { type: 'renameStep', id: doc.steps[0]!.id, name: 'Wall' })).toBe('Wall is already a variable');
    const renamed = run(doc, { type: 'renameStep', id: doc.steps[0]!.id, name: 'Disc' });
    expect(error(renamed, add('disc', '1'))).toBe('disc is already a feature');
  });
  it('refuses variables that go round in a circle', () => {
    const doc = run(createDocument('in'), add('a', '1'), add('b', 'a * 2'));
    expect(error(doc, set(doc, 'a', 'b + 1'))).toBe('a can’t use itself');
    expect(error(doc, set(doc, 'a', 'a + 1'))).toBe('a can’t use itself');
  });
  it('switches between a length and a plain number', () => {
    const doc = run(createDocument('in'), add('n', '3'));
    const num = run(doc, { type: 'updateVariable', id: idOf(doc, 'n'), kind: 'number' });
    expect(worth(num, 'n')).toBeCloseTo(3);
    const back = run(num, { type: 'updateVariable', id: idOf(doc, 'n'), kind: 'length' });
    expect(worth(back, 'n')).toBeCloseTo(76.2);
  });
});

describe('what uses variables', () => {
  it('rebuilds steps and stock when a variable changes, as one undo step', () => {
    const store = new DocumentStore(coaster());
    expect(buildModel(store.getDocument()).zMax).toBeCloseTo(0.5 * IN);
    expect(store.dispatch(set(store.getDocument(), 'thick', '0.75'))).toBeNull();
    const doc = store.getDocument();
    expect(buildModel(doc).zMax).toBeCloseTo(0.75 * IN);
    expect(doc.steps[1]!.go).toEqual({ kind: 'distance', d: expect.closeTo(0.45 * IN) });
    expect(doc.stock!.size).toMatchObject({ margin: expect.closeTo(0.75 * IN) });
    store.undo();
    expect(buildModel(store.getDocument()).zMax).toBeCloseTo(0.5 * IN);
  });
  it('refuses a value that something using it can’t take, and changes nothing', () => {
    const doc = coaster();
    expect(error(doc, set(doc, 'thick', '0.3'))).toBe('Pocket1: Distance must be more than zero');
    expect(error(doc, { type: 'updateVariable', id: idOf(doc, 'thick'), kind: 'number' })).toMatch(/not a length/);
    expect(error(doc, { type: 'updateStep', id: doc.steps[0]!.id, exprs: { d: 'nope' } })).toBe('Extrude1: Distance: No value called nope');
  });
  it('can’t delete a variable in use, and renames it everywhere', () => {
    const doc = coaster();
    expect(error(doc, { type: 'deleteVariable', id: idOf(doc, 'thick') })).toBe('thick is used by floor, Extrude1, Stock');
    const next = run(doc, { type: 'updateVariable', id: idOf(doc, 'thick'), name: 'height' });
    expect(next.variables[1]!.expr).toBe('height - 0.3');
    expect(next.steps[0]!.exprs).toEqual({ d: 'height' });
    expect(next.stock!.exprs).toEqual({ margin: 'height' });
    const spare = run(doc, add('spare', '1'));
    expect(error(spare, { type: 'deleteVariable', id: idOf(spare, 'spare') })).toBeNull();
  });
  it('keeps every size when the job’s units change', () => {
    const doc = coaster();
    const mm = run(doc, { type: 'setUnits', units: 'mm' });
    expect(mm.variables[1]!.expr).toBe('thick - 0.3in');
    expect(worth(mm, 'floor')).toBeCloseTo(worth(doc, 'floor'), 9);
    expect(buildModel(mm).zMax).toBeCloseTo(buildModel(doc).zMax!, 9);
    const back = run(mm, { type: 'setUnits', units: 'in' });
    expect(worth(back, 'floor')).toBeCloseTo(worth(doc, 'floor'), 9);
  });
  it('a plain number replaces the equation', () => {
    const doc = coaster();
    const next = run(doc, { type: 'updateStep', id: doc.steps[0]!.id, go: { kind: 'distance', d: 20 } });
    expect(next.steps[0]!.exprs).toBeUndefined();
    expect(run(next, set(next, 'thick', '1')).steps[0]!.go).toEqual({ kind: 'distance', d: 20 });
  });
  it('sets every side of a stock rectangle', () => {
    const doc = run(coasterWayA(), add('w', '6'), {
      type: 'setStock',
      stock: centredStock(5 * IN, { thickness: { kind: 'custom', t: 20 }, exprs: { width: 'w', length: 'w / 2 + 2', x: '-w / 2', thickness: 'w / 8', safeZ: 'w / 12' } }),
    });
    expect(doc.stock).toMatchObject({ thickness: { kind: 'custom', t: expect.closeTo(0.75 * IN) }, safeZ: expect.closeTo(0.5 * IN) });
    const { size } = doc.stock!;
    if (size.kind !== 'box') throw new Error('not a box');
    expect([size.minX, size.maxX, size.minY, size.maxY].map((v) => +(v / IN).toFixed(6))).toEqual([-3, 3, -2.5, 2.5]);
  });
});

describe('toolpaths with variables', () => {
  const job = () => {
    const doc = run(coaster(), add('pass', '0.1'), add('speed', '12000', 'number'), add('fast', '80'));
    const inner = doc.steps[1]!.profiles[0]!.key;
    return run(doc, {
      type: 'addToolpath',
      toolpath: {
        name: 'Recess', op: 'pocket', toolId: 'em250', direction: 'climb', tabs: 0, enabled: true, shapes: [inner],
        cutDepth: 1, cutDepthExpr: 'floor', stepdown: 1, rpm: 1, feed: 1, sideFinish: { passes: 1, step: 1, reverse: false },
        exprs: { stepdown: 'Pocket1.depth / 2', rpm: 'speed', feed: 'fast', 'side.step': 'pass / 10' },
      },
    });
  };
  it('cuts with the numbers its equations give, including the model’s values', () => {
    const doc = job();
    const row = planCam(doc).rows[0]!;
    expect(row.error).toBeNull();
    expect(row.depth).toBeCloseTo(0.2 * IN);
    expect(row.cut).toMatchObject({ rpm: 12000, feed: expect.closeTo(80 * IN), stepdown: expect.closeTo(0.1 * IN) });
    expect(row.spec.sideFinish!.step).toBeCloseTo(0.01 * IN);
    const next = run(doc, set(doc, 'thick', '0.6'));
    expect(planCam(next).rows[0]!.cut!.stepdown).toBeCloseTo(0.15 * IN);
    const mm = run(doc, { type: 'setUnits', units: 'mm' });
    expect(planCam(mm).rows[0]!.moves).toEqual(row.moves);
  });
  it('says which number is wrong instead of cutting', () => {
    const doc = job();
    expect(planCam(run(doc, set(doc, 'speed', '-5'))).rows[0]!.error).toBe('Spindle speed must be more than zero');
    expect(planCam(run(doc, { type: 'deleteStep', id: doc.steps[1]!.id })).rows[0]!.error).toBe('Pass depth: No value called Pocket1.depth');
  });
  it('follows a renamed step', () => {
    const doc = job();
    const next = run(doc, { type: 'renameStep', id: doc.steps[1]!.id, name: 'Recess floor' });
    expect(next.toolpaths[0]!.exprs!.stepdown).toBe('Recessfloor.depth / 2');
    expect(planCam(next).rows[0]!.error).toBeNull();
    expect(error(doc, { type: 'renameStep', id: doc.steps[1]!.id, name: 'Recess #2' })).toBe('Pocket1 is used by Recess; use only letters, numbers and _');
  });
  it('clears an equation with its number, and saves plain numbers to the bit', () => {
    const doc = job();
    const id = doc.toolpaths[0]!.id;
    expect(run(doc, { type: 'updateToolpath', id, patch: { rpm: 9000 } }).toolpaths[0]!.exprs).not.toHaveProperty('rpm');
    expect(run(doc, { type: 'updateToolpath', id, patch: { sideFinish: undefined } }).toolpaths[0]!.exprs).not.toHaveProperty('side.step');
    const { rpm, feed, stepdown } = planCam(doc).rows[0]!.spec;
    const saved = run(doc, { type: 'saveToBit', id, numbers: { rpm: rpm!, feed: feed!, stepdown: stepdown! } });
    expect(saved.stock!.material.cuts.find((c) => c.toolId === 'em250')).toMatchObject({ rpm: 12000, feed: expect.closeTo(80 * IN) });
    expect(saved.toolpaths[0]!.exprs).toEqual({ 'side.step': 'pass / 10' });
  });
  it('opens depth equations that name their units beside them', () => {
    const doc = run(job(), { type: 'setUnits', units: 'mm' });
    const old = JSON.parse(serializeDocument(doc)) as { toolpaths: Record<string, unknown>[] };
    Object.assign(old.toolpaths[0]!, { cutDepthExpr: 'Pocket1.depth - 0.05', cutDepthUnits: 'in' });
    const opened = parseDocument(JSON.stringify(old));
    expect(opened.toolpaths[0]).toMatchObject({ cutDepthExpr: 'Pocket1.depth - 0.05in' });
    expect(opened.toolpaths[0]).not.toHaveProperty('cutDepthUnits');
    expect(planCam(opened).rows[0]!.depth).toBeCloseTo(0.15 * IN);
  });
  it('saves and opens, and older files open with no variables', () => {
    const doc = job();
    expect(parseDocument(serializeDocument(doc))).toEqual(doc);
    const { variables: _none, ...old } = JSON.parse(serializeDocument(createDocument())) as Record<string, unknown>;
    expect(parseDocument(JSON.stringify(old)).variables).toEqual([]);
    // Edited by hand: the numbers follow the equations.
    const text = serializeDocument(doc).replace('"value": 12.7', '"value": 25.4');
    expect(parseDocument(text).steps[0]!.go).toEqual({ kind: 'distance', d: 25.4 });
    expect(() => parseDocument(serializeDocument(doc).replace('"d": "thick"', '"d": "thin"'))).toThrow('Extrude1: Distance: No value called thin');
  });
});

describe('feature names in equations', () => {
  const stocked = (doc: BilldDocument) => run(doc, { type: 'setStock', stock: centredStock(5 * IN) });
  const rename = (doc: BilldDocument, at: number, name: string): Command => ({ type: 'renameStep', id: doc.steps[at]!.id, name });
  const depths = (doc: BilldDocument) => depthsForShapes(doc, planCam(doc), [doc.steps[1]!.profiles[0]!.key]);
  it('fills in a plain depth when equations can’t read the name', () => {
    const doc = stocked(coasterWayA());
    expect(depths(doc)).toEqual({ cutDepthExpr: 'Pocket1.depth' });
    expect(depths(run(doc, rename(doc, 1, 'Drip-tray')))).toEqual({ cutDepth: expect.closeTo(0.2 * IN) });
  });
  it('refuses names that differ only by spaces or capitals', () => {
    const doc = coasterWayA();
    for (const n of ['Pocket 1', 'pocket1', 'Stock']) expect(error(doc, rename(doc, 0, n))).toBe(`${n} is already used`);
    expect(error(doc, rename(doc, 1, 'Pocket 1'))).toBeNull();
  });
  it('guesses neither when an older job has two alike', () => {
    const doc = stocked(coasterWayA());
    const alike = { ...doc, steps: [{ ...doc.steps[0]!, name: 'Pocket 1' }, doc.steps[1]!] };
    const used = run(alike, { type: 'addToolpath', toolpath: { name: 'T', op: 'pocket', toolId: 'em250', direction: 'climb', tabs: 0, enabled: true, shapes: [doc.steps[1]!.profiles[0]!.key], cutDepthExpr: 'Pocket1.depth' } });
    expect(planCam(used).rows[0]!.error).toBe('Cut depth: No value called Pocket1.depth');
    expect(depths(alike)).toEqual({ cutDepth: expect.closeTo(0.2 * IN) });
  });
});
