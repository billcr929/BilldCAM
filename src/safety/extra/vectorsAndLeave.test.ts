// @ts-nocheck
// Toolpaths made straight from shapes, nothing built, with material to leave.
import { describe, expect, it } from 'vitest';
import { createDocument } from '../../core/model';
import { planCam } from '../../cam/plan';
import { HARD_MAPLE } from '../../cam/testJobs';
import { draw, run } from '../jobs';
import { Rand, randomShape } from '../shapes';
import { verify } from '../verify';
const N = Number(process.env.X_JOBS ?? 20), S0 = Number(process.env.X_SEED ?? 1);
const flats = HARD_MAPLE.tools.filter((t) => t.type === 'flat' && HARD_MAPLE.cuts.some((c) => c.toolId === t.id && c.rpm));
function make(seed, notes) {
  const r = new Rand(seed * 104729 + 11); let doc = createDocument(r.chance(0.5) ? 'in' : 'mm'); const T = r.num(10, 20);
  const outline = randomShape(r, 0, 0, r.num(80, 150)); const o = draw(doc, outline); doc = o.doc;
  const inner = [];
  for (let k = 0; k < 25 && inner.length < 2; k++) {
    const s = randomShape(r, r.num(-40, 40), r.num(-40, 40), r.num(18, 60));
    if (!s.outline.every(([x, y]) => outline.edge(x, y) < -4) || inner.some((i) => i.s.outline.some(([x, y]) => s.edge(x, y) < 4) || s.outline.some(([x, y]) => i.s.edge(x, y) < 4))) continue;
    const a = draw(doc, s); doc = a.doc; inner.push({ s, key: a.key });
  }
  doc = run(doc, { type: 'setStock', stock: { size: { kind: 'box', minX: -105, minY: -105, maxX: 105, maxY: 105 }, thickness: { kind: 'custom', t: T }, modelAt: 'top', zZero: r.pick(['top', 'bottom']), xyZero: { kind: 'anchor', fx: 0.5, fy: 0.5 }, safeZ: 5, material: HARD_MAPLE } });
  const top = planCam(doc).stock.top; const want = [];
  const leave = () => (r.chance(0.3) ? 0 : r.num(-1, 1.5));
  const add = (op, key, depth, through) => {
    const ls = leave(), lb = op === 'pocket' && r.chance(0.5) ? r.num(-0.4, 0.6) : 0;
    const extra = { ...(ls ? { leaveSides: ls } : {}), ...(lb ? { leaveBottom: lb } : {}), ...(r.chance(0.3) ? { sideFinish: { passes: 1, step: r.num(0.1, 0.5), reverse: r.chance(0.5) } } : {}), ...(r.chance(0.4) ? { stepover: r.num(0.2, 0.8) } : {}) };
    doc = run(doc, { type: 'addToolpath', toolpath: { name: op, op, toolId: r.pick(flats).id, direction: r.pick(['climb', 'conventional']), tabs: through ? r.int(0, 3) : 0, enabled: true, shapes: [key], startDepth: 0, cutDepth: depth, ...extra } });
    notes.push(`${op} leave ${ls.toFixed(2)} / ${lb.toFixed(2)}`); return { ls, lb };
  };
  const cuts = [];
  for (const i of inner) { const through = r.chance(0.3); const d = through ? T : r.num(1, T * 0.6); const { ls, lb } = add(through ? 'profileInside' : 'pocket', i.key, d, through); cuts.push({ stepId: '', key: i.key, edge: (x, y) => i.s.edge(x, y) + ls, floor: through ? -Infinity : top - d - 0 + lb }); }
  const out = add('profileOutside', o.key, T, true);
  for (const row of planCam(doc).rows) if (row.error) { notes.push('refused: ' + row.spec.name + ': ' + row.error); doc = run(doc, { type: 'deleteToolpath', id: row.toolpath.id }); }
  return { seed, doc, mode: 'perBit', partTop: top, parts: [{ key: o.key, edge: (x, y) => outline.edge(x, y) - out.ls, outline: outline.outline }], cuts, notes };
}
describe('extra', () => { it.each(Array.from({ length: N }, (_, i) => S0 + i))('extra job %i', (seed) => {
  const notes = []; const job = make(seed, notes); const v = verify(job);
  expect(v.issues, notes.join('\n')).toEqual([]);
}, 60000); });
