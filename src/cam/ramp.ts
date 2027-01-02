// Getting down into the material. Instead of plunging straight down, the bit
// slopes down while it moves along the path it is about to cut, so its edges do
// the work rather than its tip. When the path is too small for that it comes
// down a helix inside the area, and only where neither fits does it plunge.
//
// No cutting numbers are built in: with no angle typed in, the slope is as
// gentle as one lap of the path allows. The writer also slows a ramp so the bit
// never goes down faster than the plunge rate (see rampFeed in moves.ts).

import type { MoveList, Pt } from './moves';

export interface Ramp {
  /** Steepest slope, degrees. Unset: spread over a whole lap. */
  readonly angle?: number;
}

/** Ramps going round a small loop more often than this are plunged instead. */
const MAX_LAPS = 40;
/** Largest gap between a helix and its straight pieces, mm. */
const HELIX_TOL = 0.003;

/** The first corner after the start that is at or past `s`, or the last one. `cum` only goes up. */
export function firstPast(cum: readonly number[], s: number): number {
  let lo = 1;
  let hi = cum.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid]! < s) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** A closed loop with distances along it, so moves can start and stop anywhere on it. */
export class LoopPath {
  /** Distance from the start to each point; the last entry is the whole lap. */
  readonly cum: readonly number[];
  readonly length: number;

  constructor(readonly pts: readonly Pt[]) {
    const cum = [0];
    for (let i = 1; i <= pts.length; i++) {
      const a = pts[i - 1]!;
      const b = pts[i % pts.length]!;
      cum.push(cum[i - 1]! + Math.hypot(b[0] - a[0], b[1] - a[1]));
    }
    this.cum = cum;
    this.length = cum[cum.length - 1]!;
  }

  /** The point `s` along the loop; any s, laps wrap. */
  at(s: number): Pt {
    const L = this.length;
    let d = s % L;
    if (d < 0) d += L;
    const i = firstPast(this.cum, d);
    const a = this.pts[i - 1]!;
    const b = this.pts[i % this.pts.length]!;
    const t = (d - this.cum[i - 1]!) / Math.max(1e-12, this.cum[i]! - this.cum[i - 1]!);
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  }

  /** Distances of the loop's own points strictly between two distances (from < to). */
  stops(from: number, to: number): number[] {
    const out: number[] = [];
    const L = this.length;
    for (let lap = Math.floor(from / L); lap * L < to; lap++)
      for (let i = 0; i < this.pts.length; i++) {
        const s = lap * L + this.cum[i]!;
        if (s > from + 1e-6 && s < to - 1e-6) out.push(s);
      }
    return out;
  }
}

/**
 * How far along a loop of length L to spread a drop of `dz`, or null when the
 * loop is too small. With no angle: whole laps, at least the bit's circumference.
 */
export function rampLength(dz: number, L: number, r: number, ramp: Ramp): number | null {
  if (dz <= 1e-9) return 0;
  const len = ramp.angle !== undefined ? dz / Math.tan((ramp.angle * Math.PI) / 180) : L * Math.max(1, Math.ceil((2 * Math.PI * r) / L - 1e-9));
  return len <= L * MAX_LAPS ? len : null;
}

/** Slope from z0 down to z1 along the loop, ending `end` along it. The bit must be at its start already. */
export function rampAlong(path: LoopPath, end: number, len: number, z0: number, z1: number, out: MoveList) {
  for (const s of [...path.stops(end - len, end), end]) {
    const [x, y] = path.at(s);
    out.ramp(x, y, z1 + ((z0 - z1) * (end - s)) / len);
  }
}

/** A circle for a helix, turning the same way as `pts`, starting nearest `from`. */
export function helixLoop(cx: number, cy: number, radius: number, ccw: boolean, from: Pt): LoopPath {
  const n = Math.max(12, Math.ceil(Math.PI / Math.acos(1 - HELIX_TOL / radius)));
  const a0 = Math.atan2(from[1] - cy, from[0] - cx);
  const pts = Array.from({ length: n }, (_, i): Pt => {
    const a = a0 + ((ccw ? 1 : -1) * 2 * Math.PI * i) / n;
    return [cx + radius * Math.cos(a), cy + radius * Math.sin(a)];
  });
  return new LoopPath(pts);
}
