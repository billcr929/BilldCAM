import { describe, expect, it } from 'vitest';
import { openBoard } from '../core/boardCommands';
import type { Command } from '../core/commands';
import { plugBoard } from '../core/inlayCommands';
import { createDocument, type BilldDocument } from '../core/model';
import { findLoops } from '../core/regions';
import { exportBoards } from './export';
import { plugArt } from './inlayPlan';
import { inlayProblem, planCam } from './plan';
import { boardSpan, stockRect } from './stock';
import { centredStock, rectCommand, run } from './testJobs';

const add = (doc: BilldDocument, kind: 'v' | 'straight', over: object = {}): BilldDocument =>
  run(doc, { type: 'addInlay', kind, shapes: findLoops(doc, true).map((l) => l.key), pocketDepth: 5, glueGap: 0.5, sawGap: 2, clearance: 0.1, thickness: 12, ...over });
/** A right-angled triangle, so its mirror image can be told apart. */
const triangle: Command = { type: 'addCurves', points: [{ x: -20, y: -10 }, { x: 20, y: -10 }, { x: -20, y: 10 }], curves: [0, 1, 2].map((a) => ({ kind: 'line' as const, a, b: (a + 1) % 3 })) };
const start = (...cmds: Command[]) => run(createDocument('mm'), ...cmds, { type: 'setStock', stock: centredStock(150, { thickness: { kind: 'custom', t: 19 } }) });
const plugOf = (doc: BilldDocument) => openBoard(doc, plugBoard(doc, doc.inlays![0]!.id)!.id);
const rectOf = (doc: BilldDocument) => {
  const r = stockRect(doc, doc.stock!);
  if (typeof r === 'string') throw new Error(r);
  return r;
};
/** Every stock's files. */
const gcode = (doc: BilldDocument) => {
  const f = exportBoards(doc, 'x', 'perBit');
  if (typeof f === 'string') throw new Error(f);
  return f;
};

describe('the plug’s stock', () => {
  it('stands to the right of the others, big enough for the art', () => {
    const doc = add(start(triangle), 'v');
    const rect = rectOf(plugOf(doc));
    const work = boardSpan(doc, doc.boards![0]!);
    if (typeof work === 'string') throw new Error(work);
    expect(rect.minX).toBeGreaterThan(work.maxX + 25);
    expect(rect.minY).toBe(work.minY);
    expect(rect.maxX - rect.minX).toBeGreaterThan(40 + 2 * 12.7);
  });

  it('shows the art mirrored for a V-carve, the right way round for an insert', () => {
    const corner = (doc: BilldDocument) => {
      const [{ lines }] = plugArt(doc) as [ReturnType<typeof plugArt>[number]];
      const top = [...lines[0]!].sort((a, b) => b[1] - a[1])[0]!;
      const r = rectOf(plugOf(doc));
      return top[0] - (r.minX + r.maxX) / 2;
    };
    expect(corner(add(start(triangle), 'v'))).toBeCloseTo(20, 3);
    expect(corner(add(start(triangle), 'straight'))).toBeCloseTo(-20, 3);
  });
});

describe('living halves', () => {
  it.each(['v', 'straight'] as const)('moving the art moves the pocket and leaves the plug alone: %s', (kind) => {
    const doc = add(start(triangle), kind);
    const ids = Object.keys(doc.sketch.curves);
    const moved = run(doc, { type: 'transformCurves', ids, m: [1, 0, 0, 1, 7, 3] });
    const [a, b] = [gcode(doc), gcode(moved)];
    expect(b.map((f) => f.name)).toEqual(a.map((f) => f.name));
    const same = a.map((f, i) => f.text === b[i]!.text);
    const plugFile = a.map((f) => /plug|insert/.test(f.name));
    expect(same).toEqual(plugFile);
  });

  it('making the art bigger grows both halves and the plug’s stock', () => {
    const doc = add(start(rectCommand(-15, -10, 15, 10)), 'v');
    const ids = Object.keys(doc.sketch.curves);
    const big = run(doc, { type: 'transformCurves', ids, m: [1.5, 0, 0, 1.5, 0, 0] });
    const w = (d: BilldDocument) => rectOf(plugOf(d)).maxX - rectOf(plugOf(d)).minX;
    expect(w(big) - w(doc)).toBeCloseTo(15, 3);
    gcode(big).forEach((f, i) => expect(f.text).not.toBe(gcode(doc)[i]!.text));
  });

  it('one setting changes what both halves cut', () => {
    const doc = add(start(triangle), 'v');
    const deeper = run(doc, { type: 'updateInlay', id: doc.inlays![0]!.id, patch: { pocketDepth: 6 } });
    const depth = (d: BilldDocument, op: string) => planCam(d).rows.find((r) => r.spec.op === op)!.depth;
    expect([depth(doc, 'vcarve'), depth(plugOf(doc), 'vcarve')]).toEqual([5, 6.5]);
    expect([depth(deeper, 'vcarve'), depth(plugOf(deeper), 'vcarve')]).toEqual([6, 7.5]);
  });
});

describe('what stops a half', () => {
  it('says so', () => {
    const problem = (kind: 'v' | 'straight', over: object, ...cmds: Command[]) => {
      const doc = add(start(...cmds), kind, over);
      return inlayProblem(doc, doc.inlays![0]!.id);
    };
    expect(problem('v', {}, triangle)).toBeNull();
    expect(problem('straight', {}, triangle)).toBeNull();
    expect(problem('v', { pocketDepth: 25 }, triangle)).toMatch(/deeper than the stock/);
    expect(problem('v', { thickness: 5 }, triangle)).toMatch(/too thin/);
    expect(problem('straight', { thickness: 3 }, triangle)).toMatch(/thinner than the pocket/);
    expect(problem('straight', {}, rectCommand(0, 0, 40, 2))).toMatch(/too big for this shape/);
  });

  it('keeps the clearing of a shape too narrow for its bit, with nothing to cut', () => {
    const doc = add(start(rectCommand(0, 0, 40, 6)), 'v');
    const row = planCam(doc).rows.find((r) => r.toolpath?.clears)!;
    expect(row).toMatchObject({ nothing: true, error: null, moves: [] });
    expect(gcode(doc).some((f) => f.text.includes('pocket clearing'))).toBe(false);
  });

  it('fits as many tabs as a small insert has room for', () => {
    const doc = add(start(rectCommand(0, 0, 14, 14)), 'straight');
    expect(inlayProblem(doc, doc.inlays![0]!.id)).toBeNull();
  });
});
