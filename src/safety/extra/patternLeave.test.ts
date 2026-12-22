// Pieces together: a pattern of parts cut straight from vectors, with material
// to leave, ramps, finish passes and different bits.
import { describe, expect, it } from 'vitest';
import type { ToolpathSpec } from '../../core/camCommands';
import { createDocument } from '../../core/model';
import { planCam } from '../../cam/plan';
import { HARD_MAPLE } from '../../cam/testJobs';
import { draw, run, type Cut, type Job } from '../jobs';
import { Rand, randomShape } from '../shapes';
import { verify } from '../verify';

const N = Number(process.env.X_JOBS ?? 20);
const S0 = Number(process.env.X_SEED ?? 1);
const flats = HARD_MAPLE.tools.filter((t) => t.type === 'flat' && HARD_MAPLE.cuts.some((c) => c.toolId === t.id && c.rpm));

function make(seed: number, notes: string[]): Job {
  const r = new Rand(seed * 104729 + 23);
  let doc = createDocument(r.chance(0.5) ? 'in' : 'mm');
  const T = r.num(8, 18);
  const part = randomShape(r, 0, 0, r.num(40, 60));
  const a = draw(doc, part);
  doc = a.doc;
  const hole = randomShape(r, 0, 0, r.num(14, 22));
  const inside = hole.outline.every(([x, y]) => part.edge(x, y) < -4);
  const b = inside ? draw(doc, hole) : null;
  if (b) doc = b.doc;
  const cols = r.int(2, 3);
  const rows = r.int(1, 2);
  const [dx, dy] = [r.num(68, 95), r.num(68, 95)];
  doc = run(doc, { type: 'addPattern', ids: Object.keys(doc.sketch.curves), layout: { kind: 'grid', cols, rows, dx, dy, angle: 0 } });
  doc = run(doc, {
    type: 'setStock',
    stock: { size: { kind: 'box', minX: -60, minY: -60, maxX: 60 + (cols - 1) * dx, maxY: 60 + (rows - 1) * dy }, thickness: { kind: 'custom', t: T }, modelAt: 'top', zZero: r.pick(['top', 'bottom'] as const), xyZero: { kind: 'anchor', fx: 0, fy: 0 }, safeZ: 5, material: HARD_MAPLE },
  });
  const stock = planCam(doc).stock;
  if (typeof stock === 'string') throw new Error(stock);
  const add = (op: ToolpathSpec['op'], key: string, depth: number) => {
    const sides = r.chance(0.3) ? 0 : r.num(-1, 1.5);
    const floor = op === 'pocket' && r.chance(0.5) ? r.num(-0.4, 0.6) : 0;
    doc = run(doc, {
      type: 'addToolpath',
      toolpath: {
        name: op,
        op,
        toolId: r.pick(flats).id,
        direction: r.pick(['climb', 'conventional'] as const),
        tabs: op === 'profileOutside' ? r.int(0, 3) : 0,
        enabled: true,
        shapes: [key],
        startDepth: 0,
        cutDepth: depth,
        ...(sides ? { leaveSides: sides } : {}),
        ...(floor ? { leaveBottom: floor } : {}),
        ...(r.chance(0.3) ? { plungeStraight: true } : r.chance(0.3) ? { rampAngle: r.num(1, 20) } : {}),
        ...(r.chance(0.3) ? { sideFinish: { passes: 1, step: r.num(0.1, 0.5), reverse: r.chance(0.5) } } : {}),
        ...(r.chance(0.4) ? { stepover: r.num(0.2, 0.8) } : {}),
      },
    });
    notes.push(`${op} leave ${sides.toFixed(2)} / ${floor.toFixed(2)}`);
    return { sides, floor };
  };
  const spots = Array.from({ length: cols * rows }, (_, i): [number, number] => [(i % cols) * dx, Math.floor(i / cols) * dy]);
  const cuts: Cut[] = [];
  if (b) {
    const d = r.num(1, T * 0.6);
    const left = add('pocket', b.key, d);
    for (const [x0, y0] of spots) cuts.push({ stepId: '', key: b.key, edge: (x, y) => hole.edge(x - x0, y - y0) + left.sides, floor: stock.top - d + left.floor });
  }
  const out = add('profileOutside', a.key, T);
  for (const row of planCam(doc).rows)
    if (row.error) {
      notes.push(`refused: ${row.spec.name}: ${row.error}`);
      doc = run(doc, { type: 'deleteToolpath', id: row.toolpath!.id });
    }
  const parts = spots.map(([x0, y0]) => ({ key: a.key, edge: (x: number, y: number) => part.edge(x - x0, y - y0) - out.sides, outline: part.outline.map(([x, y]): [number, number] => [x + x0, y + y0]) }));
  return { seed, doc, mode: 'perBit', partTop: stock.top, parts, cuts, notes };
}

describe('patterns of parts from vectors, with material to leave', () => {
  let cut = 0;
  it.each(Array.from({ length: N }, (_, i) => S0 + i))('job %i', (seed) => {
    const notes: string[] = [];
    const v = verify(make(seed, notes));
    cut += v.toolpaths;
    expect(v.issues, notes.join('\n')).toEqual([]);
  }, 60000);
  it('cut something', () => expect(cut).toBeGreaterThan(N / 2));
});
