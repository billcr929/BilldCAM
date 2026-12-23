// @ts-nocheck
import { test } from 'vitest'; import { applyCommand } from '../core/commands'; import { createDocument } from '../core/model'; import { loopTable, splitLoops, isSplit } from '../core/areas'; import { translate, mirrorAbout, rotateAbout, scaleAbout, apply } from '../core/editCommands'; import { Rand, randomShape } from '../safety/shapes'; import { run } from '../safety/jobs';
import { parseDocument, serializeDocument } from '../core/file';
const cen = (p) => { let a = 0, x = 0, y = 0; p.forEach((q, i) => { const n = p[(i + 1) % p.length]; const k = q[0] * n[1] - n[0] * q[1]; a += k; x += (q[0] + n[0]) * k; y += (q[1] + n[1]) * k; }); return [x / 3 / a, y / 3 / a]; };
test('split', () => { const c = {}; const add = (k, s) => { (c[k] ??= []).push(s); };
  for (let seed = 1; seed <= 400; seed++) { const r = new Rand(seed * 31); let d = createDocument('mm'); const k = r.int(2, 3); for (let i = 0; i < k; i++) d = run(d, randomShape(r, r.num(-25, 25), r.num(-25, 25), r.num(30, 80)).add);
    if (r.chance(0.3)) { const q = r.pick(Object.keys(d.sketch.points)); const f = applyCommand(d, { type: 'addFillet', kind: 'fillet', size: 3, points: [q] }); if (f.ok) d = f.doc; }
    const ls = splitLoops(d, true); const ids = Object.keys(d.sketch.curves);
    for (const [n, m] of [['move', translate(13.3, -7)], ['turn', rotateAbout([3, 4], r.num(-180, 180))], ['flipX', mirrorAbout([0, 0], 'x')], ['flipY', mirrorAbout([0, 0], 'y')], ['scale', scaleAbout([0, 0], 1.3)]]) {
      const e = run(d, { type: 'transformCurves', ids, m }); const t = loopTable(e); const s2 = n.startsWith('scale') ? 1.69 : 1;
      for (const l of ls) { const g = t.get(l.key); const kind = isSplit(l.key) ? 'split' : 'whole'; if (!g) { add(`${n} ${kind} gone`, seed); continue; } const w = apply(m, cen(l.polygon)), h = cen(g.polygon); if (Math.hypot(w[0] - h[0], w[1] - h[1]) > 0.3 || Math.abs(g.area / l.area / s2 - 1) > 0.02) add(`${n} ${kind} OTHER AREA`, seed); else add(`${n} ok`, seed); } }
    const t = loopTable(parseDocument(serializeDocument(d))); for (const l of ls) if (!t.get(l.key)) add('reopen gone', seed);
  }
  console.log(Object.fromEntries(Object.entries(c).map(([k, v]) => [k, [v.length, [...new Set(v)].slice(0, 6).join()]])));
}, 600000);
