// Simulate a whole job: the G-code of each face is run over the stock as it
// lies then, and a two-sided job's bottom is turned back under the top.

import type { BilldDocument, Side } from '../core/model';
import { postJobs, simPrograms } from './export';
import { boxOf, type CamPlan } from './plan';
import { Playback } from './playback';
import { MACH3, type PostDefinition } from './post';
import { createGrid, simulate, type SimGrid, type SimHit, type SimProgram } from './sim';
import type { StockBox } from './stock';

export interface Simulated {
  /** The cut stock in the sketch's coordinates. */
  readonly grid: SimGrid;
  /** Where the shank or the collet nut hit wood. */
  readonly hits: readonly SimHit[];
}

/** One face's programs, over the stock as it lies then. */
interface Run {
  readonly side: Side;
  readonly grid: SimGrid;
  readonly programs: readonly SimProgram[];
  readonly zero: { readonly x: number; readonly y: number; readonly z: number };
}

/** What has to be simulated, a run for each face, or why it can't be. */
function runsOf(doc: BilldDocument, plan: CamPlan, name: string, cell: number, machine: PostDefinition): Run[] | string {
  const st = plan.stock;
  if (typeof st === 'string') return st;
  const jobs = postJobs(doc, plan, name);
  if (typeof jobs === 'string') return jobs;
  const sides: Side[] = plan.two ? ['top', 'bottom'] : ['top'];
  return sides.map((side) => {
    const box = boxOf(plan, side) as StockBox;
    const g = createGrid(st, st.bottom, st.top, cell);
    const job = jobs.find((j) => j.side === side)?.job;
    const turn = side === 'bottom' ? plan.two?.turn : undefined;
    // Cells of the turned grid lie exactly under cells of the top's.
    const grid: SimGrid = !turn ? g : turn.axis === 'x' ? { ...g, x0: turn.sum - (g.x0 + (g.nx - 1) * g.cell) } : { ...g, y0: turn.sum - (g.y0 + (g.ny - 1) * g.cell) };
    return { side, grid, programs: job ? simPrograms(job, machine) : [], zero: box.zero };
  });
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

/** One face being cut, as the board lies on the machine then. */
export interface PlayedFace {
  readonly side: Side;
  readonly play: Playback;
  /** The machine's zero, for the position readout. */
  readonly zero: Run['zero'];
}

/** A job ready to play, each face in cutting order, with the finished part. */
export function playJob(doc: BilldDocument, plan: CamPlan, name: string, cell: number, machine: PostDefinition = MACH3): (Simulated & { readonly faces: readonly PlayedFace[] }) | string {
  const runs = runsOf(doc, plan, name, cell, machine);
  if (typeof runs === 'string') return runs;
  const faces: PlayedFace[] = [];
  const done: Simulated[] = [];
  for (const { side, grid, programs, zero } of runs) {
    if (programs.length === 0) {
      done.push({ grid, hits: [] });
      continue;
    }
    const play = Playback.create(grid, programs, zero);
    if (typeof play === 'string') return play;
    faces.push({ side, play, zero });
    done.push({ grid: { ...grid, h: play.finished }, hits: play.bodyHits });
  }
  if (plan.two?.first === 'bottom') faces.reverse();
  return { ...joined(plan, done), faces };
}

/** Simulate on the spot, or say why it can't be worked out. */
export function simulateJob(doc: BilldDocument, plan: CamPlan, name: string, cell: number, machine: PostDefinition = MACH3): Simulated | string {
  const runs = runsOf(doc, plan, name, cell, machine);
  if (typeof runs === 'string') return runs;
  const done: Simulated[] = [];
  for (const { grid, programs, zero } of runs) {
    const res = simulate(grid, programs, zero);
    if (typeof res === 'string') return res;
    done.push({ grid, hits: res.hits });
  }
  return joined(plan, done);
}

/** The same, with each run handed to `run`: 3D carving has far more moves, so the app does it in the background. */
export async function simulateJobWith(run: (grid: SimGrid, programs: readonly SimProgram[], zero: Run['zero']) => Promise<Simulated | string>, doc: BilldDocument, plan: CamPlan, name: string, cell: number, machine: PostDefinition = MACH3): Promise<Simulated | string> {
  const runs = runsOf(doc, plan, name, cell, machine);
  if (typeof runs === 'string') return runs;
  const done = await Promise.all(runs.map((r) => run(r.grid, r.programs, r.zero)));
  return done.find((d) => typeof d === 'string') ?? joined(plan, done as Simulated[]);
}
