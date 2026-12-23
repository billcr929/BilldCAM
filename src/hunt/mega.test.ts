// @ts-nocheck
import { test } from 'vitest';
import { applyCommand } from '../core/commands';
import { createDocument } from '../core/model';
import { parseDocument, serializeDocument } from '../core/file';
import { findLoops } from '../core/regions';
import { findAreas } from '../core/areas';
import { planCam } from '../cam/plan';
import { openBoard } from '../core/boardCommands';
import { moveBoardCommand, splitCommand, nextBoardSpot, curvesOnBoard } from '../cam/boards';
import { rotateAbout, scaleAbout, mirrorAbout, translate } from '../core/editCommands';
import { MATERIALS } from '../cam/materials';
import { partsToNest, nestInput, nestCommand } from '../nest/parts';
import { nest, checkLayout } from '../nest/engine';
import { rekeyHoles } from '../cam/sheets';
import { Rand, randomShape } from '../safety/shapes';
import { exportBoards, exportSheets } from '../cam/export';
import { loadSolver } from '../core/solver';
await loadSolver();
const N = +(process.env.N ?? 60), S = +(process.env.S ?? 1), K = +(process.env.K ?? 30);
export const sorted = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
/** rows of every stock and sheet, relative to zero */
export function cuts(doc) {
  const out = new Map();
  for (const b of doc.boards ?? [{ id: 'one', name: 'one', setup: null }]) {
    const on = openBoard(doc, b.id);
    for (let k = 0; k < (on.sheets?.count ?? 1); k++) {
      const d = on.sheets ? { ...on, sheets: { ...on.sheets, active: k } } : on;
      const p = planCam(d); const z = p.stock.zero;
      out.set(`${b.id}/${k}`, typeof p.stock === 'string' ? { err: p.stock, rows: [] } : { p, rows: p.rows.filter((r) => r.toolpath.enabled).map((r) => ({ id: r.toolpath.id, op: r.spec.op, error: r.error, else: r.elsewhere, shapes: !!r.spec.shapes, moves: r.moves.map((m) => [m.x - z.x, m.y - z.y, m.z - z.z]), cut: r.cut, region: r.region, box: p.stock })) });
    }
  }
  return out;
}
export function differ(a, b, tol = 0.01) {
  for (const [k, A] of a) { const B = b.get(k); if (!B) return `${k} gone`; if (A.err !== B.err) return `stock ${A.err} -> ${B.err}`;
    if (A.rows.length !== B.rows.length) return 'row count';
    for (const [i, r] of A.rows.entries()) { const q = B.rows[i]; if (r.error !== q.error) return `error ${r.error} -> ${q.error}`; if (r.error) continue;
      if (r.moves.length !== q.moves.length) { const ext = (m) => [Math.min(...m.map((x) => x[0])), Math.max(...m.map((x) => x[0])), Math.min(...m.map((x) => x[1])), Math.max(...m.map((x) => x[1])), Math.min(...m.map((x) => x[2]))].map((v) => +v.toFixed(2)); const [e, f] = [ext(r.moves), ext(q.moves)]; if (e.some((v, j) => Math.abs(v - f[j]) > 0.1) || !r.moves.length || !q.moves.length) return `extent ${r.op} ${e} -> ${f}`; continue; }
      for (const [j, m] of r.moves.entries()) if (m.some((v, h) => Math.abs(v - q.moves[j][h]) > tol)) return `move ${r.op} ${m.map((v) => v.toFixed(3))} -> ${q.moves[j].map((v) => v.toFixed(3))}`;
    } }
  return null;
}
test('mega', () => {
  const bad = new Map(); const stat = {}; const seen = {};
  const note = (k, seed, last) => { const e = bad.get(k); if (e) { e.n++; } else { bad.set(k, { n: 1, seed, last }); } };
  for (let seed = S; seed < S + N; seed++) {
    const r = new Rand(seed * 7907); const t0 = Date.now();
    let d = createDocument(r.chance(0.5) ? 'in' : 'mm');
    const steps = []; const pick = (a) => (a.length ? r.pick(a) : undefined);
    const mat = () => { const m = r.pick(MATERIALS); return r.chance(0.7) ? m : { ...m, cuts: [{ toolId: 'em250', rpm: 17000, feed: r.num(500, 3000), plunge: 300, stepdown: r.num(1, 5), stepover: 0.4 }] }; };
    const stock = (box) => ({ size: box ?? { kind: 'box', minX: -160, minY: -130, maxX: 160, maxY: 130 }, thickness: r.chance(0.2) ? { kind: 'model' } : { kind: 'custom', t: r.num(10, 25) }, modelAt: r.pick(['top', 'top', 'bottom']), zZero: r.pick(['top', 'bottom']), xyZero: r.chance(0.7) ? { kind: 'anchor', fx: r.pick([0, 0.5, 1]), fy: r.pick([0, 0.5]) } : Object.keys(d.sketch.points).length ? { kind: 'point', pointId: pick(Object.keys(d.sketch.points)) } : { kind: 'xy', x: 3, y: 4 }, safeZ: r.num(2, 9), material: mat(), ...(r.chance(0.15) ? { twoSided: { turn: r.pick(['leftRight', 'frontBack']), first: r.pick(['top', 'bottom']), ...(r.chance(0.4) ? { pins: { diameter: 6.35, near: 12, far: 19, into: 5 } } : {}) } } : {}), ...(d.variables.length && r.chance(0.4) ? { exprs: { thickness: '12mm + ' + 'a' } } : {}) });
    let prev = null;
    let i = 0;
    const init = [{ type: 'setStock', stock: stock() }];
    for (; i < K && Date.now() - t0 < 20000; i++) {
      const cs = Object.keys(d.sketch.curves), ps = Object.keys(d.sketch.points), loops = findLoops(d, true), areas = r.chance(0.3) ? findAreas(d) : [];
      const lp = pick(loops); const sub = r.chance(0.6) && lp ? lp.curveIds : cs.filter(() => r.chance(0.3)); const c = [r.num(-120, 120), r.num(-90, 90)];
      const boardsAll = d.boards ?? []; const tp = pick(d.toolpaths); const v = pick(d.variables); const st = pick(d.steps); const pat = pick(d.patterns); const inl = pick(d.inlays ?? []);
      const expr = () => (d.variables.length ? r.pick(['a', 'a / 2', 'a + 1mm', '2 * a']) : undefined);
      const gens = {
        shape: () => randomShape(r, c[0], c[1], r.num(12, 70)).add, shape2: () => randomShape(r, c[0], c[1], r.num(12, 70)).add,
        inside: () => { if (!lp) return; const p = lp.polygon; const mx = p.reduce((a, q) => a + q[0], 0) / p.length, my = p.reduce((a, q) => a + q[1], 0) / p.length; return randomShape(r, mx, my, Math.sqrt(lp.area) * r.num(0.2, 0.7) + 2).add; },
        xform: () => ({ type: 'transformCurves', ids: sub, m: r.pick([rotateAbout(c, r.num(-200, 200)), scaleAbout(c, r.num(0.6, 1.5)), mirrorAbout(c, 'x'), translate(r.num(-9, 9), 1)]) }),
        movep: () => ps.length && { type: 'movePoints', moves: [{ id: pick(ps), x: c[0], y: c[1] }] },
        del: () => ({ type: 'deleteCurves', ids: sub }),
        trim: () => cs.length && { type: 'trimCurve', id: pick(cs), x: c[0], y: c[1] },
        step: () => lp && { type: 'addStep', kind: r.pick(['extrude', 'extrude', 'cut', 'cut', 'carve']), profiles: areas.length ? [((a) => ({ kind: 'area', key: a.key, holes: a.holes.map((h) => h.key) }))(pick(areas))] : [{ kind: 'shape', key: lp.key }], start: { kind: r.pick(['sketch', 'top', 'top']) }, go: r.chance(0.2) ? { kind: 'through' } : { kind: 'distance', d: r.num(2, 12) }, ...(r.chance(0.3) && expr() ? { exprs: { d: expr() } } : {}), ...(r.chance(0.1) ? { side: 'bottom' } : {}) },
        ustep: () => st && r.pick([{ type: 'deleteStep', id: st.id }, { type: 'setStepEnabled', id: st.id, enabled: r.chance(0.5) }, { type: 'renameStep', id: st.id, name: r.pick(['Lid', 'Base', 'x y', 'Pocket9']) }, { type: 'moveStep', id: st.id, toIndex: r.int(0, 3) }, { type: 'updateStep', id: st.id, go: { kind: 'distance', d: r.num(1, 14) } }]),
        stock: () => ({ type: 'setStock', stock: stock(r.chance(0.3) && lp ? { kind: 'shape', key: lp.key, margin: 8 } : d.stock?.size) }),
        board: () => { const s = nextBoardSpot(d); return { type: 'addBoard', stock: stock({ kind: 'box', minX: s.x, minY: s.y, maxX: s.x + 200, maxY: s.y + 200 }) }; },
        toBoard: () => { const b = pick(boardsAll); if (!b || !lp) return; const o = openBoard(d, b.id).stock.size; if (o.kind !== 'box') return; const q = lp.polygon[0]; return { type: 'transformCurves', ids: lp.curveIds, m: translate(o.minX + 100 - q[0], o.minY + 100 - q[1]) }; },
        open: () => boardsAll.length && { type: 'setActiveBoard', id: pick(boardsAll).id },
        rmBoard: () => boardsAll.length && r.chance(0.3) && { type: 'removeBoard', id: pick(boardsAll).id },
        mvBoard: () => { if (!boardsAll.length) return; const m = moveBoardCommand(d, pick(boardsAll).id, r.num(-50, 300), r.num(-400, 400)); return typeof m === 'string' ? undefined : m; },
        split: () => { if ((d.sheets?.count ?? 1) < 2) return; const m = splitCommand(d); return typeof m === 'string' ? undefined : m; },
        accept: () => { if (!d.stock) return; const p = planCam(d).proposals.filter((x) => !x.error || r.chance(0.1)); return p.length && { type: 'acceptToolpaths', toolpaths: p.map((x) => x.spec) }; },
        tp: () => lp && d.stock && { type: 'addToolpath', toolpath: { name: 'x', op: r.pick(['pocket', 'pocket', 'vcarve', 'profileOutside', 'profileInside']), toolId: r.pick(['em250', 'em125', 'em063', 'vb60']), direction: 'climb', tabs: r.int(0, 3), enabled: true, shapes: [...new Set([lp.key, ...(r.chance(0.3) ? [pick(loops).key] : [])])], startDepth: r.chance(0.8) ? 0 : 2, cutDepth: r.num(1, 8), ...(r.chance(0.3) ? { leaveSides: r.num(-0.8, 0.8) } : {}), ...(expr() && r.chance(0.4) ? { cutDepthExpr: expr() } : {}) } },
        tpv: () => lp && d.stock && { type: 'addToolpath', toolpath: { name: 'v', op: 'vcarve', toolId: 'vb60', direction: 'climb', tabs: 0, enabled: true, shapes: [lp.key], ...(r.chance(0.5) ? { cutDepth: r.num(1, 4) } : {}) } },
        clear: () => { const q = d.toolpaths.find((x) => x.op === 'vcarve'); return q && { type: 'setClearing', id: q.id, toolId: r.pick(['em125', 'em250', null]) }; },
        utp: () => tp && r.pick([{ type: 'deleteToolpath', id: tp.id }, { type: 'moveToolpath', id: tp.id, to: r.int(0, 4) }, { type: 'updateToolpath', id: tp.id, patch: r.pick([{ enabled: r.chance(0.5) }, { leaveSides: 0.3 }, { rpm: 9000 }, { op: r.pick(['pocket', 'profileOutside', 'vcarve']) }, { side: r.pick(['bottom', undefined]) }]) }]),
        units: () => ({ type: 'setUnits', units: d.units === 'in' ? 'mm' : 'in' }),
        layer: () => r.pick([{ type: 'addLayer' }, { type: 'removeLayer', id: pick(d.layers).id }, { type: 'setLayerVisible', id: pick(d.layers).id, visible: r.chance(0.6) }, { type: 'setLayerLocked', id: pick(d.layers).id, locked: r.chance(0.3) }]),
        vars: () => (d.variables.length ? r.pick([{ type: 'updateVariable', id: v.id, text: r.pick(['4mm', '0.2in', '6.5mm']) }, { type: 'updateVariable', id: v.id, name: r.pick(['a', 'wall']) }, { type: 'deleteVariable', id: v.id }]) : { type: 'addVariable', name: 'a', text: '5mm' }),
        pat: () => sub.length && { type: 'addPattern', ids: sub, layout: r.chance(0.6) ? { kind: 'grid', cols: r.int(1, 3), rows: r.int(1, 2), dx: r.num(40, 110), dy: r.num(40, 90), angle: r.chance(0.8) ? 0 : 15 } : { kind: 'circle', count: r.int(2, 5), x: c[0], y: c[1], sweep: 360, turn: r.chance(0.5) } },
        upat: () => pat && r.pick([{ type: 'deletePattern', id: pat.id, keep: r.chance(0.5) }, { type: 'updatePattern', id: pat.id, layout: pat.layout.kind === 'grid' ? { ...pat.layout, cols: r.int(1, 4) } : { ...pat.layout, count: r.int(2, 6) } }, { type: 'updatePattern', id: pat.id, skip: ['1.0', '1'] }]),
        fil: () => ps.length && { type: 'addFillet', kind: r.pick(['fillet', 'chamfer', 'dogbone', 'tbone']), size: r.num(1, 5), points: [pick(ps)] },
        dim: () => cs.length && { type: 'addDimension', kind: r.pick(['distance', 'diameter', 'radius']), refs: [pick(cs)], infer: r.chance(0.5) },
        udim: () => { const q = Object.values(d.constraints).find((x) => x.value); return q && { type: 'setDimension', id: q.id, value: q.value * r.num(0.8, 1.2), ...(expr() && r.chance(0.3) ? { expr: 'a * 5' } : {}) }; },
        inlay: () => lp && d.stock && { type: 'addInlay', kind: r.pick(['v', 'straight']), thickness: r.num(8, 15), shapes: [lp.key], pocketDepth: r.num(2, 6), glueGap: 0.5, sawGap: 1, clearance: 0.1 },
        uinl: () => inl && r.pick([{ type: 'deleteInlay', id: inl.id }, { type: 'updateInlay', id: inl.id, patch: { pocketDepth: r.num(2, 6) } }]),
        text: () => { const t = pick(d.texts); const n = r.int(1, 3); const points = [], curves = []; const h = r.num(10, 40); for (let k = 0; k < n; k++) { const x = c[0] + k * h * 1.3; curves.push({ kind: 'circle', center: points.length, r: h / 2 }); points.push({ x, y: c[1] }); if (r.chance(0.5)) { curves.push({ kind: 'circle', center: points.length, r: h / 4 }); points.push({ x, y: c[1] }); } } return { type: 'setText', ...(t && r.chance(0.7) ? { id: t.id } : {}), points, curves, spec: { text: 'ooo'.slice(0, n), font: { family: 'X', style: 'R' }, height: h, align: 'left', letterSpacing: 0, lineSpacing: 1, at: { x: c[0], y: c[1] }, anchor: { fx: 0, fy: 0 }, angle: 0 } }; },
        nest: () => { if (!d.stock || d.stock.size.kind === 'inlay') return; const f = partsToNest(d, new Set()); if (!f.parts.length || f.parts.length > 12) return; const box = { minX: d.stock.size.minX ?? 0, minY: d.stock.size.minY ?? 0, maxX: (d.stock.size.minX ?? 0) + 260, maxY: (d.stock.size.minY ?? 0) + 220 }; const inp = nestInput(d, f, f.parts.map(() => r.int(1, 2)), { box, gap: 8, edge: 5, angles: [0, 90] }); if (typeof inp === 'string') return; let t = 3; const q = nest(inp, () => t-- <= 0); if (q.unplaced.length) return; const e = checkLayout(inp, q); if (e) note('layout ' + e, seed, ''); return nestCommand(d, f, q, box, rekeyHoles(planCam(d), d.toolpaths)); },
        sheet: () => d.sheets && { type: 'setActiveSheet', index: r.int(0, d.sheets.count - 1) },
      };
      let cmd, name;
      try { if (i < 1) { cmd = init[0]; name = 'init'; } else { name = r.pick(Object.keys(gens)); cmd = gens[name](); } } catch (e) { note(`gen ${name} throws ${e.message}`, seed, e.stack?.split('\n')[1]); continue; }
      if (!cmd) continue;
      let q;
      try { q = applyCommand(d, cmd); } catch (e) { note('apply throws ' + name + ' ' + e.message.slice(0, 80), seed, e.stack?.split('\n').slice(1, 3).join()); break; }
      stat[name] ??= [0, 0]; stat[name][q.ok ? 0 : 1]++;
      if (!q.ok) { if (['split', 'open', 'mvBoard', 'units'].includes(name)) note(`${name} refused ${q.error}`, seed, i); continue; }
      const old = d; d = q.doc; steps.push(name);
      let back;
      try { back = parseDocument(serializeDocument(d)); } catch (e) { note('REOPEN ' + e.message.replace(/[A-Z]\d+/g, '#').slice(0, 90), seed, `${i} ${name}`); break; }
      if (sorted(back) !== sorted(d)) { const ks = Object.keys(d).filter((k) => sorted(back[k]) !== sorted(d[k])); note('ROUNDTRIP ' + ks, seed, `${i} ${name}`); }
      const same = ['units', 'open', 'mvBoard', 'split', 'sheet'].includes(name) || (name === 'ustep' && cmd.type === 'renameStep') || (name === 'vars' && cmd.name) || (['shape', 'shape2', 'inside'].includes(name));
      if (!same && i % 6 && i < K - 1) { prev = null; continue; }
      try {
        const now = cuts(d); for (const [, x] of now) for (const w of x.rows) { seen[w.op + (w.error ? ' err' : '')] = (seen[w.op + (w.error ? ' err' : '')] ?? 0) + 1; if (w.moves.some((m) => !m.every(Number.isFinite))) note('NaN', seed, i); if (w.error && !w.error.match(/./)) note('blank', seed, i); if (w.moves.length && !w.error) { const low = w.moves.reduce((a, m) => Math.min(a, m[2]), 9e9) + w.box.zero.z; if (low < w.box.bottom - 6) note('deep', seed, i); } }
        const b2 = differ(now, cuts(back)); if (b2) note('REOPEN CUTS ' + b2.replace(/-?\d+(\.\d+)?/g, '#').slice(0, 90), seed, `${i} ${name} ${b2}`);
        if (same) { const was = cuts(old); let w;
          if (name === 'split') { const cur = [...now.values()].slice(); const o = [...was].filter(([k]) => k.startsWith((old.boards?.find((b) => !b.setup)?.id ?? 'one') + '/')); const moves = (l) => l.flatMap((x) => x.rows.filter((y) => !y.else && !y.error).map((y) => y.moves.length)).sort().join(); if (moves(o.map((x) => x[1])) !== moves(cur) && !old.boards) w = 'split cuts ' ; }
          else if (['shape', 'shape2', 'inside'].includes(name)) { for (const [k, x] of was) { const y = now.get(k); x.rows.forEach((a, j) => { const b = y.rows[j]; if (a.error || b.error || !a.shapes) return; if (differ(new Map([[k, { rows: [a] }]]), new Map([[k, { rows: [b] }]]))) w = 'picked toolpath changed by drawing a shape ' + a.op; }); } }
          else w = differ(was, now);
          if (w) note(`${name}${cmd.type === 'renameStep' ? ' rename' : ''} CHANGED CUTS ` + w.replace(/-?\d+(\.\d+)?/g, '#').slice(0, 90), seed, `${i} ${JSON.stringify(cmd).slice(0, 150)} ${w}`); }
      } catch (e) { note('PLAN throws ' + e.message.slice(0, 80), seed, `${i} ${name} ` + e.stack?.split('\n').slice(1, 4).join()); }
    }
  }
  console.log(bad, JSON.stringify(stat), JSON.stringify(seen));
}, 3000000);
