// @ts-nocheck
import { test } from 'vitest'; import { applyCommand } from '../core/commands'; import { createDocument } from '../core/model'; import { findLoops } from '../core/regions'; import { planCam } from '../cam/plan'; import { IN, centredStock, rectCommand, run } from '../cam/testJobs'; import { translate, mirrorAbout, rotateAbout } from '../core/editCommands';
const circ = (x, y, r) => ({ type: 'addCurves', points: [{ x: x * IN, y: y * IN }], curves: [{ kind: 'circle', center: 0, r: r * IN }] });
test('h', () => {
  let d = run(createDocument('in'), rectCommand(-4 * IN, -2 * IN, 4 * IN, 2 * IN), circ(-2, 0, 0.5), circ(2, 0, 0.75));
  const L = findLoops(d, true).sort((a, b) => b.area - a.area);
  d = run(d, { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: L[0].key }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 0.5 * IN } }, { type: 'addStep', kind: 'cut', profiles: [{ kind: 'shape', key: L[1].key }, { kind: 'shape', key: L[2].key }], start: { kind: 'top' }, go: { kind: 'through' } }, { type: 'setStock', stock: centredStock(12 * IN) });
  d = run(d, { type: 'acceptToolpaths', toolpaths: planCam(d).proposals.map((x) => x.spec) });
  const small = planCam(d).rows.find((r) => r.feature?.kind === 'hole' && Math.abs(r.moves[1].x + 2 * IN) < 30); 
  d = run(d, { type: 'updateToolpath', id: small.toolpath.id, patch: { name: 'Bearing hole', leaveSides: -0.02 * IN, toolId: 'em125' } });
  const show = (n, q) => console.log(n, planCam(q).rows.map((r) => [r.spec.name, r.tool?.name, r.error, r.moves.length && [Math.min(...r.moves.map((m) => m.x)) / IN, Math.max(...r.moves.map((m) => m.x)) / IN].map((v) => +v.toFixed(3)).join('..')]), 'proposals', planCam(q).proposals.map((x) => x.spec.name));
  const ids = Object.keys(d.sketch.curves); show('as made', d);
  show('moved 1"', run(d, { type: 'transformCurves', ids, m: translate(IN, 0) }));
  show('flipped', run(d, { type: 'transformCurves', ids, m: mirrorAbout([0, 0], 'x') }));
  show('turned 180', run(d, { type: 'transformCurves', ids, m: rotateAbout([0, 0], 180) }));
});
