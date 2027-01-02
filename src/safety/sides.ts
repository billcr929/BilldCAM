// Made-up side setups: a part with grooves and steps cut from its face, stood
// up on one of its sides, with holes and pockets cut into that side. What the
// side looks like is worked out here from the sizes the part was drawn with.

import type { Material, Stock, Tool } from '../core/model';
import { createDocument } from '../core/model';
import { nextBoardSpot } from '../cam/boards';
import { planCam } from '../cam/plan';
import { draw, run, type Cut, type Job } from './jobs';
import { Rand, polygon, randomShape, rectangle } from './shapes';

export function sideJob(seed: number): Job {
  const r = new Rand(seed * 104729 + 7);
  const notes: string[] = [];
  let doc = createDocument(r.chance(0.6) ? 'in' : 'mm');
  // The part lies at any angle; its front edge is the side to cut.
  const [long, deep, thick] = [r.num(50, 130), r.num(30, 80), r.num(12, 40)];
  const turn = r.chance(0.4) ? r.pick([0, 90, 180, 270]) : r.num(0, 360);
  const [c, s] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
  const at = (x: number, y: number) => [x * c - y * s, x * s + y * c] as const;
  const quad = (x0: number, y0: number, x1: number, y1: number) => polygon([at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)]);
  notes.push(`part ${long} x ${deep} x ${thick} at ${turn}°`);
  const part = draw(doc, quad(0, 0, long, deep));
  doc = run(part.doc, { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: part.key }], start: { kind: 'sketch' }, go: { kind: 'distance', d: thick } });
  const front = Object.values(doc.sketch.curves).find((l) => {
    if (l.kind !== 'line') return false;
    const [a, b] = [doc.sketch.points[l.a]!, doc.sketch.points[l.b]!];
    const [m, n] = at(long / 2, 0);
    return Math.hypot((a.x + b.x) / 2 - m, (a.y + b.y) / 2 - n) < 1e-6;
  })!.id;

  // Seen from the side: x along the edge, y up the part's thickness, floors above the far side.
  type Recess = { x0: number; x1: number; y0: number; floor: number };
  const recesses: Recess[] = [];
  for (let k = r.int(0, 3); k > 0; k--) {
    const run0 = r.chance(0.3) ? 0 : r.num(0, long * 0.7);
    const run1 = run0 === 0 && r.chance(0.5) ? long : Math.min(long, run0 + r.num(5, long * 0.4));
    const back = r.chance(0.25) ? deep : r.num(3, deep * 0.8);
    const down = r.num(2, thick * 0.8);
    // Overhanging the edges, as a user draws a groove.
    // By a different amount each, so no two grooves share a corner.
    const over = () => r.num(1, 5);
    const g = draw(doc, quad(run0 === 0 ? -over() : run0, -over(), run1 === long ? long + over() : run1, back === deep ? deep + over() : back));
    doc = run(g.doc, { type: 'addStep', kind: 'cut', profiles: [{ kind: 'shape', key: g.key }], start: { kind: 'height', z: thick }, go: { kind: 'distance', d: down } });
    recesses.push({ x0: run0, x1: run1, y0: thick - down, floor: deep - back });
    notes.push(`groove ${run0}..${run1}, ${back} in, ${down} down`);
  }

  const sizes = [3, 3.175, 6, 6.35, 9.525];
  const bits: Tool[] = [0, 1, 2].map((i) => ({ id: `b${i}`, name: `Bit ${i + 1}`, type: 'flat', diameter: r.pick(sizes), flutes: 2, number: i + 1 }));
  const rate = () => ({ rpm: r.int(80, 240) * 100, feed: r.num(800, 5000), plunge: r.num(100, 700), stepdown: r.num(0.8, 8), stepover: r.num(0.1, 0.85) });
  const material: Material = { id: 'made-up', name: 'Made up', pocketTool: r.pick(bits).id, profileTool: r.pick(bits).id, tools: bits, cuts: bits.map((b) => ({ toolId: b.id, ...rate() })), tabWidth: r.num(2, 8), tabHeight: r.num(0.5, 4) };
  const flat: Stock = { size: { kind: 'box', minX: -200, minY: -200, maxX: 200, maxY: 200 }, thickness: { kind: 'model' }, modelAt: 'top', zZero: 'top', xyZero: { kind: 'anchor', fx: 0, fy: 0 }, safeZ: 5, material };
  doc = run(doc, { type: 'setStock', stock: flat });
  const margin = r.chance(0.6) ? 0 : r.num(1, 30);
  const turned = r.chance(0.4);
  const spot = nextBoardSpot(doc);
  const extra = r.chance(0.25) ? r.num(0.5, 6) : 0;
  const anchor = () => r.pick([0, 0.5, 1] as const);
  const stock: Stock = {
    ...flat,
    size: { kind: 'side', edge: front, turned, margin, ...spot, w: 0, l: 0, h: 0, curves: [] },
    thickness: extra ? { kind: 'custom', t: deep + extra } : { kind: 'model' },
    modelAt: r.pick(['top', 'bottom'] as const),
    zZero: r.pick(['top', 'bottom'] as const),
    xyZero: { kind: 'anchor', fx: anchor(), fy: anchor() },
    safeZ: r.num(1.5, 15),
  };
  doc = run(doc, { type: 'addBoard', stock });
  notes.push(`side setup${turned ? ', turned' : ''}, margin ${margin}, ${extra} extra`);

  // A groove over the whole face leaves a thinner part.
  const high = Math.min(thick, ...recesses.filter((q) => q.x0 === 0 && q.x1 === long && q.floor === 0).map((q) => q.y0));
  // Where a spot on the stock is on the part: along the edge, and up its thickness.
  const [x0, y0] = [spot.x + margin, spot.y + margin];
  const onPart = (x: number, y: number) => (turned ? ([y - y0, high - (x - x0)] as const) : ([x - x0, y - y0] as const));
  const box = turned ? rectangle(x0 + high / 2, y0 + long / 2, high, long) : rectangle(x0 + long / 2, y0 + high / 2, long, high);
  const slab = (q: Recess) => {
    const e = rectangle((q.x0 + q.x1) / 2, (q.y0 + thick) / 2, q.x1 - q.x0, thick - q.y0).edge;
    return (x: number, y: number) => e(...onPart(x, y));
  };
  // A groove right through from side to side is no longer part of the outline.
  const gone = recesses.filter((q) => q.floor === 0).map(slab);
  const parts = [{ key: '', edge: (x: number, y: number) => gone.reduce((d, g) => Math.max(d, -g(x, y)), box.edge(x, y)), outline: box.outline }];
  const cuts: Cut[] = recesses.filter((q) => q.floor > 0).map((q) => ({ stepId: '', key: '', edge: slab(q), floor: q.floor }));

  const floorAt = (x: number, y: number) => cuts.reduce((f, k) => (k.edge(x, y) < 0 ? Math.min(f, k.floor) : f), deep);
  const [w, l] = turned ? [high, long] : [long, high];
  for (let k = r.int(1, 3); k > 0; k--) {
    for (let tries = 0; tries < 30; tries++) {
      const p = randomShape(r, x0 + r.num(0, w), y0 + r.num(0, l), r.num(4, thick));
      if (!p.outline.every(([x, y]) => parts[0]!.edge(x, y) < -0.6)) continue;
      // Clear of the edges of the grooves and of each other, so each stays a feature of its own.
      const base = floorAt(...p.outline[0]!);
      if (cuts.some((q) => { const d = p.outline.map(([x, y]) => q.edge(x, y)); return Math.min(...d) < 0.6 && Math.max(...d) > -0.6; }) || base < 4) continue;
      const g = draw(doc, p);
      // A hole inside a pocket is cleared by the hole's own toolpath, which the bit may be too big for.
      const own = cuts.some((q) => q.stepId && q.edge(...p.outline[0]!) < 0);
      const depth = !own && r.chance(0.2) ? null : r.num(0.5, base * 0.7);
      doc = run(g.doc, { type: 'addStep', kind: 'cut', profiles: [{ kind: 'shape', key: g.key }], start: { kind: 'top' }, go: depth === null ? { kind: 'through' } : { kind: 'distance', d: depth } });
      cuts.push({ stepId: doc.steps[doc.steps.length - 1]!.id, key: g.key, edge: p.edge, floor: depth === null ? -Infinity : base - depth });
      notes.push(`${depth === null ? 'hole' : `pocket ${depth} deep`}: ${p.what}`);
      break;
    }
  }

  doc = run(doc, ...(planCam(doc).proposals.length ? [{ type: 'acceptToolpaths' as const, toolpaths: planCam(doc).proposals.map((p) => p.spec) }] : []));
  for (const t of doc.toolpaths) {
    if (r.chance(0.3)) doc = run(doc, { type: 'updateToolpath', id: t.id, patch: { direction: 'conventional' } });
    if (r.chance(0.3)) doc = run(doc, { type: 'updateToolpath', id: t.id, patch: { sideFinish: { passes: r.int(1, 2), step: r.num(0.05, 0.4), reverse: false } } });
  }
  for (const row of planCam(doc).rows) {
    if (!row.error) continue;
    notes.push(`refused: ${row.spec.name}: ${row.error}`);
    doc = run(doc, { type: 'deleteToolpath', id: row.toolpath!.id });
  }
  return { seed, doc, mode: r.pick(['single', 'single', 'perBit', 'perBit', 'perTool', 'perToolpath'] as const), partTop: deep, parts, cuts, notes };
}
