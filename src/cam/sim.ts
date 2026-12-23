// The cut simulator. It reads the G-code text that was written (not the moves
// that went into it), so it checks the writer too, using PureCutCNC's G-code
// parser. The stock is a grid of heights; a flat end mill moving along each
// line lowers every cell it passes over to the lowest height its tip reaches
// there. The result can be drawn in 3D and compared with the model in tests.

import { MM_PER_INCH } from '../core/units';
import { parseGcodeMotion } from './purecut/gcodeMotionParser';

export interface SimGrid {
  /** Model coordinates of cell (0, 0)'s centre, and the cell size, mm. */
  readonly x0: number;
  readonly y0: number;
  readonly cell: number;
  readonly nx: number;
  readonly ny: number;
  /** Height of each cell (model heights, mm), row by row from the front. */
  readonly h: Float32Array;
  readonly top: number;
  readonly bottom: number;
}

export function createGrid(rect: { minX: number; minY: number; maxX: number; maxY: number }, bottom: number, top: number, cell: number): SimGrid {
  const nx = Math.max(1, Math.ceil((rect.maxX - rect.minX) / cell - 1e-9));
  const ny = Math.max(1, Math.ceil((rect.maxY - rect.minY) / cell - 1e-9));
  return { x0: rect.minX + cell / 2, y0: rect.minY + cell / 2, cell, nx, ny, h: new Float32Array(nx * ny).fill(top), top, bottom };
}

/** Lower the grid where a flat end mill of radius r moves in a straight line from a to b. */
export function cutLine(g: SimGrid, a: readonly [number, number, number], b: readonly [number, number, number], r: number) {
  const minX = Math.min(a[0], b[0]) - r;
  const maxX = Math.max(a[0], b[0]) + r;
  const minY = Math.min(a[1], b[1]) - r;
  const maxY = Math.max(a[1], b[1]) + r;
  if (Math.min(a[2], b[2]) >= g.top) return;
  const i0 = Math.max(0, Math.ceil((minX - g.x0) / g.cell));
  const i1 = Math.min(g.nx - 1, Math.floor((maxX - g.x0) / g.cell));
  const j0 = Math.max(0, Math.ceil((minY - g.y0) / g.cell));
  const j1 = Math.min(g.ny - 1, Math.floor((maxY - g.y0) / g.cell));
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const dz = b[2] - a[2];
  const L2 = dx * dx + dy * dy;
  const r2 = r * r;
  for (let j = j0; j <= j1; j++) {
    const py = g.y0 + j * g.cell - a[1];
    for (let i = i0; i <= i1; i++) {
      const px = g.x0 + i * g.cell - a[0];
      let z: number;
      if (L2 < 1e-12) {
        if (px * px + py * py > r2) continue;
        z = Math.min(a[2], b[2]);
      } else {
        // Where along the move the tool covers this cell: |p - t·d|² ≤ r².
        const tc = (px * dx + py * dy) / L2;
        const d2 = px * px + py * py - tc * tc * L2;
        if (d2 > r2) continue;
        const half = Math.sqrt((r2 - d2) / L2);
        const t0 = Math.max(0, tc - half);
        const t1 = Math.min(1, tc + half);
        if (t0 > t1) continue;
        z = a[2] + dz * (dz > 0 ? t0 : t1);
      }
      const k = j * g.nx + i;
      if (z < g.h[k]!) g.h[k] = z;
    }
  }
}

export interface SimProgram {
  readonly gcode: string;
  /** Radius of the flat end mill this program runs with, mm. */
  readonly toolRadius: number;
  /** The toolpaths in it, in order, each with the line it starts on. Only playback needs them. */
  readonly operations?: readonly { readonly name: string; readonly toolName: string; readonly line: number }[];
}

export type P3 = readonly [number, number, number];

/** One straight piece of a program's motion, in model coordinates. */
export interface SimSegment {
  /** Index of the program it belongs to. */
  readonly program: number;
  readonly a: P3;
  readonly b: P3;
  readonly rapid: boolean;
  /** mm/min; undefined for rapids. */
  readonly feed: number | undefined;
  /** One-based line of the program. */
  readonly line: number;
}

/** Lower the grid where the program's bit moves from a to b. The one place that knows bit shapes. */
export function cutSegment(g: SimGrid, prog: SimProgram, a: P3, b: P3) {
  cutLine(g, a, b, prog.toolRadius);
}

/**
 * Read programs and hand over their motion piece by piece, arcs as short lines.
 * `zero` is where the machine's zero sits in model coordinates. Returns the
 * number of moves read, or an error if a program can't be read exactly.
 */
export function traceMotion(programs: readonly SimProgram[], zero: { x: number; y: number; z: number }, visit: (s: SimSegment) => void): { moves: number } | string {
  let count = 0;
  for (const [program, prog] of programs.entries()) {
    const inch = /\bG20\b/.test(prog.gcode);
    const k = inch ? MM_PER_INCH : 1;
    const parsed = parseGcodeMotion(prog.gcode);
    if (parsed.status !== 'verified') return `G-code could not be read: ${parsed.warnings[0] ?? parsed.status}`;
    parsed.moves.forEach((m, idx) => {
      // The parser starts from 0,0,0, which is not where the machine is; the
      // first move of every program is the climb to safe height, so it is skipped.
      if (idx === 0 && m.kind === 'rapid') return;
      const rapid = m.kind === 'rapid';
      const rest = { program, rapid, feed: rapid || m.feed === undefined ? undefined : m.feed * k, line: m.line ?? 0 };
      const p = (q: { x: number; y: number; z: number }) => [q.x * k + zero.x, q.y * k + zero.y, q.z * k + zero.z] as const;
      if (m.kind === 'arc') {
        const c = [m.center.x * k + zero.x, m.center.y * k + zero.y] as const;
        const a = p(m.from);
        const b = p(m.to);
        let a0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
        let a1 = Math.atan2(b[1] - c[1], b[0] - c[0]);
        if (m.clockwise) while (a1 >= a0) a1 -= 2 * Math.PI;
        else while (a1 <= a0) a1 += 2 * Math.PI;
        if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-9) a1 = a0 + (m.clockwise ? -2 : 2) * Math.PI;
        const R = m.radius * k;
        const n = Math.max(2, Math.ceil((Math.abs(a1 - a0) * R) / 0.1));
        let prev: readonly [number, number, number] = a;
        for (let i = 1; i <= n; i++) {
          const t = i / n;
          const ang = a0 + (a1 - a0) * t;
          const q = [c[0] + R * Math.cos(ang), c[1] + R * Math.sin(ang), a[2] + (b[2] - a[2]) * t] as const;
          visit({ ...rest, a: prev, b: q });
          prev = q;
        }
      } else visit({ ...rest, a: p(m.from), b: p(m.to) });
      count++;
    });
  }
  return { moves: count };
}

/** Run programs over the grid, start to finish. Returns what traceMotion does. */
export function simulate(g: SimGrid, programs: readonly SimProgram[], zero: { x: number; y: number; z: number }): { moves: number } | string {
  return traceMotion(programs, zero, (s) => cutSegment(g, programs[s.program]!, s.a, s.b));
}

/** Height of the grid at a model point, or null outside it. */
export function heightAt(g: SimGrid, x: number, y: number): number | null {
  const i = Math.round((x - g.x0) / g.cell);
  const j = Math.round((y - g.y0) / g.cell);
  if (i < 0 || j < 0 || i >= g.nx || j >= g.ny) return null;
  return g.h[j * g.nx + i]!;
}
