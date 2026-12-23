// From the plan to G-code files: the accepted, turned-on toolpaths in cutting order.

import { wrongBit } from '../core/bits';
import type { BilldDocument } from '../core/model';
import { openBoard } from '../core/boardCommands';
import { planCam, type CamPlan } from './plan';
import { MACH3, gcodeFiles, type GcodeFile, type PostDefinition, type PostJob } from './post';
import type { SimProgram } from './sim';

/** The job as the G-code writer sees it, or why it can't be written yet. */
export function postJob(doc: BilldDocument, plan: CamPlan, programName: string): PostJob | string {
  if (typeof plan.stock === 'string') return plan.stock;
  const live = plan.rows.filter((r) => r.toolpath?.enabled && !r.elsewhere);
  if (live.length === 0) return 'No toolpaths to save';
  const bad = live.find((r) => r.error);
  if (bad) return `${bad.spec.name}: ${bad.error}`;
  // The tool number is how the machine knows the bit: two bits in one job can't share one.
  const byNumber = new Map<number, { id: string; name: string }>();
  for (const r of live) {
    const t = r.tool!;
    // The plan refuses these already; G-code is never written for one, whatever happens there.
    const wrong = wrongBit(r.spec.op, t);
    if (wrong) return `${r.spec.name}: ${wrong}`;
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

export function exportGcode(doc: BilldDocument, plan: CamPlan, programName: string, mode: 'perBit' | 'single', machine: PostDefinition = MACH3): GcodeFile[] | string {
  const job = postJob(doc, plan, programName);
  return typeof job === 'string' ? job : gcodeFiles(job, mode, machine);
}

/**
 * Every sheet of a nested job, each with its own files. A sheet that can't be
 * cut yet stops them all, so no sheet is ever missing without notice.
 */
export function exportSheets(doc: BilldDocument, programName: string, mode: 'perBit' | 'single', machine: PostDefinition = MACH3): GcodeFile[] | string {
  const out: GcodeFile[] = [];
  const count = doc.sheets?.count ?? 1;
  for (let k = 0; k < count; k++) {
    const on = doc.sheets ? { ...doc, sheets: { ...doc.sheets, active: k } } : doc;
    const files = exportGcode(on, planCam(on), count > 1 ? `${programName} sheet ${k + 1}` : programName, mode, machine);
    if (typeof files === 'string') return count > 1 ? `Sheet ${k + 1}: ${files}` : files;
    out.push(...files);
  }
  return out;
}

/**
 * Every board, each with its own files. One that can't be cut yet stops them
 * all, so no board is ever missing without notice.
 */
export function exportBoards(doc: BilldDocument, programName: string, mode: 'perBit' | 'single', machine: PostDefinition = MACH3): GcodeFile[] | string {
  const out: GcodeFile[] = [];
  for (const b of doc.boards ?? []) {
    const files = exportSheets(openBoard(doc, b.id), `${programName} ${b.name}`, mode, machine);
    if (typeof files === 'string') return `${b.name}: ${files}`;
    out.push(...files);
  }
  // "Board 1" with two sheets and a board named "Board 1 sheet 2" would land in the same file.
  const names = new Set<string>();
  for (const f of out) {
    if (names.has(f.name)) return `Two stock setups would both save ${f.name}. Rename one.`;
    names.add(f.name);
  }
  return out;
}

/** One program per bit, with the bit's shape, for the simulator. */
export function simPrograms(job: PostJob, machine: PostDefinition = MACH3): SimProgram[] {
  const files = gcodeFiles(job, 'perBit', machine);
  const runs: string[] = [];
  for (const op of job.operations) if (runs[runs.length - 1] !== op.tool.id) runs.push(op.tool.id);
  return files.map((f, i) => {
    const { tool } = job.operations.find((o) => o.tool.id === runs[i])!;
    return { gcode: f.text, toolRadius: tool.diameter / 2, ...(tool.type === 'vbit' && tool.angle ? { vAngle: tool.angle } : {}) };
  });
}
