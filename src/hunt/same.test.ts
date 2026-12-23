// @ts-nocheck
// The same part, cut as drawn, and again after nesting / patterning / on another stock / turned: is the wood left the same?
import { test } from 'vitest';
import { applyCommand } from '../core/commands';
import { createDocument } from '../core/model';
import { findLoops } from '../core/regions';
import { planCam } from '../cam/plan';
import { cutJob } from '../safety/verify';
import { openBoard } from '../core/boardCommands';
import { rotateAbout, translate, apply, mirrorAbout } from '../core/editCommands';
import { MATERIALS } from '../cam/materials';
import { partsToNest, nestInput, nestCommand, placementMove, pitchFor } from '../nest/parts';
import { nest } from '../nest/engine';
import { rekeyHoles } from '../cam/sheets';
import { parseDocument, serializeDocument } from '../core/file';
import { Rand, randomShape } from '../safety/shapes';
import { nextBoardSpot } from '../cam/boards';
import { draw, run } from '../safety/jobs';
const N = +(process.env.N ?? 40), S = +(process.env.S ?? 1);
const IN = 25.4;
const cell = 0.4;
function wood(doc, b, k) { let d = b ? openBoard(doc, b) : doc; if (d.sheets) d = { ...d, sheets: { ...d.sheets, active: k ?? 0 } }; const p = planCam(d); const e = p.rows.filter((r) => r.toolpath.enabled && r.error).map((r) => r.spec.name + ': ' + r.error); if (typeof p.stock === 'string' || e.length) return { err: typeof p.stock === 'string' ? p.stock : e.join('; ') };
  let c; try { c = cutJob({ ...d, toolpaths: d.toolpaths.filter((t) => !planCam(d).rows.find((r) => r.toolpath.id === t.id).elsewhere && !planCam(d).rows.find((r) => r.toolpath.id === t.id).nothing) }, 'x', 'perBit', () => cell); } catch (x) { return { err: x.message }; }
  const g = c.grid, z = c.stock.zero; const H = (x, y) => { const i = Math.round((x - z.x - g.x0) / cell), j = Math.round((y - z.y - g.y0) / cell); return i < 0 || j < 0 || i >= g.nx || j >= g.ny ? null : g.h[j * g.nx + i] + z.z - c.stock.top; };
  return { H, findings: c.findings, stock: c.stock }; }
test('same', () => {
  const bad = new Map(); const n = { ok: 0 }; const note = (k, seed, x) => { const e = bad.get(k); if (e) { e.n++; if (e.seeds.length < 5) e.seeds.push(seed); } else bad.set(k, { n: 1, seeds: [seed], x }); };
  for (let seed = S; seed < S + N; seed++) {
    const r = new Rand(seed * 5003); let d = createDocument(r.chance(0.5) ? 'in' : 'mm'); const T = r.num(9, 19);
    const part = randomShape(r, 0, 0, r.num(60, 95)); let o = draw(d, part); d = o.doc; const inner = [];
    for (let k = 0; k < 30 && inner.length < r.int(1, 3); k++) { const s = randomShape(r, r.num(-28, 28), r.num(-28, 28), r.num(12, 40)); if (!s.outline.every(([x, y]) => part.edge(x, y) < -3) || inner.some((i) => i.s.outline.some(([x, y]) => s.edge(x, y) < 4) || s.outline.some(([x, y]) => i.s.edge(x, y) < 4))) continue; const a = draw(d, s); d = a.doc; inner.push({ s, key: a.key }); }
    const built = r.chance(0.5); const mat = MATERIALS[0];
    if (built) { d = run(d, { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: o.key }], start: { kind: 'sketch' }, go: { kind: 'distance', d: T } }); for (const i of inner) d = run(d, { type: 'addStep', kind: 'cut', profiles: [{ kind: 'shape', key: i.key }], start: { kind: 'top' }, go: r.chance(0.3) ? { kind: 'through' } : { kind: 'distance', d: r.num(1, T * 0.7) } }); }
    d = run(d, { type: 'setStock', stock: { size: { kind: 'box', minX: -75, minY: -75, maxX: 75, maxY: 75 }, thickness: { kind: 'custom', t: T + (built && r.chance(0.3) ? 2 : 0) }, modelAt: 'top', zZero: r.pick(['top', 'bottom']), xyZero: { kind: 'anchor', fx: 0, fy: 0 }, safeZ: 5, material: mat } });
    if (built) { const pr = planCam(d).proposals.map((x) => ({ ...x.spec, tabs: 0 })); d = run(d, { type: 'acceptToolpaths', toolpaths: pr }); if (r.chance(0.5)) for (const t of d.toolpaths) if (r.chance(0.5)) d = run(d, { type: 'updateToolpath', id: t.id, patch: r.pick([{ leaveSides: r.num(-0.4, 0.4) }, { toolId: 'em125' }, { direction: 'conventional' }]) }); }
    else { for (const i of inner) { const op = r.pick(['pocket', 'vcarve', 'vcarve', 'profileInside']); d = run(d, { type: 'addToolpath', toolpath: { name: op, op, toolId: op === 'vcarve' ? 'vb60' : r.pick(['em125', 'em063']), direction: 'climb', tabs: 0, enabled: true, shapes: [i.key], ...(op === 'vcarve' && r.chance(0.4) ? {} : { startDepth: 0, cutDepth: r.num(1, 5) }) } }); if (op === 'vcarve' && r.chance(0.5) && d.toolpaths.some((t) => t.op === 'vcarve' && t.cutDepth)) { const q = d.toolpaths.filter((t) => t.op === 'vcarve' && t.cutDepth).pop(); d = run(d, { type: 'setClearing', id: q.id, toolId: 'em063' }); } }
      d = run(d, { type: 'addToolpath', toolpath: { name: 'out', op: 'profileOutside', toolId: 'em250', direction: 'climb', tabs: 0, enabled: true, shapes: [o.key], startDepth: 0, cutDepth: T, ...(r.chance(0.4) ? { leaveSides: r.num(-1.5, 0.5) } : {}) } }); }
    for (const row of planCam(d).rows) if (row.error && d.toolpaths.some((t) => t.id === row.toolpath.id)) d = run(d, { type: 'deleteToolpath', id: row.toolpath.id });
    const base = wood(d); if (base.err) { n[base.err] = (n[base.err] ?? 0) + 1; continue; }
    if (base.findings.length) note('BASE ' + base.findings[0].danger, seed, base.findings[0].detail);
    const compare = (how, w, m) => {
      if (w.err) { note(`${how}: ${w.err}`, seed, ''); return; }
      for (const f of w.findings) if (!base.findings.length) note(`${how} DANGER ${f.danger}`, seed, f.detail);
      let off = 0, worst = 0, at = '';
      for (let x = -48; x < 48; x += 0.5) for (let y = -48; y < 48; y += 0.5) { if (part.edge(x, y) > 0) continue;
        const h = base.H(x, y); let lo = h, hi = h; for (const [a, b] of [[0.45, 0], [-0.45, 0], [0, 0.45], [0, -0.45], [0.45, 0.45], [-0.45, -0.45], [0.45, -0.45], [-0.45, 0.45]]) { const q = base.H(x + a, y + b); if (q === null) continue; lo = Math.min(lo, q); hi = Math.max(hi, q); }
        const [X, Y] = apply(m, [x, y]); const q = w.H(X, Y); if (q === null) { off++; continue; }
        const by = Math.max(lo - q, q - hi); if (by > 0.25) { off++; if (by > worst) { worst = by; at = `${x},${y} base ${h.toFixed(2)} now ${q.toFixed(2)}`; } } }
      if (off > 12) note(`${how} DIFFERENT WOOD${built ? ' built' : ''}`, seed, `${off} cells worst ${worst.toFixed(2)} at ${at}`); else n.ok++;
    };
    const attempt = (how, f) => { try { f(); } catch (e) { note(`${how} throws ${e.message.slice(0, 90)}`, seed, e.stack.split('\n')[1]); } };
    attempt('reopen', () => compare('reopen', wood(parseDocument(serializeDocument(d))), translate(0, 0)));
    attempt('nest', () => { const f = partsToNest(d, new Set()); const box = { minX: -75, minY: -75, maxX: 175, maxY: 135 }; const s = { box, gap: 10, edge: 8, angles: r.chance(0.5) ? [0, 90, 180, 270] : Array.from({ length: 24 }, (_, i) => i * 15) }; const inp = nestInput(d, f, f.parts.map(() => 5), s); let t = 6; const q = nest(inp, () => t-- <= 0); if (q.unplaced.length) return; const e = run(d, nestCommand(d, f, q, box, rekeyHoles(planCam(d), d.toolpaths))); if (f.parts.length !== 1) note('parts ' + f.parts.length, seed, ''); const ws = {}; for (const p of q.placed) { ws[p.sheet] ??= wood(e, null, p.sheet); compare('nest', ws[p.sheet], placementMove(p, box, pitchFor(d, box))); } });
    attempt('pattern', () => { const big = { ...d.stock, size: { kind: 'box', minX: -80, minY: -80, maxX: 320, maxY: 200 } }; const e = run(d, { type: 'addPattern', ids: Object.keys(d.sketch.curves), layout: { kind: 'grid', cols: 3, rows: 2, dx: 115, dy: 112, angle: 0 } }, { type: 'setStock', stock: big }); const w = wood(e); for (const [i, j] of [[0, 0], [2, 0], [1, 1]]) compare('pattern', w, translate(i * 115, j * 112)); });
    attempt('circle', () => { const big = { ...d.stock, size: { kind: 'box', minX: -300, minY: -200, maxX: 100, maxY: 200 } }; const e = run(d, { type: 'addPattern', ids: Object.keys(d.sketch.curves), layout: { kind: 'circle', count: 5, x: -115, y: 0, sweep: 360, turn: true } }, { type: 'setStock', stock: big }); const w = wood(e); for (const k of [1, 3]) compare('circle', w, rotateAbout([-115, 0], 72 * k)); });
    attempt('turned', () => { const m = r.chance(0.5) ? rotateAbout([0, 0], r.num(-170, 170)) : mirrorAbout([0, 0], 'x'); if (!m) return; const e = run(d, { type: 'transformCurves', ids: Object.keys(d.sketch.curves), m }); compare('turned', wood(e), m); });
    attempt('stock2', () => { const s = nextBoardSpot(d); let e = run(d, { type: 'addBoard', stock: { ...d.stock, size: { kind: 'box', minX: s.x, minY: s.y, maxX: s.x + 150, maxY: s.y + 150 } } }); compare('stock2 first', wood(e, e.boards[0].id), translate(0, 0)); });
  }
  console.log(bad, n);
}, 3000000);
