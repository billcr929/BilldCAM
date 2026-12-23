// @ts-nocheck
import { test } from 'vitest'; import { createDocument } from '../core/model'; import { applyCommand } from '../core/commands'; import { run } from '../safety/jobs'; import { loadSolver } from '../core/solver'; import { splitLoops } from '../core/areas'; import { findLoops } from '../core/regions'; import { shapesRegion } from '../cam/sheets'; import { areaMm2 } from '../cam/clip'; import { MATERIALS } from '../cam/materials';
await loadSolver();
const line = (x0, y0, x1, y1) => ({ type: 'addCurves', points: [{ x: x0, y: y0 }, { x: x1, y: y1 }], curves: [{ kind: 'line', a: 0, b: 1 }] });
const rect = (x0, y0, x1, y1) => ({ type: 'addCurves', points: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => ({ x, y })), curves: [0, 1, 2, 3].map((i) => ({ kind: 'line', a: i, b: (i + 1) % 4 })) });
test('x', () => { let d = run(createDocument('mm'), rect(0, 0, 100, 60)); d = run(d, line(50, -10, 50, 70));
  d = run(d, { type: 'setStock', stock: { size: { kind: 'box', minX: -50, minY: -50, maxX: 200, maxY: 200 }, thickness: { kind: 'custom', t: 20 }, modelAt: 'top', zZero: 'top', xyZero: { kind: 'anchor', fx: 0, fy: 0 }, safeZ: 5, material: MATERIALS[0] } });
  const whole = findLoops(d, true)[0].key, halves = splitLoops(d, true).map((l) => l.key); console.log(whole, halves);
  for (const [n, key] of [['whole', whole], ['half', halves[0]], ['half2', halves[1]]]) { let q = run(d, { type: 'addToolpath', toolpath: { name: 'P', op: 'pocket', toolId: 'em125', direction: 'climb', tabs: 0, enabled: true, shapes: [key], startDepth: 0, cutDepth: 5 } });
    const A = (e) => { const R = shapesRegion(e, e.toolpaths[0].shapes, false); return e.toolpaths[0].shapes + ' ' + (R ? areaMm2(R).toFixed(0) : 'RED'); };
    console.log(n, A(q));
    const q2 = run(q, n === 'half2' ? line(75, 70, 110, 45) : line(-10, 40, 25, 70)); console.log('  line across', A(q2));
    for (const [m, cmd] of [['node on it', { type: 'insertNodes', at: [{ curveId: Object.keys(d.sketch.curves)[0], t: 0.3 }] }], ['node top', { type: 'insertNodes', at: [{ curveId: Object.keys(d.sketch.curves)[2], t: 0.3 }] }], ['curve bottom', { type: 'convertCurves', ids: [Object.keys(d.sketch.curves)[0]], to: 'curve' }], ['curve top', { type: 'convertCurves', ids: [Object.keys(d.sketch.curves)[2]], to: 'curve' }], ['curve left', { type: 'convertCurves', ids: [Object.keys(d.sketch.curves)[3]], to: 'curve' }], ['node left', { type: 'insertNodes', at: [{ curveId: Object.keys(d.sketch.curves)[3], t: 0.3 }] }], ['node on the middle line', { type: 'insertNodes', at: [{ curveId: Object.keys(d.sketch.curves)[4], t: 0.3 }] }]]) { const r = applyCommand(q2, cmd); console.log('   ', m, r.ok ? A(r.doc) : r.error); }
  } });
