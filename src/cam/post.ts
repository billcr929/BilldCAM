// The G-code writer. It follows a post-processor definition in the format
// PureCutCNC uses (src/cam/post/mach3.json is copied from it, see NOTICE),
// reading the parts a 3-axis router job needs: number format, header,
// operation comments, tool change, spindle and the program end.
//
// Moves come in model coordinates (mm above the sketch). Here they are moved
// to the machine's zero and written in the job's units.

import type { Units } from '../core/units';
import { MM_PER_INCH } from '../core/units';
import type { Tool } from '../core/model';
import type { Move } from './moves';
import type { ResolvedCut } from './plan';
import mach3 from './post/mach3.json';

export interface PostDefinition {
  readonly name: string;
  readonly fileExtension: string;
  readonly numberFormat: { readonly decimalPlaces: { readonly mm: number; readonly inch: number } };
  readonly units: { readonly mmCommand: string; readonly inchCommand: string };
  readonly program: {
    readonly header: readonly string[];
    readonly operationHeader: readonly string[];
    readonly footer: readonly string[];
    readonly commentPrefix: string;
    readonly commentSuffix: string;
    readonly lineNumbers: boolean;
    readonly lineNumberIncrement: number;
  };
  readonly workCoordinates: { readonly selectCommand: string };
  readonly motion: { readonly rapidCommand: string; readonly linearCommand: string };
  readonly feedSpeed: { readonly feedCommand: string; readonly rpmCommand: string; readonly spindleOnCW: string; readonly spindleOff: string };
  /** `loadFirst`: a program that changes bits loads its first one the same way. */
  readonly toolChange: { readonly commands: readonly string[]; readonly loadFirst?: boolean };
  readonly stop: { readonly programEndCommand: string };
}

export const MACH3: PostDefinition = mach3;

export interface PostOperation {
  readonly name: string;
  readonly tool: Tool;
  readonly cut: ResolvedCut;
  readonly moves: readonly Move[];
}

export interface PostJob {
  readonly programName: string;
  readonly units: Units;
  /** The machine's zero, in model coordinates. */
  readonly zero: { readonly x: number; readonly y: number; readonly z: number };
  /** Model height of safe travel. */
  readonly safe: number;
  readonly operations: readonly PostOperation[];
}

/** Comment text can't hold the comment brackets themselves. */
function safeComment(text: string, def: PostDefinition): string {
  let t = text.replace(/[\r\n]+/g, ' ');
  for (const ch of [def.program.commentPrefix, def.program.commentSuffix]) if (ch) t = t.split(ch).join(' ');
  return t.trim();
}

function fill(line: string, vars: Record<string, string | number>): string {
  return line.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

/** Write one program. Operations that use different bits get a tool change between them. */
export function writeProgram(job: PostJob, def: PostDefinition = MACH3): string {
  const inch = job.units === 'in';
  const dp = inch ? def.numberFormat.decimalPlaces.inch : def.numberFormat.decimalPlaces.mm;
  const k = inch ? 1 / MM_PER_INCH : 1;
  const fmt = (mm: number) => {
    const s = (mm * k).toFixed(dp);
    return /^-0\.0*$/.test(s) ? s.slice(1) : s;
  };
  const lines: string[] = [];
  let n = 0;
  const emit = (text: string) => {
    if (!text) return;
    n += def.program.lineNumberIncrement;
    lines.push(def.program.lineNumbers ? `N${n} ${text}` : text);
  };

  const vars: Record<string, string | number> = {
    programName: safeComment(job.programName, def),
    unitsCommand: inch ? def.units.inchCommand : def.units.mmCommand,
    wcsCommand: def.workCoordinates.selectCommand,
  };
  for (const h of def.program.header) emit(fill(h, vars));

  // Modal state: only what changes is written.
  let g = '';
  let x = NaN;
  let y = NaN;
  let z = NaN;
  let f = NaN;
  let toolId: string | null = null;
  let rpm = NaN;
  const safeZ = job.safe - job.zero.z;
  const change = def.toolChange;
  // Every bit gets its number and length offset, or the machine would use whatever was left from before for the first.
  const loadFirst = !!change.loadFirst && job.operations.some((o) => o.tool.id !== job.operations[0]!.tool.id);

  job.operations.forEach((op, i) => {
    const opVars = {
      ...vars,
      operationIndex: i + 1,
      operationName: safeComment(op.name, def),
      operationDescription: '',
      toolNumber: op.tool.number,
      toolName: safeComment(op.tool.name, def),
    };
    for (const h of def.program.operationHeader) {
      // BilldCAM operations have no description line.
      if (h.includes('{operationDescription}')) continue;
      emit(fill(h, opVars));
    }
    if (toolId === null ? loadFirst : toolId !== op.tool.id) {
      // Lift before the bit comes out.
      if (toolId !== null) emit(`${def.motion.rapidCommand} Z${fmt(safeZ)}`);
      for (const c of change.commands) emit(fill(c, opVars));
      // After a tool change nothing is assumed about where the machine is:
      // the next move lifts to safe Z before going across, and feed is written again.
      g = '';
      x = y = z = f = NaN;
      rpm = NaN;
    }
    toolId = op.tool.id;
    // The spindle is (re)started whenever the speed changes, same bit or not.
    if (Math.round(op.cut.rpm) !== rpm) {
      rpm = Math.round(op.cut.rpm);
      emit(`${def.feedSpeed.spindleOnCW} ${def.feedSpeed.rpmCommand}${rpm}`);
    }
    for (const m of op.moves) {
      const mx = m.x - job.zero.x;
      const my = m.y - job.zero.y;
      const mz = m.z - job.zero.z;
      const words: string[] = [];
      const cmd = m.kind === 'rapid' ? def.motion.rapidCommand : def.motion.linearCommand;
      const first = Number.isNaN(z);
      if (first) {
        // Always reach safe height before the first move across.
        emit(`${def.motion.rapidCommand} Z${fmt(safeZ)}`);
        g = def.motion.rapidCommand;
        z = safeZ;
      }
      if (fmt(mx) !== fmt(x)) words.push(`X${fmt(mx)}`);
      if (fmt(my) !== fmt(y)) words.push(`Y${fmt(my)}`);
      if (fmt(mz) !== fmt(z)) words.push(`Z${fmt(mz)}`);
      if (!words.length) continue;
      const feed = m.kind === 'plunge' ? op.cut.plunge : op.cut.feed;
      if (m.kind !== 'rapid' && feed !== f) {
        words.push(`${def.feedSpeed.feedCommand}${fmt(feed)}`);
        f = feed;
      }
      emit(cmd !== g ? `${cmd} ${words.join(' ')}` : words.join(' '));
      g = cmd;
      x = mx;
      y = my;
      z = mz;
    }
  });
  if (!Number.isNaN(z) && fmt(z) !== fmt(safeZ)) emit(`${def.motion.rapidCommand} Z${fmt(safeZ)}`);
  emit(def.feedSpeed.spindleOff);
  for (const h of def.program.footer) emit(fill(h, vars));
  emit(def.stop.programEndCommand);
  return lines.join('\n') + '\n';
}

export interface GcodeFile {
  readonly name: string;
  readonly text: string;
}

/** File-name friendly text: letters, digits and dashes. */
export function slug(text: string): string {
  return (
    text
      .replace(/"/g, 'in')
      .replace(/°/g, 'deg')
      .replace(/[^A-Za-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .toLowerCase() || 'job'
  );
}

/**
 * Split a job into files. `perBit`: one file for each run of operations that
 * share a bit, numbered in cutting order (job-1-1-4in-flat-end-mill.tap).
 * `single`: one file with tool changes.
 */
export function gcodeFiles(job: PostJob, mode: 'perBit' | 'single', def: PostDefinition = MACH3): GcodeFile[] {
  const base = slug(job.programName);
  if (mode === 'single' || job.operations.length === 0) return [{ name: `${base}.${def.fileExtension}`, text: writeProgram(job, def) }];
  const runs: PostOperation[][] = [];
  for (const op of job.operations) {
    const last = runs[runs.length - 1];
    if (last && last[0]!.tool.id === op.tool.id) last.push(op);
    else runs.push([op]);
  }
  return runs.map((ops, i) => ({
    name: `${base}-${i + 1}-${slug(ops[0]!.tool.name)}.${def.fileExtension}`,
    text: writeProgram({ ...job, programName: `${job.programName} ${i + 1} ${ops[0]!.tool.name}`, operations: ops }, def),
  }));
}
