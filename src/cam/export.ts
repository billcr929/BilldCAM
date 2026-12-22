// From the plan to G-code files: the accepted, turned-on toolpaths in cutting order.

import type { BilldDocument } from '../core/model';
import type { CamPlan } from './plan';
import { gcodeFiles, type GcodeFile, type PostJob } from './post';
import type { SimProgram } from './sim';

/** The job as the G-code writer sees it, or why it can't be written yet. */
export function postJob(doc: BilldDocument, plan: CamPlan, programName: string): PostJob | string {
  if (typeof plan.stock === 'string') return plan.stock;
  const live = plan.rows.filter((r) => r.toolpath?.enabled);
  if (live.length === 0) return 'No toolpaths to save';
  const bad = live.find((r) => r.error);
  if (bad) return `${bad.spec.name}: ${bad.error}`;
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

/** One program per bit, with the bit's shape, for the simulator. */
export function simPrograms(job: PostJob): SimProgram[] {
  const files = gcodeFiles(job, 'perBit');
  const runs: number[] = [];
  for (const op of job.operations) if (runs[runs.length - 1] !== op.tool.number) runs.push(op.tool.number);
  return files.map((f, i) => {
    const { tool } = job.operations.find((o) => o.tool.number === runs[i])!;
    return { gcode: f.text, toolRadius: tool.diameter / 2, ...(tool.type === 'vbit' && tool.angle ? { vAngle: tool.angle } : {}) };
  });
}
