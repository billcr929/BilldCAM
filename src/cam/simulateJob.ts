// Simulate a whole job: the G-code of each face is run over the stock as it
// lies then, and a two-sided job's bottom is turned back under the top.

import type { BilldDocument, Side } from '../core/model';
import { postJobs, simPrograms } from './export';
import { boxOf, type CamPlan } from './plan';
import { MACH3, type PostDefinition } from './post';
import { createGrid, simulate, type SimGrid } from './sim';
import type { StockBox } from './stock';

/** The cut stock in the sketch's coordinates, or why it can't be worked out. */
export function simulateJob(doc: BilldDocument, plan: CamPlan, name: string, cell: number, machine: PostDefinition = MACH3): SimGrid | string {
  const st = plan.stock;
  if (typeof st === 'string') return st;
  const jobs = postJobs(doc, plan, name);
  if (typeof jobs === 'string') return jobs;
  const run = (side: Side): SimGrid | string => {
    const box = boxOf(plan, side) as StockBox;
    const g = createGrid(st, st.bottom, st.top, cell);
    const job = jobs.find((j) => j.side === side)?.job;
    const turn = side === 'bottom' ? plan.two?.turn : undefined;
    // Cells of the turned grid lie exactly under cells of the top's.
    const lies: SimGrid = !turn ? g : turn.axis === 'x' ? { ...g, x0: turn.sum - (g.x0 + (g.nx - 1) * g.cell) } : { ...g, y0: turn.sum - (g.y0 + (g.ny - 1) * g.cell) };
    const res = job ? simulate(lies, simPrograms(job, machine), box.zero) : { moves: 0 };
    return typeof res === 'string' ? res : lies;
  };
  const top = run('top');
  if (typeof top === 'string' || !plan.two) return top;
  const low = run('bottom');
  if (typeof low === 'string') return low;
  const { axis, zSum } = plan.two.turn;
  const { nx, ny } = top;
  const under = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) under[j * nx + i] = zSum - low.h[axis === 'x' ? j * nx + (nx - 1 - i) : (ny - 1 - j) * nx + i]!;
  return { ...top, under };
}
