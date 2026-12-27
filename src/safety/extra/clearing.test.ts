// @ts-nocheck
// Random V-carves with a flat depth whose floor an end mill clears first.
// X_JOBS=60 X_SEED=1 npx vitest run src/safety/extra/clearing
import { appendFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createDocument } from '../../core/model';
import { planCam } from '../../cam/plan';
import { exportGcode } from '../../cam/export';
import { check } from '../checker';
import { draw, run } from '../jobs';
import { Rand, randomShape } from '../shapes';
import { MATERIALS } from '../../cam/materials';
const N = Number(process.env.X_JOBS ?? 20), S0 = Number(process.env.X_SEED ?? 1);
function make(seed, notes) {
  const r = new Rand(seed * 15485863 + 7);
  let doc = createDocument(r.chance(0.5) ? 'in' : 'mm');
  const T = r.num(12, 22);
  const angle = r.pick([60, 60, 60, 90, 30]);
  const slope = Math.tan((angle * Math.PI) / 360);
  const rate = () => { const feed = r.num(400, 4000); return { rpm: r.int(80, 240) * 100, feed, plunge: r.num(0.1, 1) * feed, stepdown: r.num(0.6, 6), stepover: r.num(0.08, 0.9) }; };
  const tools = [
    ...[0, 1].map((i) => ({ id: `b${i}`, name: `Bit ${i}`, type: 'flat', diameter: r.pick([1.5875, 3.175, 3.175, 6.35, 6.35]), flutes: 2, number: i + 1 })),
    { id: 'v', name: 'V', type: 'vbit', angle, diameter: r.pick([25.4, 31.75]), flutes: 2, number: 3 },
  ];
  const cuts = tools.map((t) => ({ toolId: t.id, ...rate(), ...(t.type === 'vbit' ? { stepover: r.num(0.05, 0.12) } : {}) }));
  const material = { ...MATERIALS[0], tools, cuts, pocketTool: 'b0', profileTool: 'b0' };
  const items = [];
  for (let k = 0; k < 60 && items.length < r.int(1, 3); k++) {
    const s = randomShape(r, r.num(-35, 35), r.num(-35, 35), r.num(20, 70));
    if (items.some((i) => i.s.outline.some(([x, y]) => s.edge(x, y) < 12) || s.outline.some(([x, y]) => i.s.edge(x, y) < 12))) continue;
    let d = draw(doc, s); doc = d.doc;
    const it = { s, keys: [d.key], edge: s.edge };
    const isl = randomShape(r, ...s.outline[0].map((v, i) => (v + s.outline[Math.floor(s.outline.length / 2)][i]) / 2), r.num(5, 20));
    if (r.chance(0.5) && isl.outline.every(([x, y]) => s.edge(x, y) < -2)) { d = draw(doc, isl); doc = d.doc; it.keys.push(d.key); it.edge = (x, y) => Math.max(s.edge(x, y), -isl.edge(x, y)); notes.push('island'); }
    items.push(it);
  }
  doc = run(doc, { type: 'setStock', stock: { size: { kind: 'box', minX: -85, minY: -85, maxX: 85, maxY: 85 }, thickness: { kind: 'custom', t: T }, modelAt: 'top', zZero: r.pick(['top', 'bottom']), xyZero: { kind: 'anchor', fx: r.pick([0, 0.5]), fy: 0.5 }, safeZ: r.num(1.5, 10), material } });
  const top = planCam(doc).stock.top;
  for (const it of items) {
    it.start = r.chance(0.35) ? r.num(0.3, 4) : 0; it.flat = r.num(0.8, 6);
    doc = run(doc, { type: 'addToolpath', toolpath: { name: 'carve', op: 'vcarve', toolId: 'v', direction: r.pick(['climb', 'conventional']), tabs: 0, enabled: true, shapes: it.keys, startDepth: it.start, cutDepth: it.flat } });
    const id = `T${doc.nextId - 1}`; it.id = id;
    doc = run(doc, { type: 'setClearing', id, toolId: r.pick(['b0', 'b1']) });
    const c = doc.toolpaths.find((t) => t.clears === id);
    const patch = {};
    if (r.chance(0.3)) patch.plungeStraight = true; else if (r.chance(0.4)) patch.rampAngle = r.num(0.5, 45);
    if (r.chance(0.4)) patch.direction = 'conventional';
    if (r.chance(0.1)) patch.enabled = false;
    if (Object.keys(patch).length) doc = run(doc, { type: 'updateToolpath', id: c.id, patch });
    notes.push(`carve ${it.start}+${it.flat} ${it.s.what}`);
  }
  for (const row of planCam(doc).rows) if (row.error) { notes.push(`refused: ${row.spec.clears ? 'clearing' : 'carve'}: ${row.error}`); if (doc.toolpaths.some((t) => t.id === row.toolpath.id)) doc = run(doc, { type: 'deleteToolpath', id: row.toolpath.id }); }
  return { doc, top, slope, items: items.filter((i) => doc.toolpaths.some((t) => t.id === i.id)), mode: r.pick(['single', 'perBit']) };
}
const asked = (row) => { const { type, diameter, number, angle } = row.tool; return { name: row.spec.name, bit: { type, diameter, number, ...(angle === undefined ? {} : { angle }) }, rpm: row.cut.rpm, feed: row.cut.feed, plunge: row.cut.plunge, passDepth: row.cut.stepdown + (row.woodAbove ?? 0) }; };
describe('clearing', () => { it.each(Array.from({ length: N }, (_, i) => S0 + i))('job %i', (seed) => {
  const notes = []; const { doc, top, slope, items, mode } = make(seed, notes);
  const plan = planCam(doc); const st = plan.stock; const live = plan.rows.filter((r) => r.toolpath.enabled);
  const cleared = live.filter((r) => r.spec.clears).length;
  if (process.env.X_STAT) appendFileSync(process.env.X_STAT, JSON.stringify({ seed, tp: live.length, cleared, refused: notes.filter((n) => n.startsWith('refused')) }) + '\n');
  if (!live.length) return;
  const files = exportGcode(doc, plan, 'x', mode); if (typeof files === 'string') throw new Error(files);
  let next = 0;
  const progs = files.map((f) => { const n = (f.text.match(/\(\s*Operation \d+:/g) ?? []).length; const ops = live.slice(next, next + n).map(asked); next += n; return { gcode: f.text, bit: ops[0].bit, operations: ops }; });
  const z = st.zero; const cell = 0.25;
  const { findings, grid } = check(progs, { minX: st.minX - z.x, maxX: st.maxX - z.x, minY: st.minY - z.y, maxY: st.maxY - z.y, bottom: st.bottom - z.z, top: st.top - z.z }, cell);
  const vso = Math.max(...live.filter((r) => r.spec.op === 'vcarve').map((r) => r.cut.stepover * r.tool.diameter));
  let gouge = 0, left = 0, at = '', leftAt = '';
  for (let j = 0; j < grid.ny; j++) for (let i = 0; i < grid.nx; i++) {
    const x = grid.x0 + i * cell + z.x, y = grid.y0 + j * cell + z.y; const h = grid.h[j * grid.nx + i] + z.z;
    let want = top;
    // Below the outline's height the wall leans in; above it, out to the stock top.
    for (const it of items) want = Math.min(want, top - it.start - Math.min(it.flat, -it.edge(x, y) / slope));
    if (want - h > gouge) { gouge = want - h; at = `${x.toFixed(2)},${y.toFixed(2)}`; }
    // Where an end mill cleared the floor, what the V-bit finishes must be nearly flat too (0.1 mm ridges).
    const it = items.find((it) => it.edge(x, y) < 0);
    const smooth = it && live.some((r) => r.spec.clears === it.id);
    const over = h - want - ((smooth ? Math.min(0.1, vso / 2 / slope) : vso / 2 / slope) * 1.42 + Math.max(0.1, 0.04 / slope));
    // A lone cell is a splinter under 0.2 mm wide, as in checker.ts.
    const lone = [-1, 1, -grid.nx, grid.nx].every((d) => grid.h[j * grid.nx + i + d] + z.z < h - 0.05);
    // Bill (12-27): a V-carve does the same job whether its clearing is on or off, so with the clearing
    // off its floor is left for that bit to cut. Only the depth is checked there.
    const parked = it && doc.toolpaths.some((t) => t.clears === it.id && !t.enabled);
    if (over > left && !lone && !parked) { left = over; leftAt = `${x.toFixed(2)},${y.toFixed(2)}`; }
  }
  const issues = findings.map((f) => `${f.danger} ${f.operation} ${f.detail}`);
  // 0.04 mm sideways, as in verify.ts, is this much height on the wall.
  if (gouge > Math.max(0.06, 0.04 / slope)) issues.push(`gouge ${gouge.toFixed(3)} at ${at}`);
  if (left > 0) issues.push(`left ${left.toFixed(3)} over what is allowed at ${leftAt}`);
  expect(issues, notes.join('\n')).toEqual([]);
}, 60000); });
