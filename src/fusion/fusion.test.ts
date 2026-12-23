import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applyCommand } from '../core/commands';
import { parseDocument, serializeDocument } from '../core/file';
import { createDocument, type BilldDocument } from '../core/model';
import { openBoard } from '../core/boardCommands';
import { unreadSettings } from '../core/unread';
import { buildModel, topView } from '../core/solid';
import { pointInPolygon } from '../core/regions';
import { areaMm2 } from '../cam/clip';
import { modelOnBoard } from '../cam/boards';
import { planCam } from '../cam/plan';
import { camModel } from '../cam/recognize';
import { modelOnSheet } from '../cam/sheets';
import type { StockBox } from '../cam/stock';
import { HARD_MAPLE, IN, run } from '../cam/testJobs';
import { flatten, type FlatPart } from './flatten';
import { importCommand, layOut, readImport, type ImportChoice, type ImportPart } from './place';
import { parseParts, type FusionBody, type FusionCurve, type FusionFace } from './read';

// Written by the add-in itself from real solids: see fusion-addin/tests.
const text = readFileSync('src/fusion/samples/parts.billdparts', 'utf8');
const file = parseParts(text);
const body = (name: string) => file.bodies.find((b) => (b.component || b.name) === name)!;
const flat = (name: string): FlatPart => {
  const p = flatten(body(name));
  if (typeof p === 'string') throw new Error(`${name}: ${p}`);
  return p;
};
const all = (from: ReturnType<typeof readImport>) => new Set([...from.groups.flatMap((g) => g.parts.map((p) => p.key)), ...from.sketches.map((s) => s.key)]);
const choice = (over: Partial<ImportChoice> = {}): ImportChoice => ({
  picked: new Set(),
  sheets: {},
  spacing: { gap: 0.375 * IN, edge: 0.5 * IN },
  stock: { zZero: 'top', xyZero: { kind: 'anchor', fx: 0, fy: 0 }, safeZ: 5, material: HARD_MAPLE },
  ...over,
});
function bringIn(doc: BilldDocument, over: Partial<ImportChoice> = {}, f = file) {
  const from = readImport(f, doc);
  const cmd = importCommand(doc, from, choice({ picked: all(from), ...over }));
  if (typeof cmd === 'string') throw new Error(cmd);
  return { from, cmd, doc: run(doc, cmd) };
}
const everySheet = (f = file, sheet = { width: 48 * IN, length: 96 * IN }) => Object.fromEntries(readImport(f, createDocument()).groups.map((g) => [g.key, sheet]));

describe('reading a solid as a flat part', () => {
  it('finds a dado, a rabbet and shelf pin holes', () => {
    const p = flat('Side');
    expect([p.width, p.length, p.thickness].map((v) => +(v / IN).toFixed(4))).toEqual([30, 12, 0.75]);
    expect(p.notes).toEqual([]);
    expect(p.pockets.map((k) => [+(k.depth / IN).toFixed(4), k.areas.length])).toEqual([
      [0.25, 1],
      [0.375, 1],
      [0.4, 8],
    ]);
  });

  it('keeps rounded corners as arcs and a round hole as a circle', () => {
    const p = flat('Shelf');
    expect(p.curves.map((c) => c.kind).sort()).toEqual(['arc', 'arc', 'arc', 'arc', 'circle', 'line', 'line', 'line', 'line']);
    expect(p.body).toHaveLength(1);
    expect(p.body[0]!.holes).toHaveLength(1);
  });

  it('puts holes through a pocket floor in both', () => {
    const p = flat('Hinge plate');
    expect(p.body[0]!.holes).toHaveLength(2);
    expect(p.pockets.map((k) => +(k.depth / IN).toFixed(4))).toEqual([0.2, 0.25, 0.4]);
  });

  it('reads spline outlines and elliptical pockets', () => {
    const p = flat('Body blank');
    expect(p.pockets).toHaveLength(1);
    expect(p.curves.every((c) => c.kind === 'bezier')).toBe(true);
  });

  it('leaves eased edges square, at full size, and says so', () => {
    for (const [name, w, l] of [['Eased top', 10, 5], ['Chamfered', 6, 4]] as const) {
      const p = flat(name);
      expect([p.width / IN, p.length / IN].map((v) => +v.toFixed(4))).toEqual([w, l]);
      expect(p.curves.filter((c) => c.kind === 'line')).toHaveLength(4);
      expect(p.notes).toEqual(['Sloped and rounded edges left square']);
    }
    // The countersink's hole is still there, at the size of the hole.
    expect(flat('Eased top').curves.filter((c) => c.kind === 'circle').map((c) => c.kind === 'circle' && +(c.r / IN).toFixed(4))).toEqual([0.1]);
  });

  it('cuts one side of a part with pockets in both, and says so', () => {
    const p = flat('Both sides');
    expect(p.pockets).toHaveLength(1);
    expect(p.notes).toEqual(['Cuts in the bottom left out']);
  });

  it('turns a part over when its pockets face down, without mirroring it', () => {
    const [w, l, t] = [100, 60, 10];
    const line = (a: [number, number], b: [number, number]): FusionCurve => ({ t: 'line', a, b });
    const rect = (x0: number, y0: number, x1: number, y1: number) => [line([x0, y0], [x1, y0]), line([x1, y0], [x1, y1]), line([x1, y1], [x0, y1]), line([x0, y1], [x0, y0])];
    const faces: FusionFace[] = [
      { flat: true, up: true, z: [t, t], edges: rect(0, 0, w, l) },
      { flat: true, up: false, z: [0, 0], edges: [...rect(0, 0, w, l), ...rect(10, 5, 30, 15)] },
      { flat: true, up: false, z: [4, 4], edges: rect(10, 5, 30, 15) },
    ];
    const b: FusionBody = { name: 'P', component: '', only: true, material: '', size: [w, l, t], volume: w * l * t - 20 * 10 * 4, faces };
    const p = flatten(b) as FlatPart;
    expect(p.pockets.map((k) => k.depth)).toEqual([4]);
    // Turned about its length: left and right swap, front stays front.
    const xs = p.curves.flatMap((c) => (c.kind === 'line' ? [c.a, c.b] : [])).filter((q) => q[0] > 1 && q[0] < w - 1);
    expect([Math.min(...xs.map((q) => q[0])), Math.max(...xs.map((q) => q[0])), Math.min(...xs.map((q) => q[1])), Math.max(...xs.map((q) => q[1]))]).toEqual([70, 90, 5, 15]);
  });

  it('refuses a part that doesn’t add up to its volume', () => {
    expect(flatten({ ...body('Side'), volume: body('Side').volume * 1.01 })).toBe('It can’t be read as a flat part');
    const shelf = body('Shelf');
    // A hole that got lost on the way.
    expect(flatten({ ...shelf, faces: shelf.faces.map((f) => ({ ...f, edges: f.edges.filter((e) => e.t !== 'circle') })) })).toBe('It can’t be read as a flat part');
  });
});

describe('bringing parts into a job', () => {
  it('builds the same solids Fusion had', () => {
    const { doc } = bringIn(createDocument());
    const built = buildModel(doc);
    expect(built.steps.filter((s) => s.error)).toEqual([]);
    const got = built.slabs.reduce((v, s) => v + areaMm2(s.paths as never) * (s.z1 - s.z0), 0);
    // Parts with something left out come in a little heavier.
    const exact = file.bodies.filter((b) => !['Eased top', 'Chamfered', 'Both sides'].includes(b.component));
    const { doc: only } = bringIn(createDocument(), {}, { ...file, bodies: exact });
    const vol = buildModel(only).slabs.reduce((v, s) => v + areaMm2(s.paths as never) * (s.z1 - s.z0), 0);
    expect(vol / exact.reduce((v, b) => v + b.volume, 0)).toBeCloseTo(1, 3);
    expect(got).toBeGreaterThan(vol);
  });

  it('names steps after the parts, once each', () => {
    const { doc } = bringIn(createDocument());
    const names = doc.steps.map((s) => s.name);
    expect(names).toEqual(expect.arrayContaining(['Top', 'Side', 'Side Pocket1', 'Side Pocket3', 'Shelf 1', 'Shelf 2']));
    expect(new Set(names.map((n) => n.replace(/ /g, '').toLowerCase())).size).toBe(names.length);
    const again = bringIn(doc).doc.steps.map((s) => s.name);
    expect(new Set(again.map((n) => n.replace(/ /g, '').toLowerCase())).size).toBe(again.length);
  });

  it('makes one stock per thickness and material, each with its own parts on it', () => {
    const { from, doc } = bringIn(createDocument(), { sheets: everySheet() });
    expect(from.groups.map((g) => g.parts.length)).toEqual([1, 8, 1]);
    expect(doc.boards!.map((b) => b.name)).toEqual(['1.000" Maple', '0.750" Plywood', '0.500" MDF']);
    expect(doc.boards![0]!.setup).toBeNull();
    for (const b of doc.boards!) {
      const on = openBoard(doc, b.id);
      const p = planCam(on);
      expect(typeof p.stock, String(p.stock)).toBe('object');
      expect(p.proposals.length).toBeGreaterThan(0);
    }
    // Saved and opened, it is the same job.
    expect(parseDocument(serializeDocument(doc))).toEqual(doc);
  });

  it('leaves the material out of the names when every part has the same one', () => {
    const steel = { ...file, bodies: file.bodies.map((b) => ({ ...b, material: 'Steel' })) };
    expect(bringIn(createDocument(), { sheets: everySheet(steel) }, steel).doc.boards!.map((b) => b.name)).toEqual(['1.000"', '0.750"', '0.500"']);
  });

  it('leaves the job’s own drawing and stock alone', () => {
    const before = bringIn(createDocument(), { sheets: everySheet() }).doc;
    const { doc } = bringIn(before, { sheets: everySheet() });
    for (const [id, c] of Object.entries(before.sketch.curves)) expect(doc.sketch.curves[id]).toEqual(c);
    expect(doc.boards!.map((b) => b.name)).toEqual(['1.000" Maple', '0.750" Plywood', '0.500" MDF', '1.000" Maple 2', '0.750" Plywood 2', '0.500" MDF 2']);
    expect(doc.boards!.find((b) => b.setup === null)!.name).toBe('1.000" Maple 2');
    for (const b of doc.boards!) expect(typeof planCam(openBoard(doc, b.id)).stock).toBe('object');
  });

  it('goes beside stock with variables and two sides, and takes only its zero, safe height and bits', () => {
    const own = run(
      createDocument('in'),
      { type: 'addVariable', name: 'wide', text: '20' },
      { type: 'addVariable', name: 'Side', text: '3' },
      { type: 'setStock', stock: { size: { kind: 'box', minX: 0, minY: 0, maxX: 20 * IN, maxY: 10 * IN }, exprs: { width: 'wide' }, thickness: { kind: 'custom', t: IN }, modelAt: 'top', zZero: 'bottom', xyZero: { kind: 'xy', x: 5, y: 5 }, safeZ: 9, material: HARD_MAPLE, twoSided: { turn: 'leftRight', first: 'top' } } },
    );
    const from = readImport(file, own);
    const cmd = importCommand(own, from, choice({ picked: all(from), sheets: everySheet(), stock: own.stock! }));
    if (typeof cmd === 'string') throw new Error(cmd);
    const doc = run(own, cmd);
    for (const b of doc.boards!.slice(1)) {
      const s = openBoard(doc, b.id).stock!;
      expect(s).toMatchObject({ zZero: 'bottom', xyZero: { kind: 'anchor', fx: 0, fy: 0 }, safeZ: 9 });
      expect([s.exprs, s.twoSided]).toEqual([undefined, undefined]);
      if (s.size.kind !== 'box') throw new Error('not a box');
      expect(s.size.maxX - s.size.minX).toBeCloseTo(48 * IN, 6);
    }
    const saved = serializeDocument(doc);
    expect(parseDocument(saved)).toEqual(doc);
    expect(unreadSettings(saved, doc)).toEqual([]);
  });

  it('is one command, so one undo', () => {
    const { cmd } = bringIn(createDocument(), { sheets: everySheet() });
    expect(cmd.type).toBe('batch');
    expect(applyCommand(createDocument(), cmd).ok).toBe(true);
  });

  it('fills as many sheets as it takes, every part whole on one of them', () => {
    const small = { width: 24 * IN, length: 33 * IN };
    const sheets = everySheet(file, small);
    const { doc, from } = bringIn(createDocument(), { sheets });
    const ply = openBoard(doc, doc.boards!.find((b) => b.name === '0.750" Plywood')!.id);
    expect(ply.sheets!.count).toBeGreaterThan(1);
    const whole = modelOnBoard(ply, camModel(ply));
    let parts = 0;
    for (let k = 0; k < ply.sheets!.count; k++) {
      const on = { ...ply, sheets: { ...ply.sheets!, active: k } };
      const p = planCam(on);
      const s = p.stock as StockBox;
      const m = modelOnSheet(on, whole, s);
      const shapes = topView(m).flatMap((l) => l.shapes.map((x) => x.outer));
      for (const q of shapes.flat()) expect(pointInPolygon(q, [[s.minX, s.minY], [s.maxX, s.minY], [s.maxX, s.maxY], [s.minX, s.maxY]])).toBe(true);
      parts += p.features.filter((f) => f.kind === 'outline').length;
    }
    expect(parts).toBe(from.groups.find((g) => g.material === 'Plywood')!.parts.length);
  });

  it('says which part is too big for the stock', () => {
    const from = readImport(file, createDocument());
    expect(importCommand(createDocument(), from, choice({ picked: all(from), sheets: everySheet(file, { width: 12 * IN, length: 12 * IN }) }))).toMatch(/^\w.* doesn’t fit the .* stock$/);
    expect(importCommand(createDocument(), from, choice())).toBe('Nothing is ticked');
  });

  it('keeps the gap between parts and the edge of the sheet', () => {
    const parts = Array.from({ length: 40 }, (_, i): ImportPart => ({ key: String(i), name: `P${i}`, part: { ...flat('Shelf'), width: 50 + ((i * 37) % 300), length: 40 + ((i * 53) % 500) } }));
    const r = layOut(parts, { width: 600, length: 900 }, { gap: 10, edge: 12 });
    if (typeof r === 'string') throw new Error(r);
    expect(r.spots).toHaveLength(40);
    const boxes = r.spots.map((s) => {
      const [w, l] = s.turned ? [s.part.part.length, s.part.part.width] : [s.part.part.width, s.part.part.length];
      return { sheet: s.sheet, x0: s.x, y0: s.y, x1: s.x + w, y1: s.y + l };
    });
    boxes.forEach((a, i) => {
      expect(Math.min(a.x0, a.y0, 600 - a.x1, 900 - a.y1)).toBeGreaterThanOrEqual(12 - 1e-6);
      for (const b of boxes.slice(i + 1)) if (a.sheet === b.sheet) expect(Math.max(a.x0 - b.x1, b.x0 - a.x1, a.y0 - b.y1, b.y0 - a.y1)).toBeGreaterThanOrEqual(10 - 1e-6);
    });
  });

  it('brings a sketch in on a layer of its own, with nothing built from it', () => {
    const line = (a: [number, number], b: [number, number]): FusionCurve => ({ t: 'line', a, b });
    const f = { ...file, bodies: [], sketches: [{ name: 'Logo', curves: [line([5, 5], [15, 5]), line([15, 5], [15, 9]), line([15, 9.0005], [5, 5]), { t: 'circle', c: [40, 5], r: 3 } as FusionCurve] }] };
    const { doc } = bringIn(createDocument(), {}, f);
    expect(doc.layers[0]!.name).toBe('Logo');
    expect(doc.steps).toEqual([]);
    // Ends a hair apart are joined.
    expect(Object.keys(doc.sketch.curves)).toHaveLength(4);
    expect(Object.keys(doc.sketch.points)).toHaveLength(4);
  });
});

describe('reading the file', () => {
  it('gives plain reasons', () => {
    expect(() => parseParts('{')).toThrow('damaged');
    expect(() => parseParts('{"format":"billdcam"}')).toThrow('Not a file from the Fusion add-in');
    expect(() => parseParts(text.replace('"version":1', '"version":2'))).toThrow('different version');
    expect(() => parseParts(text.replace('"t":"line"', '"t":"wiggle"'))).toThrow('damaged');
    expect(() => parseParts(text.replace('"volume":', '"volume":-'))).toThrow('damaged');
  });
});
