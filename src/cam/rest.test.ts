import { describe, expect, it } from 'vitest';
import { parseDocument, serializeDocument } from '../core/file';
import { unreadSettings } from '../core/unread';
import type { Command } from '../core/commands';
import { createDocument, type BilldDocument, type Toolpath } from '../core/model';
import { findLoops } from '../core/regions';
import { exportGcode, postJob, simPrograms } from './export';
import { planCam, type PlannedRow } from './plan';
import { createGrid, simulate } from './sim';
import { IN, centredStock, rectCommand, run } from './testJobs';

/** A 2" x 1.5" pocket 0.25" deep in 0.75" stock, cut with the 1/4" bit, then the 1/8" one. */
function job(...more: Command[]): BilldDocument {
  let doc = run(createDocument('in'), rectCommand(-1 * IN, -0.75 * IN, 1 * IN, 0.75 * IN), { type: 'setStock', stock: centredStock(4 * IN, { thickness: { kind: 'custom', t: 0.75 * IN } }) });
  const shapes = [findLoops(doc, true)[0]!.key];
  doc = run(doc, { type: 'addToolpath', toolpath: { name: 'Pocket 1', op: 'pocket', toolId: 'em250', direction: 'climb', tabs: 0, enabled: true, shapes, cutDepth: 0.25 * IN } });
  return run(doc, { type: 'setRest', id: doc.toolpaths[0]!.id, toolId: 'em125' }, ...more);
}
const big = (d: BilldDocument) => d.toolpaths.find((t) => !t.rest)!;
const small = (d: BilldDocument) => d.toolpaths.find((t) => t.rest)!;
const change = (d: BilldDocument, t: Toolpath, patch: Partial<Toolpath>) => run(d, { type: 'updateToolpath', id: t.id, patch });
const restRow = (d: BilldDocument) => planCam(d).rows.find((r) => r.spec.rest)!;
/** Length cut at the pocket's floor, mm. */
const cutLength = (r: PlannedRow) => r.moves.reduce((s, m, i) => (m.kind === 'cut' ? s + Math.hypot(m.x - r.moves[i - 1]!.x, m.y - r.moves[i - 1]!.y) : s), 0);

/** The most wood left above the floor anywhere the small bit reaches, and the deepest cut outside the pocket. */
function leftIn(d: BilldDocument): { left: number; gouge: number } {
  const plan = planCam(d);
  const out = postJob(d, plan, 'job');
  if (typeof out === 'string' || typeof plan.stock === 'string') throw new Error(String(out));
  const g = createGrid({ minX: -1.1 * IN, minY: -0.85 * IN, maxX: 1.1 * IN, maxY: 0.85 * IN }, plan.stock.bottom, plan.stock.top, 0.1);
  expect(simulate(g, simPrograms(out), out.zero)).toHaveProperty('moves');
  const floor = plan.stock.top - 0.25 * IN;
  const r = 0.0625 * IN;
  let left = 0;
  let gouge = 0;
  for (let j = 0; j < g.ny; j++)
    for (let i = 0; i < g.nx; i++) {
      const x = Math.abs(g.x0 + i * g.cell) - (IN - r);
      const y = Math.abs(g.y0 + j * g.cell) - (0.75 * IN - r);
      // How far outside the pocket as the small bit leaves it, corners rounded.
      const out = Math.hypot(Math.max(0, x), Math.max(0, y)) + Math.min(0, Math.max(x, y)) - r;
      const h = g.h[j * g.nx + i]!;
      if (out < -0.1) left = Math.max(left, h - floor);
      if (out > 0.1) gouge = Math.max(gouge, plan.stock.top - h);
    }
  return { left, gouge };
}

describe('rest machining', () => {
  it('cuts only the corners the bigger bit left, and finishes the pocket', () => {
    const doc = job();
    const [first, rest] = planCam(doc).rows as [PlannedRow, PlannedRow];
    expect([first.error, rest.error, rest.warning]).toEqual([null, null, undefined]);
    expect(rest.depth).toBeCloseTo(0.25 * IN, 6);
    // Four corners: the bit stays close to them.
    for (const m of rest.moves) if (m.kind === 'cut') {
      expect(Math.abs(m.x)).toBeGreaterThan(0.75 * IN);
      expect(Math.abs(m.y)).toBeGreaterThan(0.5 * IN);
    }
    expect(leftIn(doc).left).toBeLessThan(0.02);
    expect(leftIn(doc).gouge).toBeLessThan(0.02);
    expect(leftIn(change(doc, small(doc), { enabled: false })).left).toBeGreaterThan(6);
    // Every pass is one pass depth at most, and no rapid comes down into the pocket at a new spot.
    const top = 0.75 * IN;
    let last = '';
    for (const m of rest.moves) {
      const spot = `${m.x > 0}${m.y > 0}`;
      if (m.kind === 'rapid' && spot !== last) expect(m.z).toBeGreaterThan(top - 1e-6);
      if (m.kind !== 'rapid') last = spot;
    }
  });

  it('cuts everything itself, in passes, when the bigger bit no longer goes first', () => {
    const doc = job();
    const alone = change(doc, big(doc), { toolId: 'em125' });
    const whole = cutLength(planCam(alone).rows[0]!);
    expect(cutLength(restRow(doc))).toBeLessThan(whole / 5);
    const off = change(doc, big(doc), { enabled: false });
    expect(restRow(off).warning).toBe('Nothing cuts this deep first: it clears the whole pocket');
    expect(cutLength(restRow(off))).toBeGreaterThan(whole * 0.95);
    expect(leftIn(off).left).toBeLessThan(0.02);
  });

  it('follows changes to the bigger bit’s toolpath', () => {
    const doc = job();
    const base = cutLength(restRow(doc));
    // A bigger bit leaves bigger corners; the same bit leaves nothing.
    expect(cutLength(restRow(change(doc, big(doc), { toolId: 'sf1000' })))).toBeGreaterThan(base * 1.5);
    const same = change(doc, big(doc), { toolId: 'em125' });
    expect(restRow(same)).toMatchObject({ error: null, nothing: true, moves: [] });
    expect(exportGcode(same, planCam(same), 'job', 'perBit')).toHaveLength(1);
    // Deeper: the rest goes deeper with it.
    const deeper = change(doc, big(doc), { cutDepth: 0.5 * IN });
    expect(Math.min(...restRow(deeper).moves.map((m) => m.z))).toBeCloseTo(0.25 * IN, 6);
    // Wood left for later stays for the small bit too.
    const leave = restRow(change(doc, big(doc), { leaveSides: 1, leaveBottom: 0.5 }));
    expect(Math.max(...leave.moves.map((m) => m.x))).toBeLessThan(IN - 1 - 0.0625 * IN + 0.01);
    expect(Math.min(...leave.moves.map((m) => m.z))).toBeCloseTo(0.5 * IN + 0.5, 6);
  });

  it('only counts what was cut as deep as each pass', () => {
    // Another pocket over the same place, half as deep, is all that goes first.
    const doc = job();
    const other = run(change(doc, big(doc), { enabled: false }), { type: 'addToolpath', toolpath: { name: 'Shallow', op: 'pocket', toolId: 'em250', direction: 'climb', tabs: 0, enabled: true, shapes: big(doc).shapes!, cutDepth: 0.125 * IN } });
    expect(other.toolpaths.map((t) => t.name)).toEqual(['Pocket 1', 'Shallow', 'Pocket 1 rest']);
    const row = restRow(other);
    const at = (depth: number) => row.moves.filter((m) => m.kind === 'cut' && Math.abs(m.z - (0.75 * IN - depth)) < 1e-6 && Math.abs(m.x) < 0.5 * IN).length;
    // Passes are 1/16": the middle is only cut below the shallow floor.
    expect([at(0.0625 * IN), at(0.125 * IN)]).toEqual([0, 0]);
    expect(at(0.1875 * IN)).toBeGreaterThan(0);
    expect(at(0.25 * IN)).toBeGreaterThan(0);
    expect(leftIn(other).left).toBeLessThan(0.02);
  });

  it('must come after its pocket, and goes with it', () => {
    const doc = job();
    expect(doc.toolpaths.map((t) => t.name)).toEqual(['Pocket 1', 'Pocket 1 rest']);
    const moved = run(doc, { type: 'moveToolpath', id: small(doc).id, to: 0 });
    expect(restRow(moved).error).toBe('Move it below Pocket 1');
    expect(exportGcode(moved, planCam(moved), 'job', 'perBit')).toBe('Pocket 1 rest: Move it below Pocket 1');
    expect(run(doc, { type: 'deleteToolpath', id: big(doc).id }).toolpaths).toEqual([]);
    expect(change(doc, big(doc), { op: 'profileInside' }).toolpaths).toHaveLength(1);
    expect(run(doc, { type: 'setRest', id: big(doc).id, toolId: null }).toolpaths).toHaveLength(1);
    const orphan = { ...doc, toolpaths: [small(doc)] };
    expect(restRow(orphan)).toMatchObject({ error: 'The pocket it follows is gone', moves: [] });
    // A file that ties it to something other than a pocket.
    expect(restRow({ ...doc, toolpaths: [{ ...big(doc), op: 'profileInside' }, small(doc)] }).error).toBe('The pocket it follows is gone');
    expect(restRow({ ...doc, toolpaths: [big(doc), { ...small(doc), rest: small(doc).id }] }).error).toBe('The pocket it follows is gone');
  });

  it('is saved with the job, and its G-code says what goes first', () => {
    const doc = job();
    const text = serializeDocument(doc);
    expect(parseDocument(text).toolpaths).toEqual(doc.toolpaths);
    expect(unreadSettings(text, parseDocument(text))).toEqual([]);
    const files = exportGcode(doc, planCam(doc), 'job', 'perBit');
    if (typeof files === 'string') throw new Error(files);
    expect(files).toHaveLength(2);
    expect(files[0]!.text).not.toContain('first:');
    expect(files[1]!.text).toContain('( Cut Pocket 1 first: this only cuts what it left )');
  });

  it('leaves out what the small bit can’t reach either, and says when it doesn’t fit', () => {
    const doc = job();
    const tiny = run(createDocument('in'), rectCommand(0, 0, 0.1 * IN, IN), { type: 'setStock', stock: doc.stock! });
    const shapes = [findLoops(tiny, true)[0]!.key];
    const slot = run(tiny, { type: 'addToolpath', toolpath: { ...big(doc), shapes } });
    expect(restRow(run(slot, { type: 'setRest', id: slot.toolpaths[0]!.id, toolId: 'em125' })).error).toBe('The bit is too big to fit');
  });
});
