import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { modelOnBoard } from '../cam/boards';
import { postJob, simPrograms } from '../cam/export';
import { planCam } from '../cam/plan';
import { camModel } from '../cam/recognize';
import { modelOnSheet } from '../cam/sheets';
import { createGrid, simulate } from '../cam/sim';
import type { StockBox } from '../cam/stock';
import { HARD_MAPLE, IN, run } from '../cam/testJobs';
import { openBoard } from '../core/boardCommands';
import { distToSegment, type Vec } from '../core/geometry';
import { createDocument } from '../core/model';
import { pointInPolygon } from '../core/regions';
import { topView } from '../core/solid';
import { importCommand, readImport } from '../fusion/place';
import { parseParts } from '../fusion/read';
import { verify } from './verify';

// Parts from the Fusion add-in, all the way to G-code: every suggested
// toolpath is accepted and its G-code goes through the second simulator.

const file = parseParts(readFileSync('src/fusion/samples/parts.billdparts', 'utf8'));
const from = readImport(file, createDocument());
const cmd = importCommand(createDocument(), from, {
  picked: new Set(from.groups.flatMap((g) => g.parts.map((p) => p.key))),
  sheets: Object.fromEntries(from.groups.map((g) => [g.key, { width: 36 * IN, length: 34 * IN }])),
  spacing: { gap: 0.375 * IN, edge: 0.5 * IN },
  stock: { zZero: 'top', xyZero: { kind: 'anchor', fx: 0, fy: 0 }, safeZ: 5, material: HARD_MAPLE },
});
if (typeof cmd === 'string') throw new Error(cmd);
const job = run(createDocument(), cmd);

describe('parts from Fusion', () => {
  const sheets = job.boards!.flatMap((b) => Array.from({ length: openBoard(job, b.id).sheets?.count ?? 1 }, (_, k) => [b.name, k] as const));
  it.each(sheets)('%s, sheet %i cuts safely', (name, k) => {
    const open = openBoard(job, job.boards!.find((b) => b.name === name)!.id);
    let doc = open.sheets ? { ...open, sheets: { ...open.sheets, active: k } } : open;
    const { proposals } = planCam(doc);
    doc = run(doc, { type: 'acceptToolpaths', toolpaths: proposals.map((p) => p.spec) });
    // Left off: what is only on other sheets, and holes the row itself says the bit doesn't fit.
    const off = planCam(doc).rows.filter((r) => r.elsewhere || r.error);
    for (const r of off) {
      if (!r.elsewhere) expect(r.error, r.spec.name).toBe('The bit is too big to fit');
      doc = run(doc, { type: 'updateToolpath', id: r.toolpath!.id, patch: { enabled: false } });
    }
    // The checker looks for dangerous moves; what is cut is compared with the model below.
    const anywhere = { key: '', edge: () => 0, outline: [] };
    const v = verify({ seed: 0, doc, mode: 'single', partTop: 0, parts: [anywhere, anywhere], cuts: [], notes: [] });
    expect(v.toolpaths).toBeGreaterThan(0);
    expect(v.issues).toEqual([]);

    const plan = planCam(doc);
    const stock = plan.stock as StockBox;
    const posted = postJob(doc, plan, 'x');
    if (typeof posted === 'string') throw new Error(posted);
    const cell = 1;
    const grid = createGrid(stock, stock.bottom, stock.top, cell);
    expect(typeof simulate(grid, simPrograms(posted), stock.zero)).not.toBe('string');
    const shapes = topView(modelOnSheet(doc, modelOnBoard(doc, camModel(doc)), stock)).flatMap((l) => l.shapes.map((x) => ({ z: l.z, x })));
    const onEdge = (p: Vec, poly: readonly Vec[]) => poly.some((a, i) => distToSegment(p, a, poly[(i + 1) % poly.length]!) < 0.02);
    let worst = 0;
    let kept = 0;
    for (let j = 0; j < grid.ny; j++)
      for (let i = 0; i < grid.nx; i++) {
        const p: Vec = [grid.x0 + i * cell, grid.y0 + j * cell];
        const over = grid.h[j * grid.nx + i]!;
        if (over > stock.top - 1e-3) {
          kept++;
          continue;
        }
        const hit = shapes.find(({ x }) => pointInPolygon(p, x.outer) && !x.holes.some((h) => pointInPolygon(p, h)));
        if (hit && hit.z - over > worst && ![hit.x.outer, ...hit.x.holes].some((q) => onEdge(p, q))) worst = hit.z - over;
      }
    expect(kept).toBeGreaterThan(0);
    expect(worst).toBeLessThan(0.02);
  }, 60_000);
});
