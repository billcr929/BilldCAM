// From the plan to G-code files: the accepted, turned-on toolpaths in cutting order.

import { wrongBit } from '../core/bits';
import type { BilldDocument, Side, Tool } from '../core/model';
import { formatLength } from '../core/units';
import { openBoard } from '../core/boardCommands';
import { carveNow, type Carver } from './relief/plan';
import { boxOf, finish, planSteps, type CamPlan, type PlanStep } from './plan';
import { MACH3, gcodeFiles, type GcodeFile, type PostDefinition, type PostJob } from './post';
import type { SimBit } from './bitCut';
import type { SimProgram } from './sim';
import type { StockBox } from './stock';
import { cutTiles, layoutTiles } from './tiles';
import { otherSide } from './turn';

/** mm above the stock. Lower than this and rapid moves can drag the bit across the wood. */
const LOWEST_SAFE_Z = 1;

/** One face's part of the job as the G-code writer sees it, or why the job can't be written yet. */
export function postJob(doc: BilldDocument, plan: CamPlan, programName: string, side: Side = 'top'): PostJob | string {
  if (typeof plan.stock === 'string') return plan.stock;
  const live = plan.rows.filter((r) => r.toolpath?.enabled && !r.elsewhere && !r.nothing);
  if (live.length === 0) return 'No toolpaths to save';
  const bad = live.find((r) => r.error);
  if (bad) return `${bad.spec.name}: ${bad.error}`;
  // Rapid moves between cuts run at this height.
  if (doc.stock && doc.stock.safeZ < LOWEST_SAFE_Z) return `Safe Z must be at least ${formatLength(LOWEST_SAFE_Z, doc.units)}`;
  // The tool number is how the machine knows the bit: two bits in one job can't share one.
  const byNumber = new Map<number, { id: string; name: string }>();
  for (const r of live) {
    const t = r.tool!;
    // The plan refuses these already; G-code is never written for one, whatever happens there.
    const wrong = wrongBit(r.spec.op, t);
    if (wrong) return `${r.spec.name}: ${wrong}`;
    if (!Number.isInteger(t.number) || t.number < 0 || t.number > 99_999) return `${t.name}: the tool number must be a whole number`;
    const other = byNumber.get(t.number);
    if (other && other.id !== t.id) return `${other.name} and ${t.name} have the same tool number (T${t.number})`;
    byNumber.set(t.number, { id: t.id, name: t.name });
  }
  const rows = live.filter((r) => r.side === side);
  const box = boxOf(plan, side) as StockBox;
  const end = doc.stock?.endAt;
  return {
    programName,
    units: doc.units,
    zero: box.zero,
    safe: box.safe,
    ...(end ? { end: { x: end.x, y: end.y, z: Math.max(box.safe, box.top + end.z) } } : {}),
    operations: rows.map((r) => ({ name: r.spec.name, tool: r.tool!, cut: r.cut!, moves: r.moves, ...(r.after ? { after: r.after } : {}) })),
  };
}

export interface FaceJob {
  readonly side: Side;
  /** Which tile it cuts, from 1, when the job is longer than the machine. */
  readonly tile?: number;
  readonly job: PostJob;
}

/**
 * The job for each face, or each tile of a long one, that has something to
 * cut, in the order they are cut. They never share a file, because the board
 * is turned over or slid along between them.
 */
export function postJobs(doc: BilldDocument, plan: CamPlan, programName: string): FaceJob[] | string {
  const sides: Side[] = plan.two ? [plan.two.first, otherSide(plan.two.first)] : ['top'];
  const out: FaceJob[] = [];
  for (const [i, side] of sides.entries()) {
    const job = postJob(doc, plan, plan.two ? `${programName} side ${i + 1} ${side}` : programName, side);
    if (typeof job === 'string') return job;
    if (job.operations.length) out.push({ side, job });
  }
  const tiles = layoutTiles(doc, plan);
  if (typeof tiles === 'string') return tiles;
  if (!tiles || tiles.count === 1) return out;
  return out.flatMap(({ side, job }) =>
    cutTiles(doc, plan, tiles)
      .filter((t) => t.operations.length > 0)
      .map((t) => ({ side, tile: t.number, job: { ...job, programName: `${programName} tile ${t.number} of ${tiles.count}`, zero: t.zero, operations: t.operations } })),
  );
}

export function exportGcode(doc: BilldDocument, plan: CamPlan, programName: string, mode: 'perBit' | 'single', machine: PostDefinition = MACH3): GcodeFile[] | string {
  const jobs = postJobs(doc, plan, programName);
  return typeof jobs === 'string' ? jobs : jobs.flatMap(({ job }) => gcodeFiles(job, mode, machine));
}

/**
 * Every sheet of a nested job, each with its own files. A sheet that can't be
 * cut yet stops them all, so no sheet is ever missing without notice.
 */
export const exportSheets = (doc: BilldDocument, programName: string, mode: 'perBit' | 'single', machine: PostDefinition = MACH3, carver: Carver = carveNow): GcodeFile[] | string => finish(sheetSteps(doc, programName, mode, machine, carver));

/** The same, handing back control between toolpaths (see PlanStep). */
export function* sheetSteps(doc: BilldDocument, programName: string, mode: 'perBit' | 'single', machine: PostDefinition, carver: Carver): Generator<PlanStep, GcodeFile[] | string> {
  const out: GcodeFile[] = [];
  const count = doc.sheets?.count ?? 1;
  for (let k = 0; k < count; k++) {
    const on = doc.sheets ? { ...doc, sheets: { ...doc.sheets, active: k } } : doc;
    const files = exportGcode(on, yield* planSteps(on, carver), count > 1 ? `${programName} sheet ${k + 1}` : programName, mode, machine);
    if (typeof files === 'string') return count > 1 ? `Sheet ${k + 1}: ${files}` : files;
    out.push(...files);
  }
  return out;
}

/**
 * Every board, each with its own files. One that can't be cut yet stops them
 * all, so no board is ever missing without notice.
 */
export const exportBoards = (doc: BilldDocument, programName: string, mode: 'perBit' | 'single', machine: PostDefinition = MACH3, carver: Carver = carveNow): GcodeFile[] | string => finish(boardSteps(doc, programName, mode, machine, carver));

/** The same, handing back control between toolpaths (see PlanStep). */
export function* boardSteps(doc: BilldDocument, programName: string, mode: 'perBit' | 'single', machine: PostDefinition, carver: Carver): Generator<PlanStep, GcodeFile[] | string> {
  const out: GcodeFile[] = [];
  for (const b of doc.boards ?? []) {
    const files = yield* sheetSteps(openBoard(doc, b.id), `${programName} ${b.name}`, mode, machine, carver);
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

/** The bit each per-bit file runs, in the order gcodeFiles writes them. */
const bitsOf = (job: PostJob): Tool[] => job.operations.map((op) => op.tool).filter((t, i, all) => i === 0 || all[i - 1]!.id !== t.id);

/** One file per bit, with the bit it runs, for the simulator screen. 3D carving's bits aren't among the shapes it plays. */
export function simFiles(job: PostJob, machine: PostDefinition = MACH3): { name: string; text: string; bit: SimBit }[] {
  const bits = bitsOf(job);
  return gcodeFiles(job, 'perBit', machine).map((f, i) => {
    const tool = bits[i]!;
    const { name, diameter, angle } = tool;
    return { ...f, bit: { name, type: tool.type === 'vbit' ? 'vbit' : 'flat', diameter, tool, ...(angle ? { angle } : {}) } };
  });
}

/** One program per bit, with the bit's shape, to work out what a whole job leaves. */
export function simPrograms(job: PostJob, machine: PostDefinition = MACH3, tile?: number): SimProgram[] {
  const bits = bitsOf(job);
  return gcodeFiles(job, 'perBit', machine).map((f, i) => {
    const tool = bits[i]!;
    return { gcode: f.text, toolRadius: tool.diameter / 2, tool, ...(tile ? { zero: job.zero } : {}), ...(tool.type === 'vbit' && tool.angle ? { vAngle: tool.angle } : {}) };
  });
}
