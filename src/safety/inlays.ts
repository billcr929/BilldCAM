// Made-up inlay jobs: a random shape set into a board, made with the same
// commands the app sends. Both halves go through the checker as G-code; then
// the plug is turned over on paper, pressed into the pocket and every spot is
// measured.

import { applyCommand, type Command } from '../core/commands';
import { openBoard } from '../core/boardCommands';
import { plugBoard, workBoard } from '../core/inlayCommands';
import { createDocument, type BilldDocument, type Inlay } from '../core/model';
import { findLoops } from '../core/regions';
import { exportGcode } from '../cam/export';
import { planCam } from '../cam/plan';
import { SCALE } from '../cam/clip';
import { Outline } from '../cam/medial';
import { shapesRegion } from '../cam/sheets';
import { centredStock } from '../cam/testJobs';
import { scribble, star, circle, box } from '../cam/testShapes';
import { check, type Finding, type Grid, type ProgramFile } from './checker';

function random(seed: number): () => number {
  let a = seed * 2654435761;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function run(doc: BilldDocument, cmd: Command): BilldDocument {
  const r = applyCommand(doc, cmd);
  if (!r.ok) throw new Error(`${cmd.type}: ${r.error}`);
  return r.doc;
}

/** Draw an area as straight lines and return the loop keys of what was drawn. */
export function draw(doc: BilldDocument, area: readonly (readonly { x: number; y: number }[])[], at: readonly [number, number] = [0, 0]): { doc: BilldDocument; keys: string[] } {
  const before = new Set(findLoops(doc, true).map((l) => l.key));
  let out = doc;
  for (const path of area) {
    const points = path.map((p) => ({ x: p.x / SCALE + at[0], y: p.y / SCALE + at[1] }));
    out = run(out, { type: 'addCurves', points, curves: points.map((_, i) => ({ kind: 'line' as const, a: i, b: (i + 1) % points.length })) });
  }
  return { doc: out, keys: findLoops(out, true).map((l) => l.key).filter((k) => !before.has(k)) };
}

export interface InlayJob {
  readonly doc: BilldDocument;
  readonly inlay: Inlay;
  readonly notes: string;
}

export function makeInlay(seed: number, kind?: Inlay['kind']): InlayJob {
  const r = random(seed);
  const between = (a: number, b: number) => a + (b - a) * r();
  const pick = <T>(list: readonly T[]): T => list[Math.floor(r() * list.length)]!;
  const k = kind ?? pick(['v', 'v', 'straight'] as const);
  const size = between(1, 2.2);
  const grow = (p: readonly (readonly { x: number; y: number }[])[]) => p.map((l) => l.map((q) => ({ x: Math.round(q.x * size), y: Math.round(q.y * size) })));
  const ring = [...circle(0, 0, 18), ...box(-9, -9, 9, 9).map((p) => [...p].reverse())];
  const area = grow(k === 'v' ? pick([scribble(seed), scribble(seed + 1000), star(5, 20, 9), ring]) : pick([star(5, 24, 14), ring, box(-15, -10, 15, 10), circle(0, 0, 14)]));
  const drawn = draw(createDocument(pick(['in', 'mm'] as const)), area, [between(-20, 20), between(-20, 20)]);
  let doc = run(drawn.doc, {
    type: 'setStock',
    stock: centredStock(240, {
      thickness: { kind: 'custom', t: between(10, 20) },
      zZero: pick(['top', 'bottom'] as const),
      xyZero: { kind: 'anchor', fx: pick([0, 0.5, 1] as const), fy: pick([0, 0.5, 1] as const) },
    }),
  });
  const pocketDepth = between(2.5, 5);
  doc = run(doc, { type: 'addInlay', kind: k, shapes: drawn.keys, pocketDepth, glueGap: between(0, 0.9), sawGap: between(0.8, 2.5), clearance: between(0, 0.25), thickness: between(9, 15) });
  const inlay = doc.inlays![0]!;
  const notes = [`${k} inlay, seed ${seed}`, JSON.stringify(inlay)];
  for (const half of [workBoard(doc, inlay.id)!, plugBoard(doc, inlay.id)!]) {
    doc = openBoard(doc, half.id);
    for (const t of doc.toolpaths) {
      if (r() < 0.3) doc = run(doc, { type: 'updateToolpath', id: t.id, patch: { direction: 'conventional' } });
      if (t.clears && r() < 0.5) doc = run(doc, { type: 'updateToolpath', id: t.id, patch: { toolId: pick(['em125', 'em250']) } });
      else if (t.clears && r() < 0.3) doc = run(doc, { type: 'setClearing', id: t.clears, toolId: null });
      // A 90° bit reaches half its width deep.
      if (t.op === 'vcarve' && r() < 0.4 && inlay.pocketDepth - inlay.glueGap + inlay.sawGap < 6.3) doc = run(doc, { type: 'updateToolpath', id: t.id, patch: { toolId: 'vb90' } });
      if (t.op === 'profileOutside' && r() < 0.3) doc = run(doc, { type: 'updateToolpath', id: t.id, patch: { plungeStraight: true } });
    }
    notes.push(...doc.toolpaths.map((t) => `${t.name}: ${t.toolId} ${t.direction}`));
  }
  return { doc: openBoard(doc, workBoard(doc, inlay.id)!.id), inlay, notes: notes.join('\n') };
}

export interface Half {
  readonly findings: readonly Finding[];
  /** What is left, over a block centred on the art. Heights are below the board's top. */
  readonly grid: Grid;
}

/** One half's G-code, exactly as saved, over its own stock and again on a fine grid round the art. */
export function cutHalf(doc: BilldDocument, half: 'pocket' | 'plug', cell: number): Half {
  const inlay = doc.inlays![0]!;
  const on = openBoard(doc, (half === 'plug' ? plugBoard(doc, inlay.id) : workBoard(doc, inlay.id))!.id);
  const plan = planCam(on);
  const files = exportGcode(on, plan, 'x', 'perBit');
  if (typeof files === 'string') throw new Error(`${half}: ${files}`);
  if (typeof plan.stock === 'string') throw new Error(plan.stock);
  const live = plan.rows.filter((r) => r.toolpath?.enabled && !r.nothing);
  let next = 0;
  const programs: ProgramFile[] = files.map((f) => {
    const n = (f.text.match(/\(\s*Operation \d+:/g) ?? []).length;
    const operations = live.slice(next, (next += n)).map((r) => {
      const { type, diameter, number, angle } = r.tool!;
      return { name: r.spec.name, bit: { type, diameter, number, ...(angle === undefined ? {} : { angle }) }, rpm: r.cut!.rpm, feed: r.cut!.feed, plunge: r.cut!.plunge, passDepth: r.cut!.stepdown };
    });
    return { gcode: f.text, bit: operations[0]!.bit, operations };
  });
  const s = plan.stock;
  const { x: zx, y: zy, z: zz } = s.zero;
  const block = { minX: s.minX - zx, maxX: s.maxX - zx, minY: s.minY - zy, maxY: s.maxY - zy, bottom: s.bottom - zz, top: s.top - zz };
  const { findings } = check(programs, block, Math.max(0.25, (s.maxX - s.minX) / 400));

  const art = shapesRegion(doc, inlay.shapes)!.flat();
  const xs = art.map((p) => p.x / SCALE);
  const ys = art.map((p) => p.y / SCALE);
  const [w, l] = [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
  // The plug's art is in the middle of its stock.
  const [cx, cy] = half === 'plug' ? [(s.minX + s.maxX) / 2, (s.minY + s.maxY) / 2] : [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
  const round = (v: number) => (Math.ceil(v / 2 / cell) + 0.5) * cell;
  const [hw, hl] = [round(w + 12), round(l + 12)];
  const near = { minX: cx - hw - zx, maxX: cx + hw - zx, minY: cy - hl - zy, maxY: cy + hl - zy, bottom: -1000, top: s.top - zz };
  return { findings, grid: check(programs, near, cell).grid };
}

export interface Fit {
  /** Most the two boards would push into each other, mm. */
  readonly clash: number;
  /** Widest opening along the seam, seen from above, mm. */
  readonly seam: number;
  /** Least room left under the plug, and between the boards; Infinity where there is nowhere to measure. */
  readonly glue: number;
  readonly saw: number;
}

/** An insert, the way up it was cut, over its pocket. */
function dropIn(inlay: Inlay, pocket: Grid, plug: Grid, inside: (i: number, j: number) => boolean): Fit {
  const { nx, ny, cell } = pocket;
  const uncut = (k: number) => plug.top - plug.h[k]! < 1e-3;
  // The pieces left standing are the insert, the wood round it and what fell out of its holes.
  const insert = new Uint8Array(nx * ny);
  const seen = new Uint8Array(nx * ny);
  for (let s = 0; s < seen.length; s++) {
    if (seen[s] || !uncut(s)) continue;
    const piece = [s];
    seen[s] = 1;
    let ours = 0;
    for (let at = 0; at < piece.length; at++) {
      const k = piece[at]!;
      const [i, j] = [k % nx, Math.floor(k / nx)];
      if (inside(i, j)) ours++;
      for (const n of [i > 0 ? k - 1 : -1, i < nx - 1 ? k + 1 : -1, k - nx, k + nx])
        if (n >= 0 && n < seen.length && !seen[n] && uncut(n)) {
          seen[n] = 1;
          piece.push(n);
        }
    }
    if (ours > piece.length / 2) for (const k of piece) insert[k] = 1;
  }
  const deep = (k: number) => pocket.top - pocket.h[k]! > inlay.pocketDepth - 0.02;
  let [clash, hole, wood, edge] = [0, 0, 0, 0];
  for (let k = nx; k < insert.length - nx; k++) {
    if (deep(k)) hole++;
    if (!insert[k]) continue;
    wood++;
    const around = [k - 1, k + 1, k - nx, k + nx].filter((n) => insert[n]).length;
    if (around < 4) edge++;
    // Right at the edge a grid cell can't tell.
    else if (!deep(k)) clash++;
  }
  return { clash: clash * cell, seam: wood ? ((hole - wood) / edge) * cell : Infinity, glue: Infinity, saw: Infinity };
}

/** Press the plug of a V-carved inlay in, or drop a straight insert in, and measure. */
export function fit(doc: BilldDocument, pocket: Grid, plug: Grid): Fit {
  const inlay = doc.inlays![0]!;
  const o = new Outline(shapesRegion(doc, inlay.shapes)!);
  const art = shapesRegion(doc, inlay.shapes)!.flat();
  const mid = (v: number[]) => (Math.min(...v) + Math.max(...v)) / 2 / SCALE;
  const [cx, cy] = [mid(art.map((p) => p.x)), mid(art.map((p) => p.y))];
  const { nx, ny, cell } = pocket;
  const out = { clash: 0, seam: 0, glue: Infinity, saw: Infinity };
  if (inlay.kind === 'straight') return dropIn(inlay, pocket, plug, (i, j) => o.inside(cx + (i - (nx - 1) / 2) * cell, cy + (j - (ny - 1) / 2) * cell));
  const depthIn = inlay.pocketDepth - inlay.glueGap;
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const [x, y] = [cx + (i - (nx - 1) / 2) * cell, cy + (j - (ny - 1) / 2) * cell];
      const hole = pocket.top - pocket.h[j * nx + i]!;
      const d = o.distance(x, y);
      const inside = o.inside(x, y);
      // Turned over left to right.
      const cut = plug.top - plug.h[j * nx + (nx - 1 - i)]!;
      const gap = hole - (depthIn - cut);
      // Past the cleared board the plug has been cut free.
      if (d > 2.5 && !inside) continue;
      out.clash = Math.max(out.clash, -gap);
      if (inside && d < 0.2) out.seam = Math.max(out.seam, gap);
      if (inside && d > inlay.pocketDepth + 0.35) out.glue = Math.min(out.glue, gap);
      if (!inside && d > inlay.sawGap + 0.2) out.saw = Math.min(out.saw, gap);
    }
  return out;
}
