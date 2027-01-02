// V-carve toolpaths as the panel makes them: from picked shapes to a plan.

import { describe, expect, it } from 'vitest';
import type { ToolpathSpec } from '../core/camCommands';
import { bitFor } from '../core/camCommands';
import { parseDocument, serializeDocument } from '../core/file';
import { createDocument, type BilldDocument, type OpKind, type Stock } from '../core/model';
import { findLoops, loopAt, loopsOf, loopsWithin } from '../core/regions';
import { postJob, simPrograms } from './export';
import { rampFeed } from './moves';
import { planCam } from './plan';
import { createGrid, simulate } from './sim';
import { HARD_MAPLE, IN, centredStock, rectCommand, run } from './testJobs';

/** A 3" x 2" frame 1/4" wide, with a 1/2" square inside it. */
function art(stock: Partial<Stock> = {}): { doc: BilldDocument; frame: string[]; inner: string; square: string } {
  let doc = run(createDocument('in'), rectCommand(-1.5 * IN, -IN, 1.5 * IN, IN), rectCommand(-1.25 * IN, -0.75 * IN, 1.25 * IN, 0.75 * IN), rectCommand(-0.25 * IN, -0.25 * IN, 0.25 * IN, 0.25 * IN));
  doc = run(doc, { type: 'setStock', stock: centredStock(5 * IN, { thickness: { kind: 'custom', t: 0.594 * IN }, ...stock }) });
  const [outer, inner, square] = [...findLoops(doc, true)].sort((a, b) => b.area - a.area).map((l) => l.key) as [string, string, string];
  return { doc, frame: [outer, inner], inner, square };
}

function add(doc: BilldDocument, op: OpKind, shapes: string[], over: Partial<ToolpathSpec> = {}): BilldDocument {
  const toolId = bitFor(op, doc.stock!.material);
  return run(doc, { type: 'addToolpath', toolpath: { name: op, op, toolId, direction: 'climb', tabs: 0, enabled: true, shapes, ...over } });
}

const slope60 = Math.tan(Math.PI / 6);

describe('V-carve toolpaths', () => {
  it('goes as deep as the picked art needs, with the first V-bit', () => {
    const { doc, frame } = art();
    const [row] = planCam(add(doc, 'vcarve', frame)).rows;
    expect(row!.error).toBeNull();
    expect(row!.tool!.angle).toBe(60);
    // Widest at the frame's corners, where the inner corner is a point.
    expect(row!.depth).toBeCloseTo(((2 - Math.SQRT2) * 0.25 * IN) / slope60, 2);
    expect(row!.through).toBe(false);
    expect(row!.seconds).toBeGreaterThan(0);
  });

  it('takes the pass depth as typed, even passes, or one pass', () => {
    const { doc, frame } = art();
    const firstPass = (over: Partial<ToolpathSpec>) => {
      const [row] = planCam(add(doc, 'vcarve', frame, { stepdown: 2, ...over })).rows;
      expect(row!.error).toBeNull();
      const lifted = row!.moves.findIndex((m, i) => m.kind === 'rapid' && row!.moves[i - 1] && row!.moves[i - 1]!.kind !== 'rapid');
      return { first: 0.594 * IN - Math.min(...row!.moves.slice(0, lifted).map((m) => m.z)), depth: row!.depth! };
    };
    expect(firstPass({}).first).toBeCloseTo(2, 2);
    const even = firstPass({ evenPasses: true });
    expect(even.first).toBeCloseTo(even.depth / Math.ceil(even.depth / 2), 2);
    const one = firstPass({ singleDepth: true });
    expect(one.first).toBeCloseTo(one.depth, 2);
  });

  it('never sinks faster than the plunge rate', () => {
    const { doc, frame, square } = art();
    const [row] = planCam(add(doc, 'vcarve', [...frame, square])).rows;
    const { feed, plunge } = row!.cut!;
    let slowed = 0;
    row!.moves.forEach((m, i) => {
      const a = row!.moves[i - 1];
      if (!a || m.kind === 'rapid' || m.z >= a.z - 1e-7) return;
      expect(m.kind).not.toBe('cut');
      const len = Math.hypot(m.x - a.x, m.y - a.y, m.z - a.z);
      const f = m.kind === 'plunge' ? plunge : rampFeed(len, a.z - m.z, feed, plunge);
      expect((f * (a.z - m.z)) / len).toBeLessThanOrEqual(plunge + 1e-6);
      if (f < feed) slowed++;
    });
    expect(slowed).toBeGreaterThan(0);
  });

  it('stops at the flat depth, and only then needs a stepover', () => {
    const { doc, square } = art();
    const flat = add(doc, 'vcarve', [square], { cutDepth: 2 });
    expect(planCam(flat).rows[0]!.depth).toBeCloseTo(2, 6);
    const m = doc.stock!.material;
    const bare = { ...m, tools: m.tools.map((t) => (t.id === 'vb60' ? { ...t, start: { ...t.start, stepover: undefined } } : t)) };
    const strip = (d: BilldDocument) => run(d, { type: 'setStock', stock: { ...d.stock!, material: bare as typeof m } });
    expect(planCam(strip(flat)).rows[0]!.error).toBe('Enter stepover for 60° V-bit');
    expect(planCam(strip(add(doc, 'vcarve', [square]))).rows[0]!.error).toBeNull();
  });

  it('says what is wrong', () => {
    const { doc, frame, square } = art();
    const err = (d: BilldDocument) => planCam(d).rows[0]!.error;
    expect(err(add(doc, 'vcarve', []))).toBe('Pick the shapes to cut');
    expect(err(add(doc, 'vcarve', [square], { toolId: 'em250' }))).toBe('This needs a V-bit. 1/4" Flat End Mill is an end mill.');
    expect(err(add(doc, 'pocket', [square], { toolId: 'vb60', cutDepth: 2 }))).toMatch(/needs an end mill/);
    // The frame needs about 0.25".
    expect(err(add(art({ thickness: { kind: 'custom', t: 0.2 * IN } }).doc, 'vcarve', frame))).toBe('It cuts deeper than the stock');
    const noAngle = { ...HARD_MAPLE, tools: HARD_MAPLE.tools.map((t) => (t.type === 'vbit' ? { ...t, angle: undefined } : t)) };
    expect(err(add(art({ material: noAngle as typeof HARD_MAPLE }).doc, 'vcarve', frame))).toBe('Enter the angle of 60° V-bit');
  });

  it('on a pocket floor, only where the bit has room beside the walls', () => {
    const { doc, inner, square } = art();
    const start = 0.2 * IN;
    const good = planCam(add(add(doc, 'pocket', [inner], { cutDepth: start }), 'vcarve', [square], { startDepth: start, cutDepth: start })).rows[1]!;
    expect(good.error).toBeNull();
    // The pocket is already empty, so nothing is cut above its floor.
    const top = Math.max(...good.moves.filter((m, i) => i > 0 && m.kind !== 'rapid').map((m) => m.z));
    expect(top).toBeLessThanOrEqual((0.594 - 0.2) * IN + 1e-6);
    // 0.05" from the pocket's wall, where the bit needs 0.115".
    const near = run(doc, rectCommand(-1.2 * IN, -0.3 * IN, -0.5 * IN, 0.3 * IN));
    const small = findLoops(near, true).find((l) => !findLoops(doc, true).some((o) => o.key === l.key))!.key;
    const tight = planCam(add(add(near, 'pocket', [inner], { cutDepth: start }), 'vcarve', [small], { startDepth: start, cutDepth: 0.05 * IN })).rows[1]!;
    // Bill (12-27): it still starts at its start depth; only the safety checker hears of the wood in the way.
    expect(tight.error).toBeNull();
    expect(tight.woodAbove).toBeCloseTo(start, 6);
    expect(good.woodAbove).toBeUndefined();
  });

  it('goes after pockets and before profiles, and is saved with the job', () => {
    const { doc, frame, square } = art();
    const d = add(add(add(doc, 'profileOutside', [frame[0]!], { cutDepth: 0.594 * IN }), 'pocket', [square], { cutDepth: 1 }), 'vcarve', frame);
    expect(d.toolpaths.map((t) => t.op)).toEqual(['pocket', 'vcarve', 'profileOutside']);
    const back = parseDocument(serializeDocument(d));
    expect(back.toolpaths).toEqual(d.toolpaths);
  });

  it('is not worked out again when something else changes', () => {
    const { doc, frame, square } = art();
    const d = add(doc, 'vcarve', frame);
    const first = planCam(d).rows[0]!.moves;
    expect(planCam(add(d, 'pocket', [square], { cutDepth: 1 })).rows.find((r) => r.spec.op === 'vcarve')!.moves).toBe(first);
    expect(planCam(run(d, { type: 'updateToolpath', id: d.toolpaths[0]!.id, patch: { stepdown: 1 } })).rows[0]!.moves).not.toBe(first);
  });
});

describe('clearing a V-carve with an end mill', () => {
  const carve = (d: BilldDocument) => d.toolpaths.find((t) => t.op === 'vcarve')!;
  const mill = (d: BilldDocument) => d.toolpaths.find((t) => t.clears)!;
  const clearWith = (d: BilldDocument, toolId: string | null) => run(d, { type: 'setClearing', id: carve(d).id, toolId });
  /** A 1.4" x 1" area carved 0.1" deep, cleared with a 1/4" bit. */
  function cleared(over: Partial<ToolpathSpec> = { cutDepth: 0.1 * IN }) {
    const { doc, inner, square } = art();
    return { inner, square, doc: clearWith(add(doc, 'vcarve', [inner, square], over), 'em250') };
  }

  it('is a toolpath of its own just before the V-carve, with its own numbers', () => {
    const { doc, square } = cleared();
    expect(doc.toolpaths.map((t) => t.clears ?? null)).toEqual([carve(doc).id, null]);
    const [clear, v] = planCam(doc).rows;
    expect([clear!.error, v!.error]).toEqual([null, null]);
    expect([clear!.tool!.id, v!.tool!.id]).toEqual(['em250', 'vb60']);
    expect(clear!.cut!.feed).toBe(60 * IN);
    expect(clear!.depth).toBeCloseTo(0.1 * IN, 6);
    const later = add(doc, 'pocket', [square], { cutDepth: 1 });
    expect(later.toolpaths.map((t) => !!t.clears)).toEqual([false, true, false]);
  });

  it('leaves the V-bit less to do, and the same carve', () => {
    const { doc } = cleared();
    const alone = clearWith(doc, null);
    expect(alone.toolpaths).toHaveLength(1);
    const cut = (d: BilldDocument) => {
      const plan = planCam(d);
      const job = postJob(d, plan, 'job');
      if (typeof job === 'string' || typeof plan.stock === 'string') throw new Error('no job');
      const g = createGrid({ minX: -1.3 * IN, minY: -0.8 * IN, maxX: 1.3 * IN, maxY: 0.8 * IN }, plan.stock.bottom, plan.stock.top, 0.2);
      expect(simulate(g, simPrograms(job), job.zero)).toHaveProperty('moves');
      return { g, v: plan.rows.find((r) => r.spec.op === 'vcarve')!.seconds };
    };
    const [a, b] = [cut(alone), cut(doc)];
    expect(b.v).toBeLessThan(a.v / 3);
    // The end mill leaves the floor flat where the V-bit alone leaves fine ridges.
    const ridge = (0.1 * 0.5 * IN) / 2 / slope60;
    let worst = 0;
    a.g.h.forEach((h, i) => (worst = Math.max(worst, Math.abs(h - b.g.h[i]!))));
    expect(worst).toBeLessThan(ridge + 0.05);
  });

  it('leaves no tall ridges in the corners the end mill can’t reach', () => {
    const { doc } = cleared();
    const plan = planCam(doc);
    const job = postJob(doc, plan, 'job');
    if (typeof job === 'string' || typeof plan.stock === 'string') throw new Error('no job');
    const g = createGrid({ minX: -1.25 * IN, minY: -0.75 * IN, maxX: -0.9 * IN, maxY: -0.4 * IN }, plan.stock.bottom, plan.stock.top, 0.04);
    expect(simulate(g, simPrograms(job), job.zero)).toHaveProperty('moves');
    // The flat floor starts this far in from the outline.
    const inset = 0.1 * IN * slope60 + 0.05;
    let tallest = 0;
    for (let j = 0; j < g.ny; j++)
      for (let i = 0; i < g.nx; i++) {
        if (g.x0 + i * g.cell < -1.25 * IN + inset || g.y0 + j * g.cell < -0.75 * IN + inset) continue;
        tallest = Math.max(tallest, g.h[j * g.nx + i]! - (plan.stock.top - 0.1 * IN));
      }
    expect(tallest).toBeLessThan(0.16);
  });

  it('follows the V-carve’s shapes and depth', () => {
    const { doc } = cleared();
    const deeper = run(doc, { type: 'updateToolpath', id: carve(doc).id, patch: { cutDepth: 3 } });
    expect(planCam(deeper).rows[0]!.depth).toBeCloseTo(3, 6);
    expect(Math.min(...planCam(deeper).rows[0]!.moves.map((m) => m.z))).toBeCloseTo(0.594 * IN - 3, 6);
  });

  it('turned off, it leaves the V-carve as it was (Bill 12-27); taken away, the V-bit clears the floor itself', () => {
    const { doc } = cleared();
    const off = run(doc, { type: 'updateToolpath', id: mill(doc).id, patch: { enabled: false } });
    expect(planCam(off).rows[1]!.moves).toEqual(planCam(doc).rows[1]!.moves);
    expect(planCam(clearWith(doc, null)).rows[0]!.moves).not.toEqual(planCam(doc).rows[1]!.moves);
  });

  it('says what is wrong', () => {
    const { doc, square } = cleared();
    const err = (d: BilldDocument) => planCam(d).rows.find((r) => r.spec.clears)!.error;
    expect(err(run(doc, { type: 'updateToolpath', id: carve(doc).id, patch: { cutDepth: undefined } }))).toBe('Enter a flat depth for vcarve');
    expect(err(run(doc, { type: 'moveToolpath', id: carve(doc).id, to: 0 }))).toBeNull();
    expect(err(run(doc, { type: 'updateToolpath', id: carve(doc).id, patch: { shapes: [square] } }))).toBeNull();
    expect(err(run(doc, { type: 'updateToolpath', id: carve(doc).id, patch: { shapes: [square], cutDepth: 0.2 * IN } }))).toBeNull();
    expect(err(clearWith(doc, 'sf1000'))).toBe('The bit is too big to fit');
    expect(err(clearWith(doc, 'vb60'))).toMatch(/needs an end mill/);
    expect(err(run(doc, { type: 'updateToolpath', id: carve(doc).id, patch: { shapes: [] } }))).toBe('vcarve: Pick the shapes to cut');
  });

  it('goes with its V-carve: deleted, changed to another operation, saved', () => {
    const { doc } = cleared();
    expect(run(doc, { type: 'deleteToolpath', id: carve(doc).id }).toolpaths).toEqual([]);
    expect(run(doc, { type: 'updateToolpath', id: carve(doc).id, patch: { op: 'pocket', toolId: 'em250' } }).toolpaths).toHaveLength(1);
    expect(parseDocument(serializeDocument(doc)).toolpaths).toEqual(doc.toolpaths);
    expect(mill(clearWith(doc, 'em125')).toolId).toBe('em125');
    expect(clearWith(doc, 'em125').toolpaths).toHaveLength(2);
  });
});

describe('picking artwork', () => {
  it('takes a shape with everything inside it', () => {
    const { doc, frame, inner, square } = art();
    const loops = findLoops(doc, true);
    const outer = loopAt(loops, [-1.5 * IN, 0], 0.1)!;
    expect(loopsWithin(loops, outer).map((l) => l.key).sort()).toEqual([...frame, square].sort());
    expect(loopsWithin(loops, loops.find((l) => l.key === inner)!)).toHaveLength(2);
  });

  it('reads the selected curves, or just the outermost of them', () => {
    const { doc, frame } = art();
    const loops = findLoops(doc, true);
    const all = new Set(Object.keys(doc.sketch.curves));
    expect(loopsOf(loops, all)).toHaveLength(3);
    expect(loopsOf(loops, all, true).map((l) => l.key)).toEqual([frame[0]]);
    expect(loopsOf(loops, new Set([...all].slice(0, 3)))).toHaveLength(0);
  });
});
