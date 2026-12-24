// Playing G-code: where the bit is and what wood is left at any moment. It only
// knows the G-code, the stock and the bits, never the drawing the file came from.
//
// Wood only ever comes off, so going forward cuts the moves in between. Going
// back, or far ahead, starts from the nearest earlier copy of the grid, kept as
// the job was first run through.

import { cutSegment, type SimBit } from './bitCut';
import type { GcodeMotion } from './gcode';
import { reachWatch, type P3, type SimGrid, type SimHit } from './sim';

/** One file to play, with the bit for each of its tools. */
export interface PlaybackFile {
  readonly name: string;
  readonly motion: GcodeMotion;
  readonly bits: readonly SimBit[];
  readonly tile?: SimTile;
}

/** Which length of a long board a file cuts, when the board is slid along between files. */
export interface SimTile {
  /** From 1. */
  readonly number: number;
  /** Where the file's zero is, from the zero of the first tile, mm. */
  readonly x: number;
  readonly y: number;
}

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
  /** Name of its bit. */
  readonly bit: string;
  /** Index of its first move. */
  readonly first: number;
  /** Seconds from the start of the job. */
  readonly start: number;
}

/** A rapid move that went through wood. */
export interface RapidHit {
  readonly time: number;
  /** Index into `fileNames`. */
  readonly file: number;
  readonly line: number;
}

export interface PlaybackNow {
  /** The bit's tip, mm from the zero of the first file. */
  readonly tip: P3;
  /** Where the zero of the file being run is, from the same place. */
  readonly zero: { readonly x: number; readonly y: number };
  /** Index into `bits`. */
  readonly bit: number;
  /** Index into `fileNames`. */
  readonly file: number;
  /** Index into `parts`. */
  readonly part: number;
  readonly line: number;
  readonly rapid: boolean;
  /** mm/min */
  readonly feed: number;
}

/** Memory for the copies of the grid kept for going back; at most 48 of them. */
const KEEP_BYTES = 120e6;
/** A rapid has to take off more than this to count as a hit, mm. */
const HIT_DEPTH = 0.02;

export interface Kept {
  /** Moves already cut in this copy. */
  readonly done: number;
  readonly h: Float32Array;
}

/** What the first run through a job finds out. */
export interface FirstRun {
  readonly hits: readonly RapidHit[];
  readonly bodyHits: readonly SimHit[];
  readonly kept: readonly Kept[];
}

export class Playback {
  /** The wood at the current moment. Its heights change in place. */
  readonly grid: SimGrid;
  /** Every bit used, file by file. */
  readonly bits: readonly SimBit[];
  readonly fileNames: readonly string[];
  private readonly zeros: readonly { readonly x: number; readonly y: number }[];
  /** Length of the job, seconds. */
  readonly duration: number;
  readonly parts: readonly PlaybackPart[];
  readonly hits: readonly RapidHit[];
  /** Where the shank or the collet nut would hit the wood. */
  readonly bodyHits: readonly SimHit[];

  /** Six numbers a move: from x y z, to x y z. */
  private readonly path: Float64Array;
  /** When each move ends, seconds. */
  private readonly ends: Float64Array;
  private readonly file: Uint16Array;
  /** Index into `bits`. */
  private readonly bit: Uint16Array;
  private readonly line: Uint32Array;
  /** mm/min; negative for a rapid. */
  private readonly speed: Float64Array;
  readonly ran: FirstRun;
  private readonly listeners = new Set<(cut: CellBox | null) => void>();
  /** Moves fully cut into the grid. */
  private done = 0;
  private t = 0;

  /**
   * Plays the files one after another on `grid`, which must be uncut and in
   * the files' coordinates. The whole job is run through once here; the
   * playback starts at time 0. With `ran`, a worker did that already; `at` hears how far along it is, 0 to 1.
   */
  constructor(grid: SimGrid, files: readonly PlaybackFile[], { ran, at }: { readonly ran?: FirstRun; readonly at?: (done: number) => void } = {}) {
    const count = files.reduce((n, f) => n + f.motion.speed.length, 0);
    if (count === 0) throw new Error('Nothing to simulate');
    this.grid = grid;
    this.fileNames = files.map((f) => f.name);
    this.zeros = files.map(({ tile }) => ({ x: tile?.x ?? 0, y: tile?.y ?? 0 }));
    this.path = new Float64Array(count * 6);
    this.ends = new Float64Array(count);
    this.file = new Uint16Array(count);
    this.bit = new Uint16Array(count);
    this.line = new Uint32Array(count);
    this.speed = new Float64Array(count);
    const bits: SimBit[] = [];
    const parts: PlaybackPart[] = [];
    let base = 0;
    let t = 0;
    files.forEach(({ motion, bits: own, tile }, f) => {
      const n = motion.speed.length;
      this.path.set(motion.path, base * 6);
      if (tile)
        for (let i = base * 6; i < (base + n) * 6; i += 3) {
          this.path[i]! += tile.x;
          this.path[i + 1]! += tile.y;
        }
      this.line.set(motion.line, base);
      this.speed.set(motion.speed, base);
      this.file.fill(f, base, base + n);
      let next = 0;
      for (let i = 0; i < n; i++) {
        if (motion.parts[next]?.first === i) parts.push({ name: `${tile ? `Tile ${tile.number}: ` : ''}${motion.parts[next++]!.name}`, bit: own[motion.tool[i]!]!.name, first: base + i, start: t });
        const p = i * 6;
        const m = motion.path;
        t += (60 * Math.hypot(m[p + 3]! - m[p]!, m[p + 4]! - m[p + 1]!, m[p + 5]! - m[p + 2]!)) / Math.abs(motion.speed[i]!);
        this.ends[base + i] = t;
        this.bit[base + i] = bits.length + motion.tool[i]!;
      }
      bits.push(...own);
      base += n;
    });
    this.bits = bits;
    this.parts = parts;
    this.duration = t;
    this.ran = ran ?? this.firstRun(at);
    ({ hits: this.hits, bodyHits: this.bodyHits } = this.ran);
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

  /** Grid cells the bit covers from a to b, or null when it is off the stock or above it. */
  private cells(bit: SimBit, a: P3, b: P3): CellBox | null {
    const g = this.grid;
    if (Math.min(a[2], b[2]) >= g.top) return null;
    const r = bit.diameter / 2;
    const i0 = Math.max(0, Math.floor((Math.min(a[0], b[0]) - r - g.x0) / g.cell));
    const i1 = Math.min(g.nx - 1, Math.ceil((Math.max(a[0], b[0]) + r - g.x0) / g.cell));
    const j0 = Math.max(0, Math.floor((Math.min(a[1], b[1]) - r - g.y0) / g.cell));
    const j1 = Math.min(g.ny - 1, Math.ceil((Math.max(a[1], b[1]) + r - g.y0) / g.cell));
    return i0 > i1 || j0 > j1 ? null : { i0, i1, j0, j1 };
  }

  /** Whether moving from a to b would take wood off, a cell in from the bit's edge so rounding doesn't count. */
  private takesWood(bit: SimBit, a: P3, b: P3, c: CellBox): boolean {
    const g = this.grid;
    const nx = c.i1 - c.i0 + 1;
    const ny = c.j1 - c.j0 + 1;
    const h = new Float32Array(nx * ny);
    for (let j = 0; j < ny; j++) h.set(g.h.subarray((c.j0 + j) * g.nx + c.i0, (c.j0 + j) * g.nx + c.i0 + nx), j * nx);
    const before = h.slice();
    cutSegment({ ...g, x0: g.x0 + c.i0 * g.cell, y0: g.y0 + c.j0 * g.cell, nx, ny, h }, { ...bit, diameter: Math.max(bit.diameter / 2, bit.diameter - 2 * g.cell) }, a, b);
    return h.some((z, k) => z < before[k]! - HIT_DEPTH);
  }

  /** Cut the whole job, keeping copies of the grid on the way and noting rapids through wood. */
  private firstRun(at?: (done: number) => void): FirstRun {
    const hits: RapidHit[] = [];
    const kept: Kept[] = [];
    const reach = reachWatch(this.grid, this.bits);
    const count = this.ends.length;
    const work = (n: number) => {
      const c = this.cells(this.bits[this.bit[n]!]!, this.from(n), this.to(n));
      return 1 + (c ? (c.i1 - c.i0 + 1) * (c.j1 - c.j0 + 1) : 0);
    };
    let total = 0;
    for (let n = 0; n < count; n++) total += work(n);
    kept.push({ done: 0, h: this.grid.h.slice() });
    let since = 0;
    let cut = 0;
    const keep = Math.max(4, Math.min(48, Math.floor(KEEP_BYTES / this.grid.h.byteLength)));
    for (let n = 0; n < count; n++) {
      const bit = this.bits[this.bit[n]!]!;
      const a = this.from(n);
      const b = this.to(n);
      if (this.speed[n]! < 0) {
        const c = this.cells(bit, a, b);
        if (c && this.takesWood(bit, a, b, c)) hits.push({ time: n === 0 ? 0 : this.ends[n - 1]!, file: this.file[n]!, line: this.line[n]! });
      }
      reach.before(this.bit[n]!, a, b, this.speed[n]! < 0);
      cutSegment(this.grid, bit, a, b);
      const w = work(n);
      since += w;
      cut += w;
      if (at && n % 500 === 0) at(cut / total);
      if (since >= total / keep && n < count - 1) {
        kept.push({ done: n + 1, h: this.grid.h.slice() });
        since = 0;
      }
    }
    this.grid.h.set(kept[0]!.h);
    return { hits, bodyHits: reach.end(), kept };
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
    let part = 0;
    while (part + 1 < this.parts.length && this.parts[part + 1]!.first <= n) part++;
    return { tip: this.at(n, this.along(n)), zero: this.zeros[this.file[n]!]!, bit: this.bit[n]!, file: this.file[n]!, part, line: this.line[n]!, rapid: this.speed[n]! < 0, feed: Math.abs(this.speed[n]!) };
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
    // Start from a copy when going back, and when one is further along than the wood is now.
    const from = this.ran.kept.filter((k) => k.done <= lo).pop()!;
    if (t < this.t || from.done > this.done) {
      g.h.set(from.h);
      this.done = from.done;
      box = { i0: 0, i1: g.nx - 1, j0: 0, j1: g.ny - 1 };
    }
    const cut = (bit: SimBit, a: P3, b: P3) => {
      const c = this.cells(bit, a, b);
      if (!c) return;
      cutSegment(g, bit, a, b);
      box = box ? { i0: Math.min(box.i0, c.i0), i1: Math.max(box.i1, c.i1), j0: Math.min(box.j0, c.j0), j1: Math.max(box.j1, c.j1) } : c;
    };
    for (; this.done < lo; this.done++) cut(this.bits[this.bit[this.done]!]!, this.from(this.done), this.to(this.done));
    this.t = t;
    if (lo < this.ends.length) cut(this.bits[this.bit[lo]!]!, this.from(lo), this.at(lo, this.along(lo)));
    for (const l of this.listeners) l(box);
  }

  /** Called after every seek with the cells that may have changed, null for none. */
  subscribe(listener: (cut: CellBox | null) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
