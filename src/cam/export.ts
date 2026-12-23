// From the plan to G-code files: the accepted, turned-on toolpaths in cutting order.

import type { BilldDocument } from '../core/model';
import type { CamPlan } from './plan';
import { gcodeFiles, type GcodeFile, type PostJob } from './post';
import type { SimBit } from './bitCut';
import type { SimProgram } from './sim';

/** The job as the G-code writer sees it, or why it can't be written yet. */
export function postJob(doc: BilldDocument, plan: CamPlan, programName: string): PostJob | string {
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
  return {
    programName,
    units: doc.units,
    zero: plan.stock.zero,
    safe: plan.stock.safe,
    operations: live.map((r) => ({ name: r.spec.name, tool: r.tool!, cut: r.cut!, moves: r.moves })),
  };
}

export function exportGcode(doc: BilldDocument, plan: CamPlan, programName: string, mode: 'perBit' | 'single'): GcodeFile[] | string {
  const job = postJob(doc, plan, programName);
  return typeof job === 'string' ? job : gcodeFiles(job, mode);
}

/** One file per bit, with the bit it runs, for the simulator screen. */
export function simFiles(job: PostJob): { name: string; text: string; bit: SimBit }[] {
  const runs = job.operations.filter((op, i) => i === 0 || job.operations[i - 1]!.tool.id !== op.tool.id);
  return gcodeFiles(job, 'perBit').map((f, i) => {
    const { name, type, diameter, angle } = runs[i]!.tool;
    return { ...f, bit: { name, type, diameter, ...(angle ? { angle } : {}) } };
  });
}

/** One program per bit, with the bit's radius, to check a job with. */
export function simPrograms(job: PostJob): SimProgram[] {
  const files = gcodeFiles(job, 'perBit');
  const runs: string[] = [];
  for (const op of job.operations) if (runs[runs.length - 1] !== op.tool.id) runs.push(op.tool.id);
  return files.map((f, i) => ({ gcode: f.text, toolRadius: job.operations.find((o) => o.tool.id === runs[i])!.tool.diameter / 2 }));
}
