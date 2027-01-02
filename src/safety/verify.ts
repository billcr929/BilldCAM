// One made-up job, start to finish: get the G-code the app would save, run it
// through the checker, then compare the wood that's left with what was asked.

import { exportGcode } from '../cam/export';
import { planCam, type PlannedRow } from '../cam/plan';
import { check, type Asked, type Danger, type Finding, type Grid, type ProgramFile } from './checker';
import { MACH3, operationsOf, type FileMode, type PostDefinition } from '../cam/post';
import type { Dialect } from './interpreter';
import type { Job } from './jobs';
import type { BilldDocument } from '../core/model';
import type { StockBox } from '../cam/stock';
import { layoutTiles, type TileLayout } from '../cam/tiles';

export type Fault = Danger | 'gouge' | 'stray-cut' | 'not-cleared' | 'tabs-cut' | 'fewer-tabs';

export interface Issue extends Omit<Finding, 'danger'> {
  readonly fault: Fault;
}

export interface Verdict {
  readonly issues: readonly Issue[];
  readonly moves: number;
  readonly toolpaths: number;
  readonly files: readonly { readonly name: string; readonly text: string }[];
}

/** Position error allowed, mm: curves are cut as short lines within 0.005 mm twice over, then rounded. */
const XY_TOL = 0.04;
const Z_TOL = 0.02;

/** What the user asked of a toolpath. Finish passes may be set to bite deeper than the pass depth. */
export function asked(row: PlannedRow): Asked {
  const floor = row.spec.bottomFinish;
  const carving = row.spec.op === 'relief3dFinish';
  const { type, diameter, number, angle, tip, taper, cutLength, shank, stickOut, nut } = row.tool!;
  if (type !== 'flat' && type !== 'ball' && type !== 'vbit' && type !== 'taperball') throw new Error(`The checker doesn’t know this bit: ${type}`);
  return {
    name: row.spec.name,
    bit: {
      type,
      diameter,
      number,
      ...(angle === undefined ? {} : { angle }),
      ...(type === 'taperball' ? { tip, taper } : {}),
      ...(cutLength !== undefined && shank !== undefined && stickOut !== undefined && nut !== undefined ? { body: { cutLength, shank, stickOut, nut } } : {}),
    },
    rpm: row.cut!.rpm,
    feed: Math.max(row.cut!.feed, row.spec.sideFinish?.feed ?? 0),
    plunge: row.cut!.plunge,
    // Bill's choice (12-27): a toolpath keeps its start depth whatever else is ticked, warned on its row, so
    // with the wood above left standing its first passes go that much deeper.
    passDepth: Math.max(row.spec.singleDepth ? Infinity : 0, row.cut!.stepdown, row.spec.sideFinish?.depth ?? 0, floor ? floor.leave / floor.passes : 0) + (carving ? 0.05 : 0) + (row.woodAbove ?? 0),
    // As deep as the user typed, into the spoilboard too, but no deeper.
    ...(row.into ? { into: row.into } : {}),
    // 3D finishing knows the wood only on a grid, so a bite may come out a hair over.
    // Beside the steep walls of a 3D model the last lines shave the side, as a light finishing pass does.
    ...(carving ? { shave: Math.min(0.15, diameter * 0.08) } : {}),
  };
}

/** How far below the top of the stock a toolpath starts, mm. */
const startsBelow = (r: PlannedRow, stock: StockBox) => Math.max(0, stock.top - (r.depth ?? 0) - r.moves.reduce((z, m) => Math.min(z, m.z), Infinity) + (r.spec.leaveBottom ?? 0));

/** The job's G-code, run through the checker. `cell` is how fine the wood is, mm. */
export function cutJob(doc: BilldDocument, name: string, mode: FileMode, cellOf: (live: readonly PlannedRow[], stock: StockBox) => number, machine: PostDefinition = MACH3) {
  const plan = planCam(doc);
  const stock = plan.stock;
  if (typeof stock === 'string') throw new Error(stock);
  const live = plan.rows.filter((r) => r.toolpath?.enabled && !r.nothing);
  const saved = live.length === 0 ? [] : exportGcode(doc, plan, name, mode, machine);
  if (typeof saved === 'string') throw new Error(saved);

  const tiles = layoutTiles(doc, plan);
  if (typeof tiles === 'string') throw new Error(tiles);
  if (tiles && tiles.count > 1) return { ...checkTiles(doc, saved, live, tiles, stock, cellOf(live, stock), machine), live, rows: plan.rows, stock, files: saved };

  // A file per bit takes toolpaths out of list order, so each is found by its moves.
  let next = 0;
  const files: ProgramFile[] = saved.map((f) => {
    const n = (f.text.match(/\(\s*Operation \d+:/g) ?? []).length;
    const rows = operationsOf(f) ? operationsOf(f)!.map((op) => live.find((r) => r.moves === op.moves)!) : live.slice(next, next + n);
    if (rows.length !== n || rows.some((r) => !r)) throw new Error(`${f.name}: its toolpaths can't be found`);
    // What stands above a toolpath's start may be left to a file cut after this one.
    const operations = rows.map((r) => (mode === 'perTool' && !r.woodAbove ? asked({ ...r, woodAbove: startsBelow(r, stock) }) : asked(r)));
    next += n;
    return { gcode: f.text, bit: operations[0]!.bit, operations };
  });
  if (next !== live.length) throw new Error(`${live.length} toolpaths but ${next} in the files`);

  return { ...check(files, blockOf(stock), cellOf(live, stock), machine.id as Dialect), live, rows: plan.rows, stock, files: saved };
}

/** The stock in the machine's coordinates. */
const blockOf = ({ zero: { x, y, z }, ...s }: StockBox) => ({ minX: s.minX - x, maxX: s.maxX - x, minY: s.minY - y, maxY: s.maxY - y, bottom: s.bottom - z, top: s.top - z });

/** A tiled job's files over one block that slides as the user is told to slide it. */
function checkTiles(doc: BilldDocument, saved: readonly { readonly name: string; readonly text: string }[], live: readonly PlannedRow[], tiles: TileLayout, stock: StockBox, cell: number, machine: PostDefinition) {
  const files = saved.map((f): ProgramFile => {
    const k = Number(/-tile-(\d+)-of-/.exec(f.name)![1]) - 1;
    const operations = [...f.text.matchAll(/\( Operation \d+: (.*) \)/g)].map(([, name]): Asked => {
      if (name === 'Pin holes') return { ...asked({ ...live[0]!, spec: { ...live[0]!.spec, name, op: 'pocket', bottomFinish: undefined, sideFinish: undefined }, tool: tiles.pins!.tool, cut: tiles.pins!.cut }), into: doc.stock!.tiling!.pins!.into };
      const row = live.find((r) => r.spec.name === name);
      if (!row) throw new Error(`No toolpath called ${name}`);
      return asked(row);
    });
    const slid = k * tiles.step * tiles.dir;
    return { gcode: f.text, bit: operations[0]!.bit, operations, at: tiles.axis === 'x' ? { x: slid, y: 0 } : { x: 0, y: slid } };
  });
  return check(files, blockOf(stock), cell, machine.id as Dialect);
}

export function verify(job: Job, machine: PostDefinition = MACH3): Verdict {
  // Fine enough to see a tab beside the smallest bit; a sliver thinner than a cell can slip through.
  const { findings, grid, moves, live, rows, stock, files } = cutJob(job.doc, `job ${job.seed}`, job.mode, (live, s) => Math.min(...live.map((r) => r.tool!.diameter / 5), Math.max(0.25, Math.max(s.maxX - s.minX, s.maxY - s.minY) / 400)), machine);
  if (live.length === 0) return { issues: [], moves: 0, toolpaths: 0, files: [] };
  const { cell } = grid;
  const { x: zx, y: zy, z: zz } = stock.zero;
  const issues: Issue[] = findings.map(({ danger, ...f }) => ({ fault: danger, ...f }));
  const add = (fault: Fault, detail: string, operation = '') => issues.push({ fault, file: 0, line: 0, operation, detail });
  const heights = (visit: (x: number, y: number, h: number, i: number, j: number) => void) => {
    for (let j = 0; j < grid.ny; j++) for (let i = 0; i < grid.nx; i++) visit(grid.x0 + i * grid.cell + zx, grid.y0 + j * grid.cell + zy, grid.h[j * grid.nx + i]! + zz, i, j);
  };

  // Nothing cut away that should stay.
  const surfaced = live.some((r) => r.feature?.kind === 'surface');
  const reach = Math.max(0, ...live.filter((r) => r.spec.op === 'profileOutside').map((r) => r.tool!.diameter + (r.spec.sideFinish ? r.spec.sideFinish.passes * r.spec.sideFinish.step! : 0)));
  let gouge = { by: 0, at: '' };
  let inside = 0;
  let stray = { by: 0, at: '' };
  const holes = tiledPins(job.doc);
  heights((x, y, h) => {
    if (holes(x, y)) return;
    const near = Math.min(...job.parts.map((p) => p.edge(x, y)));
    if (near < -XY_TOL) {
      let keep = job.partTop;
      let nearest = -near;
      for (const c of job.cuts) {
        const d = c.edge(x, y);
        if (d < XY_TOL) keep = Math.min(keep, c.floor);
        else nearest = Math.min(nearest, d);
      }
      if (keep - h > Z_TOL) inside = Math.max(inside, nearest);
      if (keep - h > Math.max(Z_TOL, gouge.by)) gouge = { by: keep - h, at: `X${x.toFixed(2)} Y${y.toFixed(2)}` };
    } else if (near > reach + XY_TOL) {
      const keep = surfaced ? job.partTop : stock.top;
      if (keep - h > Math.max(Z_TOL, stray.by)) stray = { by: keep - h, at: `X${x.toFixed(2)} Y${y.toFixed(2)}` };
    }
  });
  if (gouge.by) add('gouge', `Part cut ${gouge.by.toFixed(2)} mm too deep at ${gouge.at} (sketch, mm), up to ${inside.toFixed(2)} mm in from the edge`);
  if (stray.by) add('stray-cut', `Stock away from the part cut ${stray.by.toFixed(2)} mm at ${stray.at} (sketch, mm)`);

  for (const row of live) {
    const r = row.tool!.diameter / 2;
    // A hole the bit's own size: nothing is left in it, whatever the operation. (Inside a bigger one cut round, it drops out with the middle.)
    const hole = job.cuts.find((c) => c.bit?.diameter === row.tool!.diameter && (row.feature ? row.feature.stepIds.length === 1 && row.feature.stepIds[0] === c.stepId : c.key === row.spec.shapes?.[0]));
    if (hole && row.spec.op !== 'profileOutside') {
      const floor = Math.max(hole.floor, stock.bottom) + (row.spec.leaveBottom ?? 0) - zz;
      let left = 0;
      heights((x, y, h) => {
        if (hole.edge(x, y) < -0.05) left = Math.max(left, h - zz - floor);
      });
      if (left > Z_TOL) add('not-cleared', `${left.toFixed(2)} mm left standing in a hole the bit's size`, row.spec.name);
      continue;
    }
    if (row.spec.op === 'pocket') {
      // With rest machining the small bit answers for the whole pocket: what it can reach must be gone, whichever bit took it.
      const lead = row.spec.rest ? rows.find((r) => r.toolpath?.id === row.spec.rest) : row;
      // Bill (12-27): the small bit cuts only what its bigger bit leaves, so with that toolpath off the rest stays standing.
      if (row.spec.rest && (!lead || !live.includes(lead))) continue;
      const c = lead?.feature ? job.cuts.find((k) => lead.feature!.stepIds.includes(k.stepId)) : job.cuts.find((k) => k.key === lead?.spec.shapes?.[0]);
      if (!c || (lead?.feature && lead.feature.stepIds.length !== 1)) continue;
      // One made by hand may stop short of the pocket's floor.
      const own = lead?.spec.shapes ? stock.top - (lead.spec.startDepth ?? 0) - row.depth! : -Infinity;
      // A drilled hole may be drawn a hair wider than its bit; what that leaves between hole and pocket is thinner than paper.
      // A hole whose own toolpath is switched off keeps its wood: the pocket goes round it.
      const off = job.cuts.filter((k) => k !== c && rows.some((r) => !live.includes(r) && r.feature?.stepIds.includes(k.stepId)));
      const skin = (x: number, y: number) => job.cuts.some((k) => k.bit && Math.abs(k.edge(x + zx, y + zy)) < 0.02) || off.some((k) => k.edge(x + zx, y + zy) < 0.02);
      const left = worstLeft(grid, r, (x, y) => c.edge(x + zx, y + zy), Math.max(c.floor, own, stock.bottom) - zz, skin);
      if (left.by > Z_TOL) add('not-cleared', `${left.by.toFixed(2)} mm left standing where the bit fits at ${left.at} (${left.cells} spots)`, row.spec.name);
    } else if (row.feature) {
      const outside = row.spec.op === 'profileOutside';
      const edges = outside
        ? job.parts.filter((p) => row.feature!.region[0]!.some((q) => Math.abs(p.edge(q.x / 1000, q.y / 1000)) < 0.05)).map((p) => p.edge)
        : job.cuts.filter((c) => row.feature!.stepIds.includes(c.stepId)).map((c) => (x: number, y: number) => -c.edge(x, y));
      if (edges.length !== 1) continue;
      const floor = Math.max(row.feature.bottom, stock.bottom) - zz;
      const tabs = row.through ? standing(grid, (x, y) => {
        // Just past the bit's centre line, on the side where the bit fits.
        const past = edges[0]!(x + zx, y + zy) - r;
        return past > 0 && past < Math.max(1.5 * cell, 0.15 * r);
      }, floor + Z_TOL) : null;
      if (!tabs) continue;
      // Where the cut runs off the block there is no wood to leave a tab in.
      const q = outside ? row.feature.region[0]!.map((k) => [k.x / 1000, k.y / 1000] as const) : [];
      const room = q.every(([x, y]) => x - stock.minX > reach && stock.maxX - x > reach && y - stock.minY > reach && stock.maxY - y > reach);
      // Tabs another through-cut runs over (one made by hand, or a part right beside) are its doing.
      const crossed = live.some((o) => o !== row && o.through && (o.spec.shapes || (outside && o.spec.op === 'profileOutside' && nearest(job) < 2 * reach)));
      if (!room || crossed) continue;
      // More is fine: a part also keeps the tabs of the parts beside it.
      if (tabs.length < row.spec.tabs) add(row.spec.sideFinish ? 'tabs-cut' : 'fewer-tabs', `Asked for ${row.spec.tabs} tabs, ${tabs.length} left standing`, row.spec.name);
    }
  }
  return { issues, moves, toolpaths: live.length, files };
}

/** Says whether a spot is in a hole for a pin that lines the board up. */
export function tiledPins(doc: BilldDocument): (x: number, y: number) => boolean {
  const tiles = layoutTiles(doc, planCam(doc));
  const pins = tiles && typeof tiles !== 'string' ? tiles.pins : null;
  const at = pins?.pairs.flat() ?? [];
  return (x, y) => at.some((p) => Math.hypot(p.x - x, p.y - y) < pins!.diameter / 2 + XY_TOL);
}

/** Smallest gap between two parts, mm. */
function nearest(job: Job): number {
  return Math.min(Infinity, ...job.parts.flatMap((a) => job.parts.filter((b) => b !== a).map((b) => Math.min(...b.outline.map(([x, y]) => a.edge(x, y))))));
}

/**
 * The most wood left above `floor` anywhere a bit of radius r can get inside an
 * area. A spot with none beside it is a whisker between passes set wide apart,
 * thinner than the grid.
 */
function worstLeft(g: Grid, r: number, edge: (x: number, y: number) => number, floor: number, skip: (x: number, y: number) => boolean): { by: number; at: string; cells: number } {
  const out = { by: 0, at: '', cells: 0 };
  const left = new Map<number, number>();
  const ok = new Uint8Array(g.nx * g.ny);
  const n = Math.ceil(r / g.cell);
  const inner = r - 0.1 - g.cell;
  if (inner <= 0) return out;
  const near: number[][] = [];
  for (let b = -n; b <= n; b++) for (let a = -n; a <= n; a++) if (Math.hypot(a, b) * g.cell <= inner) near.push([a, b]);
  for (let j = 0; j < g.ny; j++)
    for (let i = 0; i < g.nx; i++) {
      if (edge(g.x0 + i * g.cell, g.y0 + j * g.cell) > -(r + XY_TOL)) continue;
      // Next to a spot already looked round, only the rim is new; the mask keeps it cheap.
      for (const [a, b] of near) {
        const p = i + a!;
        const q = j + b!;
        if (p < 0 || q < 0 || p >= g.nx || q >= g.ny || ok[q * g.nx + p]) continue;
        ok[q * g.nx + p] = 1;
        const by = g.h[q * g.nx + p]! - floor;
        if (by <= Z_TOL || skip(g.x0 + p * g.cell, g.y0 + q * g.cell)) continue;
        left.set(q * g.nx + p, by);
      }
    }
  for (const [k, by] of left) {
    if (![-1, 0, 1].some((b) => [-1, 0, 1].some((a) => (a || b) && left.has(k + b * g.nx + a)))) continue;
    out.cells++;
    if (by > out.by) {
      out.by = by;
      out.at = `X${(g.x0 + (k % g.nx) * g.cell).toFixed(2)} Y${(g.y0 + Math.floor(k / g.nx) * g.cell).toFixed(2)}`;
    }
  }
  return out;
}

/** Separate pieces of wood standing above `floor` along a band; returns each one's size in cells. */
function standing(g: Grid, inBand: (x: number, y: number) => boolean, floor: number): number[] {
  const todo = new Uint8Array(g.nx * g.ny);
  for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) if (g.h[j * g.nx + i]! > floor && inBand(g.x0 + i * g.cell, g.y0 + j * g.cell)) todo[j * g.nx + i] = 1;
  const out: number[] = [];
  for (let k = 0; k < todo.length; k++) {
    if (!todo[k]) continue;
    let size = 0;
    const stack = [k];
    todo[k] = 0;
    while (stack.length) {
      const at = stack.pop()!;
      size++;
      const i = at % g.nx;
      const j = (at - i) / g.nx;
      for (let q = Math.max(0, j - 1); q <= Math.min(g.ny - 1, j + 1); q++)
        for (let p = Math.max(0, i - 1); p <= Math.min(g.nx - 1, i + 1); p++) {
          const o = q * g.nx + p;
          if (todo[o]) {
            todo[o] = 0;
            stack.push(o);
          }
        }
    }
    out.push(size);
  }
  return out;
}
