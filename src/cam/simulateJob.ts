// Simulate a whole job: the G-code of each face is run over the stock as it
// lies then, and a two-sided job's bottom is turned back under the top.

import type { BilldDocument, Side } from '../core/model';
import type { SimBit } from './bitCut';
import type { SimTile } from './playback';
import { postJobs, simFiles, simPrograms, type FaceJob } from './export';
import { boxOf, type CamPlan } from './plan';
import { MACH3, type PostDefinition } from './post';
import { createGrid, simulate, type SimGrid, type SimHit } from './sim';
import type { SimStock } from './simStock';
import type { StockBox } from './stock';

export interface Simulated {
  /** The cut stock in the sketch's coordinates. */
  readonly grid: SimGrid;
  /** Where the shank or the collet nut hit wood. */
  readonly hits: readonly SimHit[];
}

/** One face's work, over the stock as it lies then. */
export interface SimRun {
  readonly side: Side;
  readonly grid: SimGrid;
  /** One, or one for each tile of a long board; none when nothing is cut on this face. */
  readonly jobs: readonly FaceJob[];
  readonly machine: PostDefinition;
  readonly zero: { readonly x: number; readonly y: number; readonly z: number };
}

/** What has to be simulated, a run for each face, or why it can't be. */
function runsOf(doc: BilldDocument, plan: CamPlan, name: string, cell: number, machine: PostDefinition): SimRun[] | string {
  const st = plan.stock;
  if (typeof st === 'string') return st;
  const jobs = postJobs(doc, plan, name);
  if (typeof jobs === 'string') return jobs;
  const sides: Side[] = plan.two ? ['top', 'bottom'] : ['top'];
  return sides.map((side) => {
    const box = boxOf(plan, side) as StockBox;
    const g = createGrid(st, st.bottom, st.top, cell);
    const turn = side === 'bottom' ? plan.two?.turn : undefined;
    // Cells of the turned grid lie exactly under cells of the top's.
    const grid: SimGrid = !turn ? g : turn.axis === 'x' ? { ...g, x0: turn.sum - (g.x0 + (g.nx - 1) * g.cell) } : { ...g, y0: turn.sum - (g.y0 + (g.ny - 1) * g.cell) };
    return { side, grid, jobs: jobs.filter((j) => j.side === side), machine, zero: box.zero };
  });
}

/** Write a face's G-code and run it over its stock, which is cut in place. */
export function simulateRun({ grid, jobs, machine, zero }: Omit<SimRun, 'side'>): Simulated | string {
  const res = simulate(grid, jobs.flatMap((j) => simPrograms(j.job, machine, j.tile)), zero);
  return typeof res === 'string' ? res : { grid, hits: res.hits };
}

/** The faces put back together: a two-sided job's bottom is turned back under the top. */
function joined(plan: CamPlan, done: readonly Simulated[]): Simulated {
  const hits = done.flatMap((d) => d.hits);
  const [top, low] = done.map((d) => d.grid);
  if (!low || !plan.two) return { grid: top!, hits };
  const { axis, zSum } = plan.two.turn;
  const { nx, ny } = top!;
  const under = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) under[j * nx + i] = zSum - low.h[axis === 'x' ? j * nx + (nx - 1 - i) : (ny - 1 - j) * nx + i]!;
  return { grid: { ...top!, under }, hits };
}

/** One face's G-code files and the board they are for, ready to play. */
export interface SimFace {
  readonly side: Side;
  readonly files: readonly { readonly name: string; readonly text: string; readonly bit: SimBit; readonly tile?: SimTile }[];
  readonly stock: SimStock;
}

/** What the simulator screen plays, each face in cutting order, or why there is nothing to. */
export function simFaces(doc: BilldDocument, plan: CamPlan, name: string, machine: PostDefinition = MACH3): SimFace[] | string {
  const jobs = postJobs(doc, plan, name);
  if (typeof jobs === 'string') return jobs;
  return [...new Set(jobs.map((j) => j.side))].map((side) => {
    const { zero, ...st } = boxOf(plan, side) as StockBox;
    return {
      side,
      // The tiles of a long board play one after another on the one board.
      files: jobs
        .filter((j) => j.side === side)
        .flatMap(({ job, tile }) => simFiles(job, machine).map((f) => (tile ? { ...f, tile: { number: tile, x: job.zero.x - zero.x, y: job.zero.y - zero.y } } : f))),
      stock: { width: st.maxX - st.minX, length: st.maxY - st.minY, thickness: st.top - st.bottom, zeroX: zero.x - st.minX, zeroY: zero.y - st.minY, zZero: Math.abs(zero.z - st.top) < 1e-6 ? 'top' : 'bottom' },
    };
  });
}

/** The cut stock in the coordinates of the top's G-code, for the simulator screen. */
export function fromZero(plan: CamPlan, { grid: g, hits }: Simulated): Simulated {
  const { zero } = boxOf(plan, 'top') as StockBox;
  const down = (h: Float32Array) => h.map((z) => z - zero.z);
  return { hits, grid: { ...g, x0: g.x0 - zero.x, y0: g.y0 - zero.y, top: g.top - zero.z, bottom: g.bottom - zero.z, h: down(g.h), ...(g.under ? { under: down(g.under) } : {}) } };
}

/** Simulate on the spot, or say why it can't be worked out. */
export function simulateJob(doc: BilldDocument, plan: CamPlan, name: string, cell: number, machine: PostDefinition = MACH3): Simulated | string {
  const runs = runsOf(doc, plan, name, cell, machine);
  if (typeof runs === 'string') return runs;
  const done: Simulated[] = [];
  for (const r of runs) {
    const res = simulateRun(r);
    if (typeof res === 'string') return res;
    done.push(res);
  }
  return joined(plan, done);
}

/** The same, with each run handed to `run`: 3D carving has far more moves, so the app does it in the background. */
export async function simulateJobWith(run: (r: SimRun) => Promise<Simulated | string>, doc: BilldDocument, plan: CamPlan, name: string, cell: number, machine: PostDefinition = MACH3): Promise<Simulated | string> {
  const runs = runsOf(doc, plan, name, cell, machine);
  if (typeof runs === 'string') return runs;
  const done = await Promise.all(runs.map(run));
  return done.find((d) => typeof d === 'string') ?? joined(plan, done as Simulated[]);
}
