// The G-code writer. It follows a post-processor definition in the format
// PureCutCNC uses (src/cam/post/mach3.json is copied from it, see NOTICE; the
// other machines' files are BilldCAM's own and add a few optional fields),
// reading the parts a 3-axis router job needs: number format, header,
// operation comments, tool change, spindle and the program end.
//
// Moves come in model coordinates (mm above the sketch). Here they are moved
// to the machine's zero and written in the job's units.

import type { Units } from '../core/units';
import { MM_PER_INCH } from '../core/units';
import type { Tool } from '../core/model';
import { rampFeed, type Move } from './moves';
import { arcCentre, fitArcs, type ArcMove } from './arcs';
import type { ResolvedCut } from './plan';
import grbl from './post/grbl.json';
import linuxcnc from './post/linuxcnc.json';
import mach3 from './post/mach3.json';
import mach4 from './post/mach4.json';

export interface PostDefinition {
  readonly id: string;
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
    /**
     * Keep comments to short, plain letters. GRBL acts on some characters the
     * moment they arrive, even inside a comment: ! pauses the machine, and
     * bytes above 127 (any accent, dash or degree sign) can change its speed.
     */
    readonly plainComments?: boolean;
    readonly lineNumbers: boolean;
    readonly lineNumberIncrement: number;
  };
  readonly workCoordinates: { readonly selectCommand: string };
  readonly motion: {
    readonly rapidCommand: string;
    readonly linearCommand: string;
    readonly cwArcCommand: string;
    readonly ccwArcCommand: string;
    /** Whether the machine takes arc moves; without them arcs go out as short lines. */
    readonly arcInterpolation: boolean;
    /** How far a rounded-off corner may stray from the path; fills {pathTolerance}. */
    readonly pathTolerance?: { readonly mm: number; readonly inch: number };
  };
  readonly feedSpeed: {
    readonly feedCommand: string;
    readonly rpmCommand: string;
    readonly spindleOnCW: string;
    readonly spindleOff: string;
    /** Lines after the spindle starts or changes speed, such as a wait. */
    readonly afterSpindleOn?: readonly string[];
  };
  /**
   * Null: the machine can't change bits inside a program, so it only gets one
   * file per bit. `loadFirst`: a file with several bits loads its first one
   * too, so every bit's length comes from the machine's tool table.
   */
  readonly toolChange: { readonly commands: readonly string[]; readonly loadFirst?: boolean } | null;
  readonly stop: { readonly programEndCommand: string; /** Waits for Cycle Start. M0 when left out. */ readonly pauseCommand?: string };
}

export const MACH3: PostDefinition = mach3;
export const GRBL: PostDefinition = grbl;
export const MACH4: PostDefinition = mach4;
export const LINUXCNC: PostDefinition = linuxcnc;

/** Every machine BilldCAM writes for, in the order shown. The first is the default. */
export const MACHINES: readonly PostDefinition[] = [MACH3, MACH4, GRBL, LINUXCNC];

/**
 * How the checked toolpaths go into files (Bill, 12-28):
 * - `single`: one file in cutting order. At each bit change it lifts, stops the spindle and pauses (M0) to change the bit and set Z.
 * - `perTool`: one file per bit, each with every toolpath that uses it, in cutting order; files numbered by each bit's first use.
 * - `perToolpath`: one file per toolpath, numbered in cutting order.
 * - `perBit`: one file per run of toolpaths that share a bit (the simulator's files).
 */
export type FileMode = 'single' | 'perTool' | 'perToolpath' | 'perBit';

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
  /** Where the bit goes at the end of every file: X and Y from the machine's zero, Z a model height, never below `safe`. */
  readonly end?: { readonly x: number; readonly y: number; readonly z: number };
  readonly operations: readonly PostOperation[];
}

/** Comment text can't hold the comment brackets themselves. */
function safeComment(text: string, def: PostDefinition): string {
  // Every control character and line separator, not just the usual line ends.
  let t = text.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ');
  for (const ch of [def.program.commentPrefix, def.program.commentSuffix]) if (ch) t = t.split(ch).join(' ');
  if (def.program.plainComments) {
    t = t
      .replace(/"/g, 'in')
      .replace(/°/g, 'deg')
      .normalize('NFKD')
      .replace(/[^A-Za-z0-9 .,:/+_-]/g, ' ')
      .replace(/ +/g, ' ')
      .trim()
      .slice(0, 48);
  }
  return t.trim();
}

function fill(line: string, vars: Record<string, string | number>): string {
  return line.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

/** Feed for one move, mm/min. Ramps slow down so they never sink faster than the plunge rate. */
function feedOf(m: Move | ArcMove, cut: ResolvedCut, a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }): number {
  if (m.kind === 'plunge') return cut.plunge;
  // Side finishing can have a feed rate of its own.
  if ('feed' in m && m.feed !== undefined) cut = { ...cut, feed: m.feed };
  if (m.kind !== 'ramp') return cut.feed;
  const across = 'arc' in m ? m.arc.r * m.arc.sweep : Math.hypot(b.x - a.x, b.y - a.y);
  const feed = rampFeed(Math.hypot(across, b.z - a.z), a.z - b.z, cut.feed, cut.plunge);
  // Whole mm/min when slowed, so a steady slope doesn't repeat F on every line.
  return feed < cut.feed ? Math.max(1, Math.floor(feed + 1e-6)) : feed;
}

/**
 * Write one program. Operations that use different bits get a tool change
 * between them. `starts` is filled with the line each operation starts on.
 */
export function writeProgram(job: PostJob, def: PostDefinition = MACH3, starts: number[] = [], pause = false): string {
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
    // Line numbers have five digits at most, so a long file starts them over.
    if (n > 99_999) n = def.program.lineNumberIncrement;
    lines.push(def.program.lineNumbers ? `N${n} ${text}` : text);
  };

  const vars: Record<string, string | number> = {
    programName: safeComment(job.programName, def),
    unitsCommand: inch ? def.units.inchCommand : def.units.mmCommand,
    wcsCommand: def.workCoordinates.selectCommand,
    pathTolerance: def.motion.pathTolerance?.[inch ? 'inch' : 'mm'] ?? '',
  };
  for (const h of def.program.header) emit(fill(h, vars));

  // Modal state: only what changes is written.
  let g = '';
  let x = NaN;
  let y = NaN;
  let z = NaN;
  let f = '';
  let toolId: string | null = null;
  let rpm = NaN;
  const safeZ = job.safe - job.zero.z;
  /** The number as the machine will read it, mm. */
  const written = (mm: number) => Number(fmt(mm)) / k;

  /**
   * An arc's G2/G3 and centre words, or null to write a straight move. Mach3
   * stops on an arc whose two ends are not equally far from its centre (0.0002"
   * or 0.002 mm), so the centre is worked out from the ends as written.
   */
  const arcWords = (m: Move | ArcMove, from: { x: number; y: number }, to: { x: number; y: number }) => {
    if (!('arc' in m)) return null;
    const ax = written(from.x);
    const ay = written(from.y);
    const c = arcCentre(ax, ay, written(to.x), written(to.y), m.arc);
    if (!c) return null;
    return { command: m.arc.cw ? def.motion.cwArcCommand : def.motion.ccwArcCommand, words: `I${fmt(c.x - ax)} J${fmt(c.y - ay)}` };
  };
  const change = def.toolChange;
  // Bit changes by hand load no bit at the start: the first one is already in.
  const loadFirst = !pause && !!change?.loadFirst && job.operations.some((o) => o.tool.id !== job.operations[0]!.tool.id);

  job.operations.forEach((op, i) => {
    starts.push(lines.length + 1);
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
      if (!change) throw new Error(`${def.name} can't change bits inside a program`);
      // Lift before the bit comes out.
      if (toolId !== null) emit(`${def.motion.rapidCommand} Z${fmt(safeZ)}`);
      if (pause) {
        // The spindle stops, the bit goes where the job ends (if set), and the program waits.
        emit(def.feedSpeed.spindleOff);
        if (job.end) {
          const up = Math.max(safeZ, job.end.z - job.zero.z);
          if (fmt(up) !== fmt(safeZ)) emit(`${def.motion.rapidCommand} Z${fmt(up)}`);
          emit(`${def.motion.rapidCommand} X${fmt(job.end.x)} Y${fmt(job.end.y)}`);
        }
        emit(`${def.program.commentPrefix} ${safeComment(`Change to T${op.tool.number} ${op.tool.name}, set Z zero, then Cycle Start`, def)} ${def.program.commentSuffix}`);
        emit(def.stop.pauseCommand ?? 'M0');
      } else for (const c of change.commands) emit(fill(c, opVars));
      // After a tool change nothing is assumed about where the machine is:
      // the next move lifts to safe Z before going across, and feed is written again.
      g = '';
      x = y = z = NaN;
      f = '';
      rpm = NaN;
    }
    toolId = op.tool.id;
    // The spindle is (re)started whenever the speed changes, same bit or not.
    if (Math.round(op.cut.rpm) !== rpm) {
      rpm = Math.round(op.cut.rpm);
      emit(`${def.feedSpeed.spindleOnCW} ${def.feedSpeed.rpmCommand}${rpm}`);
      for (const c of def.feedSpeed.afterSpindleOn ?? []) emit(fill(c, opVars));
    }
    for (const m of def.motion.arcInterpolation ? fitArcs(op.moves) : op.moves) {
      const mx = m.x - job.zero.x;
      const my = m.y - job.zero.y;
      const mz = m.z - job.zero.z;
      const words: string[] = [];
      const first = Number.isNaN(z);
      if (first) {
        // Always reach safe height before the first move across.
        emit(`${def.motion.rapidCommand} Z${fmt(safeZ)}`);
        g = def.motion.rapidCommand;
        z = safeZ;
      }
      const arc = arcWords(m, { x, y }, { x: mx, y: my });
      if (fmt(mx) !== fmt(x)) words.push(`X${fmt(mx)}`);
      if (fmt(my) !== fmt(y)) words.push(`Y${fmt(my)}`);
      if (fmt(mz) !== fmt(z)) words.push(`Z${fmt(mz)}`);
      if (!words.length) continue;
      if (arc) words.push(arc.words);
      // Bill (12-28): only cutting runs at a feed rate. Straight up out of the cut (over a tab, say) cuts nothing.
      const up = !arc && words.length === 1 && words[0]!.startsWith('Z') && mz > z;
      const rapid = m.kind === 'rapid' || up;
      const cmd = rapid ? def.motion.rapidCommand : def.motion.linearCommand;
      const feed = fmt(feedOf(m, op.cut, { x, y, z }, { x: mx, y: my, z: mz }));
      if (!rapid && feed !== f) {
        words.push(`${def.feedSpeed.feedCommand}${feed}`);
        f = feed;
      }
      const command = arc ? arc.command : cmd;
      emit(command !== g ? `${command} ${words.join(' ')}` : words.join(' '));
      g = command;
      x = mx;
      y = my;
      z = mz;
    }
  });
  const endZ = job.end ? Math.max(safeZ, job.end.z - job.zero.z) : safeZ;
  if (!Number.isNaN(z) && fmt(z) !== fmt(endZ)) emit(`${def.motion.rapidCommand} Z${fmt(endZ)}`);
  emit(def.feedSpeed.spindleOff);
  // Only once it is up, with the spindle told to stop, does the bit go across.
  if (job.end && !Number.isNaN(z)) emit(`${def.motion.rapidCommand} X${fmt(job.end.x)} Y${fmt(job.end.y)}`);
  for (const h of def.program.footer) emit(fill(h, vars));
  emit(def.stop.programEndCommand);
  return lines.join('\n') + '\n';
}

export interface GcodeFile {
  readonly name: string;
  readonly text: string;
}

/** What each file cuts, in order. Kept out of the file itself so files compare and travel as plain text. */
const cutBy = new WeakMap<GcodeFile, readonly PostOperation[]>();
export const operationsOf = (f: GcodeFile): readonly PostOperation[] | undefined => cutBy.get(f);
const withOps = (f: GcodeFile, ops: readonly PostOperation[]): GcodeFile => (cutBy.set(f, ops), f);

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

/** Split a job into files, as `mode` says (see FileMode). */
export function gcodeFiles(job: PostJob, mode: FileMode, def: PostDefinition = MACH3): GcodeFile[] {
  const base = slug(job.programName);
  const ops = job.operations;
  if ((mode === 'single' && def.toolChange) || ops.length === 0) return [withOps({ name: `${base}.${def.fileExtension}`, text: writeProgram(job, def, [], mode === 'single') }, ops)];
  if (mode === 'perToolpath')
    return ops.map((op, i) =>
      withOps({ name: `${base}-${i + 1}-${slug(op.name)}.${def.fileExtension}`, text: writeProgram({ ...job, programName: `${job.programName} ${i + 1} ${op.name}`, operations: [op] }, def) }, [op]),
    );
  const runs: PostOperation[][] = [];
  for (const op of ops) {
    // One file per bit takes in every toolpath with that bit; otherwise only the ones straight after.
    const last = mode === 'perTool' ? runs.find((r) => r[0]!.tool.id === op.tool.id) : runs[runs.length - 1];
    if (last && last[0]!.tool.id === op.tool.id) last.push(op);
    else runs.push([op]);
  }
  return runs.map((run, i) =>
    withOps({ name: `${base}-${i + 1}-${slug(run[0]!.tool.name)}.${def.fileExtension}`, text: writeProgram({ ...job, programName: `${job.programName} ${i + 1} ${run[0]!.tool.name}`, operations: run }, def) }, run),
  );
}
