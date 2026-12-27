import { describe, expect, it } from 'vitest';
import type { Stock, Tiling } from '../core/model';
import { createDocument, type BilldDocument, type Material } from '../core/model';
import { parseDocument, serializeDocument } from '../core/file';
import { draw, run, type Job } from '../safety/jobs';
import { circle, rectangle, type Shape } from '../safety/shapes';
import { slideTrouble } from '../safety/tiles';
import { cutJob } from '../safety/verify';
import { exportGcode } from './export';
import { planCam } from './plan';
import { cuttingChange } from '../ai/cutting';
import { readGcode } from './gcode';
import { Playback } from './playback';
import { fromZero, simFaces, simulateJob } from './simulateJob';
import { createGrid } from './sim';
import { cutExtent, stockSides } from './simStock';
import { clipMoves, cutTiles, layoutTiles } from './tiles';
import type { Move } from './moves';
import { stockUnfinished } from './stock';

// Made-up test numbers, not cutting advice.
const cut = { rpm: 18000, feed: 2000, plunge: 600, stepdown: 2, stepover: 0.4 };
const MATERIAL: Material = {
  id: 'm', name: 'Test', pocketTool: 'small', profileTool: 'small',
  tools: [{ id: 'small', name: 'Small', type: 'flat', diameter: 3, flutes: 2, number: 1 }, { id: 'big', name: 'Big', type: 'flat', diameter: 12, flutes: 2, number: 2 }],
  cuts: [{ toolId: 'small', ...cut }, { toolId: 'big', ...cut }], tabWidth: 6, tabHeight: 2,
};

/** Flat shapes on a 600 × 120 board 12 thick, each with the toolpaths given. */
function board(items: readonly { shape: Shape; cuts: readonly Record<string, unknown>[] }[], tiling?: Tiling, more: Partial<Stock> = {}): BilldDocument {
  let doc = createDocument('mm');
  doc = run(doc, { type: 'setStock', stock: { size: { kind: 'box', minX: 0, minY: 0, maxX: 600, maxY: 120 }, thickness: { kind: 'custom', t: 12 }, modelAt: 'top', zZero: 'top', xyZero: { kind: 'anchor', fx: 0, fy: 0 }, safeZ: 5, material: MATERIAL, ...(tiling ? { tiling } : {}), ...more } });
  let n = 0;
  for (const { shape, cuts } of items) {
    const d = draw(doc, shape);
    doc = d.doc;
    for (const c of cuts) doc = run(doc, { type: 'addToolpath', toolpath: { name: `Cut ${++n}`, op: 'pocket', toolId: 'small', direction: 'climb', tabs: 0, enabled: true, shapes: [d.key], cutDepth: 3, ...c } as never });
  }
  return doc;
}
const layoutOf = (doc: BilldDocument) => {
  const t = layoutTiles(doc, planCam(doc));
  if (!t || typeof t === 'string') throw new Error(String(t));
  return t;
};
const issues = (doc: BilldDocument) => {
  const r = cutJob(doc, 'job', 'perBit', () => 0.5);
  return [...r.findings.map((f) => `${f.operation}: ${f.danger} ${f.detail}`), ...slideTrouble({ doc } as Job, r.files)];
};
const long = rectangle(300, 60, 560, 50);

describe('where a job is split', () => {
  it('not at all when the machine reaches', () => {
    const doc = board([{ shape: long, cuts: [{}] }], { axis: 'x', reach: 700 });
    expect(layoutOf(doc).count).toBe(1);
    const { tiling: _t, ...stock } = doc.stock!;
    void _t;
    const plain = run(doc, { type: 'setStock', stock });
    expect(exportGcode(doc, planCam(doc), 'job', 'perBit')).toEqual(exportGcode(plain, planCam(plain), 'job', 'perBit'));
  });

  it('between parts where it can be', () => {
    const parts = [60, 160, 260, 360, 460, 540].map((x) => ({ shape: circle(x, 60, 25), cuts: [{ op: 'profileOutside', cutDepth: 12, tabs: 3 }] }));
    const doc = board(parts, { axis: 'x', reach: 330 });
    const tiles = layoutOf(doc);
    expect(tiles.count).toBe(2);
    const cutIn = cutTiles(doc, planCam(doc), tiles).map((t) => t.operations.length);
    expect(cutIn[0]! + cutIn[1]!).toBe(6);
    expect(issues(doc)).toEqual([]);
  });

  it('slides a round number, away from the end the zero is on', () => {
    const at = (fx: 0 | 1) => layoutOf(board([{ shape: long, cuts: [{}] }], { axis: 'x', reach: 250 }, { xyZero: { kind: 'anchor', fx, fy: 0 } }));
    expect(at(0)).toMatchObject({ dir: 1, count: 3 });
    expect(at(1)).toMatchObject({ dir: -1, count: 3 });
    expect(at(0).step % 5).toBe(0);
    expect(at(0).seams[0]).toBeLessThan(at(0).seams[1]!);
    expect(at(1).seams[0]).toBeGreaterThan(at(1).seams[1]!);
  });

  it.each<[string, Tiling, Partial<Stock>]>([
    ['The machine can’t reach X/Y zero', { axis: 'x', reach: 200 }, { xyZero: { kind: 'anchor', fx: 0.5, fy: 0 } }],
    ['The machine can’t reach the end position', { axis: 'x', reach: 200 }, { endAt: { x: 500, y: 0, z: 20 } }],
    ['The machine travel is too short', { axis: 'x', reach: 4 }, {}],
    ['A pin is inside', { axis: 'x', reach: 300, pins: { diameter: 6, end: 60, near: 60, far: 8, into: 5 } }, {}],
    ['No end mill fits', { axis: 'x', reach: 300, pins: { diameter: 2, end: 10, near: 6, far: 8, into: 5 } }, {}],
    ['The bit would hit a pin', { axis: 'x', reach: 300, pins: { diameter: 6, end: 10, near: 32, far: 8, into: 5 } }, {}],
  ])('says why it can’t be: %s', (why, tiling, more) => {
    const profile = why.includes('inside') || why.includes('hit') ? { op: 'profileOutside', cutDepth: 12, toolId: 'big' } : {};
    const doc = board([{ shape: long, cuts: [profile] }], tiling, more);
    const plan = planCam(doc);
    expect(plan.rows[0]!.error).toBeNull();
    expect(layoutTiles(doc, plan)).toContain(why);
    expect(exportGcode(doc, plan, 'job', 'perBit')).toContain(why);
  });

  it('refuses a two-sided board and waits for the travel to be typed', () => {
    const stock = board([]).stock!;
    expect(planCam(board([], { axis: 'x', reach: 300 }, { twoSided: { turn: 'leftRight', first: 'top' } })).stock).toContain('Two-sided');
    expect(stockUnfinished({ ...stock, tiling: { axis: 'x', reach: NaN } })).toBe(true);
  });
});

describe('what is cut', () => {
  const pins = { diameter: 6.35, end: 10, near: 8, far: 12, into: 6 };
  it.each([undefined, pins])('a wide bit following a narrow one across the seam finds its wood gone (pins %o)', (p) => {
    const doc = board([{ shape: long, cuts: [{ cutDepth: 6, bottomFinish: { passes: 2, leave: 1, stepover: 0.3 } }, { startDepth: 6, cutDepth: 2, toolId: 'big' }, { op: 'profileInside', cutDepth: 8, sideFinish: { passes: 2, step: 0.3 } }] }], { axis: 'x', reach: 330, ...(p ? { pins: p } : {}) });
    expect(layoutOf(doc).count).toBe(2);
    expect(issues(doc)).toEqual([]);
  });

  it('a file for each tile and bit, each from a zero further along', () => {
    const doc = board([{ shape: long, cuts: [{}, { op: 'profileInside', toolId: 'big' }] }], { axis: 'x', reach: 330 });
    const files = exportGcode(doc, planCam(doc), 'sign', 'perBit');
    if (typeof files === 'string') throw new Error(files);
    expect(files.map((f) => f.name)).toEqual(['sign-tile-1-of-2-1-small.tap', 'sign-tile-1-of-2-2-big.tap', 'sign-tile-2-of-2-1-small.tap', 'sign-tile-2-of-2-2-big.tap']);
  });

  it('simulates as the finished board', () => {
    const doc = board([{ shape: long, cuts: [{}] }], { axis: 'x', reach: 330 });
    const { tiling: _t, ...stock } = doc.stock!;
    void _t;
    const plain = run(doc, { type: 'setStock', stock });
    const [a, b] = [doc, plain].map((d) => simulateJob(d, planCam(d), 'job', 1));
    if (typeof a === 'string' || typeof b === 'string') throw new Error('not simulated');
    expect(Math.max(...a!.grid.h.map((h, i) => Math.abs(h - b!.grid.h[i]!)))).toBeLessThan(0.01);
  });

  it('plays the tiles one after another on one board', () => {
    const doc = board([{ shape: long, cuts: [{}] }], { axis: 'x', reach: 330 });
    const plan = planCam(doc);
    const [faces, whole] = [simFaces(doc, plan, 'job'), simulateJob(doc, plan, 'job', 1)];
    if (typeof faces === 'string' || typeof whole === 'string') throw new Error('not simulated');
    expect(faces).toHaveLength(1);
    const sides = stockSides(faces[0]!.stock);
    const files = faces[0]!.files.map((f) => ({ ...f, motion: readGcode(f.text, 'mm', f.name), bits: [f.bit] }));
    const play = new Playback(createGrid(sides, sides.bottom, sides.top, 1), files);
    expect(play.parts.map((p) => p.name.slice(0, 8))).toEqual(['Tile 1: ', 'Tile 2: ']);
    expect(play.hits).toEqual([]);
    const { step } = layoutOf(doc);
    play.seek(play.parts[1]!.start + 1);
    expect(Math.abs(play.now().zero.x)).toBeCloseTo(step);
    play.seek(play.duration);
    const done = fromZero(plan, whole).grid;
    expect(play.grid.h.length).toBe(done.h.length);
    expect(play.grid.h.filter((h, i) => Math.abs(h - done.h[i]!) > 0.02).length / done.h.length).toBeLessThan(0.001);
    // And the second tile isn't taken for a cut past the first one's end.
    const cut = cutExtent(files)!;
    expect(cut.max[0]! - cut.min[0]!).toBeGreaterThan(step);
    expect(cut.min[0]).toBeGreaterThan(sides.minX);
    expect(cut.max[0]).toBeLessThan(sides.maxX);
  });

  it('is not for an AI to change', () => {
    const doc = board([{ shape: long, cuts: [{}] }], { axis: 'x', reach: 330 });
    const longer = run(doc, { type: 'setStock', stock: { ...doc.stock!, tiling: { axis: 'x', reach: 400 } } });
    expect(cuttingChange(doc, longer).own).toEqual([expect.stringContaining('Machine travel')]);
  });

  it('is kept in the job file', () => {
    for (const p of [undefined, pins]) {
      const doc = board([], { axis: 'y', reach: 330, ...(p ? { pins: p } : {}) });
      expect(parseDocument(serializeDocument(doc)).stock!.tiling).toEqual(doc.stock!.tiling);
    }
  });
});

describe('one path cut at a seam', () => {
  const how = { top: 0, safe: 5, r: 3, stepdown: 2, ramp: {} };
  const m = (kind: Move['kind'], x: number, z: number): Move => ({ kind, x, y: 0, z });
  // There and back at two depths, 0 to 100.
  const path = [m('rapid', 0, 5), m('rapid', 0, 1), m('plunge', 0, -2), m('cut', 100, -2), m('cut', 0, -2), m('plunge', 0, -4), m('cut', 100, -4)];
  const x = (p: { x: number }) => p.x;
  it('first tile: ramps back into the wood at the seam', () => {
    const got = clipMoves(path, x, [[-Infinity, 60]], how);
    expect(Math.max(...got.map((p) => p.x))).toBe(60);
    // Coming back at the same depth the wood is gone, so it goes straight down.
    expect(got.filter((p) => p.kind === 'ramp')).toEqual([]);
    // From the far end, the first cut in this tile starts at the seam.
    const fresh = clipMoves([m('rapid', 100, 1), m('plunge', 100, -2), m('cut', 0, -2)], x, [[-Infinity, 60]], how);
    expect(fresh.some((p) => p.kind === 'ramp')).toBe(true);
    expect(fresh.filter((p) => p.kind === 'plunge').every((p) => p.z >= -1e-9 || Math.abs(p.z + 2) < 1e-9)).toBe(true);
  });
  it('goes straight down a pass at a time where it can’t ramp', () => {
    const got = clipMoves([m('rapid', 100, 1), m('plunge', 100, -5), m('cut', 0, -5)], x, [[-Infinity, 60]], { ...how, ramp: null });
    const down = got.filter((p) => p.kind === 'plunge').map((p) => p.z);
    expect(down).toHaveLength(3);
    down.forEach((z, i) => expect(z).toBeCloseTo((-5 * (i + 1)) / 3));
  });
  it('keeps a finishing feed of its own, going in at the seam too', () => {
    const own = path.map((p) => (p.kind === 'rapid' ? p : { ...p, feed: 700 }));
    for (const share of [[-Infinity, 60], [60, Infinity]] as const) expect(clipMoves(own, x, [share], how).filter((p) => p.kind !== 'rapid').every((p) => p.feed === 700)).toBe(true);
    expect(clipMoves(path, x, [[60, Infinity]], how).some((p) => 'feed' in p)).toBe(false);
  });
  it('next tile: feeds down where the last one cut', () => {
    const got = clipMoves(path, x, [[60, Infinity]], how);
    expect(Math.min(...got.map((p) => p.x))).toBe(60);
    expect(got.some((p) => p.kind === 'ramp')).toBe(false);
    expect(got.filter((p) => p.kind === 'rapid').every((p) => p.z >= 1)).toBe(true);
  });
});
