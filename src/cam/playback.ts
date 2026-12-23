// Playing a simulated cut: where the bit is and what wood is left at any moment
// of the job. It reads the same G-code and cuts the same grid as simulate(), so
// the end of the playback is exactly what simulate() leaves.
//
// Wood only ever comes off, so going forward cuts the moves in between. Going
// back starts from the nearest earlier copy of the grid, kept as the job was
// first run through.

import { RAPID } from './plan';
import { cutSegment, reachWatch, traceMotion, type P3, type SimGrid, type SimHit, type SimProgram } from './sim';

/** A rectangle of grid cells, both ends included. */
export interface CellBox {
  readonly i0: number;
  readonly i1: number;
  readonly j0: number;
  readonly j1: number;
}

/** One toolpath's stretch of the job. */
export interface PlaybackPart {
  readonly name: string;
  readonly toolName: string;
  readonly program: number;
  /** Seconds from the start of the job. */
  readonly start: number;
}

/** A rapid move that went through wood. */
export interface RapidHit {
  readonly time: number;
  readonly program: number;
  readonly line: number;
}

export interface PlaybackNow {
  /** The bit's tip, model coordinates, mm. */
  readonly tip: P3;
  readonly program: number;
  /** Index into `parts`. */
  readonly part: number;
  readonly line: number;
  readonly rapid: boolean;
  /** mm/min */
  readonly feed: number;
}

/** How many copies of the grid are kept for going back. Memory is this many grids. */
const KEEP = 48;
/** A rapid has to take off more than this to count as a hit, mm. */
const HIT_DEPTH = 0.02;

interface Kept {
  /** Moves already cut in this copy. */
  readonly done: number;
  readonly h: Float32Array;
}

export class Playback {
  /** The wood at the current moment. Its heights change in place. */
  readonly grid: SimGrid;
  readonly programs: readonly SimProgram[];
  /** Length of the job, seconds. */
  readonly duration: number;
  readonly parts: readonly PlaybackPart[];
  readonly hits: readonly RapidHit[];
  /** Where the shank or the collet nut would hit the wood. */
  readonly bodyHits: readonly SimHit[];
  /** The wood as it is at the end of the job. */
  readonly finished: Float32Array;

  /** Six numbers a move: from x y z, to x y z. */
  private readonly path: Float64Array;
  /** When each move ends, seconds. */
  private readonly ends: Float64Array;
  private readonly program: Uint16Array;
  private readonly line: Uint32Array;
  /** mm/min; negative for a rapid. */
  private readonly speed: Float64Array;
  private readonly kept: Kept[] = [];
  private readonly listeners = new Set<(cut: CellBox | null) => void>();
  /** Moves fully cut into the grid. */
  private done = 0;
  private t = 0;

  /** Reads the programs and runs the whole job once over `grid`, which must be uncut. Starts at time 0. */
  static create(grid: SimGrid, programs: readonly SimProgram[], zero: { x: number; y: number; z: number }): Playback | string {
    const path: number[] = [];
    const ends: number[] = [];
    const program: number[] = [];
    const line: number[] = [];
    const speed: number[] = [];
    let t = 0;
    const res = traceMotion(programs, zero, ({ a, b, program: p, rapid, feed, line: l }) => {
      const mmPerMin = rapid ? RAPID : feed ?? RAPID;
      t += (60 * Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])) / mmPerMin;
      path.push(a[0], a[1], a[2], b[0], b[1], b[2]);
      ends.push(t);
      program.push(p);
      line.push(l);
      speed.push(rapid ? -mmPerMin : mmPerMin);
    });
    if (typeof res === 'string') return res;
    if (ends.length === 0) return 'Nothing to simulate';
    return new Playback(grid, programs, path, ends, program, line, speed);
  }

  private constructor(grid: SimGrid, programs: readonly SimProgram[], path: number[], ends: number[], program: number[], line: number[], speed: number[]) {
    this.grid = grid;
    this.programs = programs;
    this.path = Float64Array.from(path);
    this.ends = Float64Array.from(ends);
    this.program = Uint16Array.from(program);
    this.line = Uint32Array.from(line);
    this.speed = Float64Array.from(speed);
    this.duration = ends[ends.length - 1]!;
    this.parts = this.findParts();
    ({ hits: this.hits, bodyHits: this.bodyHits, finished: this.finished } = this.firstRun());
  }

  get time(): number {
    return this.t;
  }

  private from(n: number): P3 {
    return [this.path[n * 6]!, this.path[n * 6 + 1]!, this.path[n * 6 + 2]!];
  }

  private to(n: number): P3 {
    return [this.path[n * 6 + 3]!, this.path[n * 6 + 4]!, this.path[n * 6 + 5]!];
  }

  private findParts(): PlaybackPart[] {
    const parts: PlaybackPart[] = [];
    let n = 0;
    this.programs.forEach((prog, p) => {
      for (const op of prog.operations ?? []) {
        while (n < this.ends.length && (this.program[n]! < p || (this.program[n] === p && this.line[n]! < op.line))) n++;
        parts.push({ name: op.name, toolName: op.toolName, program: p, start: n === 0 ? 0 : this.ends[n - 1]! });
      }
    });
    return parts;
  }

  /** Grid cells the bit covers from a to b, or null when it is off the stock or above it. */
  private cells(prog: SimProgram, a: P3, b: P3): CellBox | null {
    const g = this.grid;
    if (Math.min(a[2], b[2]) >= g.top) return null;
    const r = prog.toolRadius;
    const i0 = Math.max(0, Math.floor((Math.min(a[0], b[0]) - r - g.x0) / g.cell));
    const i1 = Math.min(g.nx - 1, Math.ceil((Math.max(a[0], b[0]) + r - g.x0) / g.cell));
    const j0 = Math.max(0, Math.floor((Math.min(a[1], b[1]) - r - g.y0) / g.cell));
    const j1 = Math.min(g.ny - 1, Math.ceil((Math.max(a[1], b[1]) + r - g.y0) / g.cell));
    return i0 > i1 || j0 > j1 ? null : { i0, i1, j0, j1 };
  }

  /** Whether moving from a to b would take wood off, a cell in from the bit's edge so rounding doesn't count. */
  private takesWood(prog: SimProgram, a: P3, b: P3, c: CellBox): boolean {
    const g = this.grid;
    const nx = c.i1 - c.i0 + 1;
    const ny = c.j1 - c.j0 + 1;
    const h = new Float32Array(nx * ny);
    for (let j = 0; j < ny; j++) h.set(g.h.subarray((c.j0 + j) * g.nx + c.i0, (c.j0 + j) * g.nx + c.i0 + nx), j * nx);
    const before = h.slice();
    cutSegment({ ...g, x0: g.x0 + c.i0 * g.cell, y0: g.y0 + c.j0 * g.cell, nx, ny, h }, { ...prog, toolRadius: Math.max(prog.toolRadius / 2, prog.toolRadius - g.cell) }, a, b);
    return h.some((z, k) => z < before[k]! - HIT_DEPTH);
  }

  /** Cut the whole job, keeping copies of the grid on the way and noting rapids through wood. */
  private firstRun(): { hits: RapidHit[]; bodyHits: SimHit[]; finished: Float32Array } {
    const hits: RapidHit[] = [];
    const reach = reachWatch(this.grid, this.programs);
    const count = this.ends.length;
    const work = (n: number) => {
      const c = this.cells(this.programs[this.program[n]!]!, this.from(n), this.to(n));
      return 1 + (c ? (c.i1 - c.i0 + 1) * (c.j1 - c.j0 + 1) : 0);
    };
    let total = 0;
    for (let n = 0; n < count; n++) total += work(n);
    this.kept.push({ done: 0, h: this.grid.h.slice() });
    let since = 0;
    for (let n = 0; n < count; n++) {
      const prog = this.programs[this.program[n]!]!;
      const a = this.from(n);
      const b = this.to(n);
      if (this.speed[n]! < 0) {
        const c = this.cells(prog, a, b);
        if (c && this.takesWood(prog, a, b, c)) hits.push({ time: n === 0 ? 0 : this.ends[n - 1]!, program: this.program[n]!, line: this.line[n]! });
      }
      reach.before(this.program[n]!, a, b, this.speed[n]! < 0);
      cutSegment(this.grid, prog, a, b);
      since += work(n);
      if (since >= total / KEEP && n < count - 1) {
        this.kept.push({ done: n + 1, h: this.grid.h.slice() });
        since = 0;
      }
    }
    const finished = this.grid.h.slice();
    this.grid.h.set(this.kept[0]!.h);
    return { hits, bodyHits: reach.end(), finished };
  }

  /** The move under way at the current time. */
  private current(): number {
    return Math.min(this.done, this.ends.length - 1);
  }

  /** How far along move n the current time is, 0 to 1. */
  private along(n: number): number {
    const start = n === 0 ? 0 : this.ends[n - 1]!;
    const took = this.ends[n]! - start;
    return took > 0 ? Math.min(1, Math.max(0, (this.t - start) / took)) : 1;
  }

  private at(n: number, f: number): P3 {
    const a = this.from(n);
    const b = this.to(n);
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
  }

  now(): PlaybackNow {
    const n = this.current();
    const program = this.program[n]!;
    let part = 0;
    while (part + 1 < this.parts.length && this.parts[part + 1]!.start <= this.t && this.parts[part + 1]!.program <= program) part++;
    return { tip: this.at(n, this.along(n)), program, part, line: this.line[n]!, rapid: this.speed[n]! < 0, feed: Math.abs(this.speed[n]!) };
  }

  /** Go to a time, seconds. */
  seek(time: number) {
    const t = Math.min(this.duration, Math.max(0, time));
    if (t === this.t) return;
    const g = this.grid;
    // Moves finished by then.
    let lo = 0;
    let hi = this.ends.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.ends[mid]! <= t) lo = mid + 1;
      else hi = mid;
    }
    let box: CellBox | null = null;
    if (t < this.t) {
      const from = this.kept.filter((k) => k.done <= lo).pop()!;
      g.h.set(from.h);
      this.done = from.done;
      box = { i0: 0, i1: g.nx - 1, j0: 0, j1: g.ny - 1 };
    }
    const cut = (prog: SimProgram, a: P3, b: P3) => {
      const c = this.cells(prog, a, b);
      if (!c) return;
      cutSegment(g, prog, a, b);
      box = box ? { i0: Math.min(box.i0, c.i0), i1: Math.max(box.i1, c.i1), j0: Math.min(box.j0, c.j0), j1: Math.max(box.j1, c.j1) } : c;
    };
    for (; this.done < lo; this.done++) cut(this.programs[this.program[this.done]!]!, this.from(this.done), this.to(this.done));
    this.t = t;
    if (lo < this.ends.length) cut(this.programs[this.program[lo]!]!, this.from(lo), this.at(lo, this.along(lo)));
    for (const l of this.listeners) l(box);
  }

  /** Called after every seek with the cells that may have changed, null for none. */
  subscribe(listener: (cut: CellBox | null) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
