// From the plan to G-code files: the accepted, turned-on toolpaths in cutting order.

import type { BilldDocument, Side } from '../core/model';
import { boxOf, type CamPlan } from './plan';
import { gcodeFiles, type GcodeFile, type PostJob } from './post';
import type { SimProgram } from './sim';
import type { StockBox } from './stock';
import { otherSide } from './turn';

/** One face's part of the job as the G-code writer sees it, or why the job can't be written yet. */
export function postJob(doc: BilldDocument, plan: CamPlan, programName: string, side: Side = 'top'): PostJob | string {
  if (typeof plan.stock === 'string') return plan.stock;
  const live = plan.rows.filter((r) => r.toolpath?.enabled);
  if (live.length === 0) return 'No toolpaths to save';
  const bad = live.find((r) => r.error);
  if (bad) return `${bad.spec.name}: ${bad.error}`;
  // The tool number is how the machine knows the bit: two bits in one job can't share one.
  const byNumber = new Map<number, { id: string; name: string }>();
  for (const r of live) {
    const t = r.tool!;
    const other = byNumber.get(t.number);
    if (other && other.id !== t.id) return `${other.name} and ${t.name} have the same tool number (T${t.number})`;
    byNumber.set(t.number, { id: t.id, name: t.name });
  }
  const rows = live.filter((r) => r.side === side);
  const box = boxOf(plan, side) as StockBox;
  return {
    programName,
    units: doc.units,
    zero: box.zero,
    safe: box.safe,
    operations: rows.map((r) => ({ name: r.spec.name, tool: r.tool!, cut: r.cut!, moves: r.moves })),
  };
}

/**
 * The job for each face that has something to cut, in the order they are cut.
 * The faces never share a file, because the board is turned over between them.
 */
export function postJobs(doc: BilldDocument, plan: CamPlan, programName: string): { side: Side; job: PostJob }[] | string {
  const sides: Side[] = plan.two ? [plan.two.first, otherSide(plan.two.first)] : ['top'];
  const out: { side: Side; job: PostJob }[] = [];
  for (const [i, side] of sides.entries()) {
    const job = postJob(doc, plan, plan.two ? `${programName} side ${i + 1} ${side}` : programName, side);
    if (typeof job === 'string') return job;
    if (job.operations.length) out.push({ side, job });
  }
  return out;
}

export function exportGcode(doc: BilldDocument, plan: CamPlan, programName: string, mode: 'perBit' | 'single'): GcodeFile[] | string {
  const jobs = postJobs(doc, plan, programName);
  return typeof jobs === 'string' ? jobs : jobs.flatMap(({ job }) => gcodeFiles(job, mode));
}

/** One program per bit, with the bit's radius, for the simulator. */
export function simPrograms(job: PostJob): SimProgram[] {
  const files = gcodeFiles(job, 'perBit');
  const runs: string[] = [];
  for (const op of job.operations) if (runs[runs.length - 1] !== op.tool.id) runs.push(op.tool.id);
  return files.map((f, i) => ({ gcode: f.text, toolRadius: job.operations.find((o) => o.tool.id === runs[i])!.tool.diameter / 2 }));
}
