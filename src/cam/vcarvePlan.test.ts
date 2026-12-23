// V-carve toolpaths as the panel makes them: from picked shapes to a plan.

import { describe, expect, it } from 'vitest';
import type { ToolpathSpec } from '../core/camCommands';
import { bitFor } from '../core/camCommands';
import { parseDocument, serializeDocument } from '../core/file';
import { createDocument, type BilldDocument, type OpKind, type Stock } from '../core/model';
import { findLoops, loopAt, loopsOf, loopsWithin } from '../core/regions';
import { rampFeed } from './moves';
import { planCam } from './plan';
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
    const tight = planCam(add(add(near, 'pocket', [inner], { cutDepth: start }), 'vcarve', [small], { startDepth: start })).rows[1]!;
    expect(tight.error).toBe('The V-bit would hit the wall above the start depth');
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
