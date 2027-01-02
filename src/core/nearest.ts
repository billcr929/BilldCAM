// The nearest arrangement that meets the rules: everything stays as close as
// it can to where it is, except points with a wish, which count for far more.
// This is what makes a drag feel right, where planegcs alone would accept any
// arrangement that fits. planegcs then makes the result exact, and takes over
// when this doesn't get there.

import type { Placement, Rule } from './constraints';
import type { Vec } from './geometry';
import { slopes, type Unknown } from './slopes';
import type { Problem } from './solver';

/** How easily a point with a wish gives way, next to 1 for any other. */
const WISH = 1e-6;
const CLOSE = 1e-6; // mm; planegcs does the last digits

/** Most a line turns in one go, radians. Turning in small steps keeps its length; one big step would squash it. */
const TURN = 0.05;

export function nearest(p: Problem): Placement | null {
  const off = p.rules.map((r) => r.errors(p.start));
  const turn = Math.max(0, ...p.rules.flatMap((r, i) => (r.turns ? off[i]!.map(Math.abs) : [])));
  if (turn <= 2 * TURN) {
    const direct = settleAt(p, p.start, p.rules, 1);
    if (direct) return direct;
  }
  return inSteps(p, off, Math.max(16, Math.ceil(turn / TURN)));
}

/** Get there gradually: bring every rule and wish a little closer at a time. */
function inSteps(p: Problem, off: readonly (readonly number[])[], steps: number): Placement | null {
  let at = p.start;
  for (let i = 1; i <= steps; i++) {
    const left = 1 - i / steps;
    const rules = p.rules.map((r, k): Rule => ({ ...r, errors: (x) => r.errors(x).map((e, m) => e - off[k]![m]! * left) }));
    const next = settleAt({ ...p, start: at }, at, rules, 1 / (steps - i + 1));
    if (!next) return i > 1 ? at : null;
    at = next;
  }
  return at;
}

/** Newton's method on "least movement from `p.start` that meets the rules", with the wishes `part` of the way there. */
function settleAt(p: Problem, from: Placement, rules: readonly Rule[], part: number): Placement | null {
  const goal = (u: Unknown): number => {
    if (u.axis === null) return p.start.radii[u.id]!;
    const was = p.start.points[u.id]![u.axis];
    const wish = p.wish.get(u.id)?.[u.axis];
    return wish === undefined ? was : was + (wish - was) * part;
  };
  const ease = (u: Unknown): number => (p.wish.has(u.id) ? WISH : 1);

  let at = from;
  for (let round = 0; round < 40; round++) {
    const { unknowns, rows, errors } = slopes(p.curves, at, rules, p.fixed);
    if (unknowns.length === 0) return null;
    const away = unknowns.map((u) => goal(u) - value(at, u));
    const w = unknowns.map(ease);
    // Least movement from the goal that meets every equation: solve for how hard each one pulls.
    const n = rows.length;
    const used = rows.map((r) => [...r.keys()].filter((j) => r[j] !== 0));
    const A = rows.map((r) => Float64Array.from(rows, (q, k) => used[k]!.reduce((s, j) => s + r[j]! * q[j]! * w[j]!, 0)));
    for (let i = 0; i < n; i++) A[i]![i]! += 1e-12;
    const pull = solveSymmetric(A, rows.map((r, i) => -errors[i]! - dotOf(r, away)));
    if (!pull) return null;
    const step = away.slice();
    rows.forEach((r, i) => {
      for (let j = 0; j < step.length; j++) step[j]! += w[j]! * r[j]! * pull[i]!;
    });
    const size = Math.max(...step.map(Math.abs));
    if (!Number.isFinite(size)) return null;
    at = shifted(at, unknowns, step);
    if (size < CLOSE) return errors.every((e) => Math.abs(e) < 1e-4) ? at : null;
  }
  return null;
}

const value = (at: Placement, u: Unknown): number => (u.axis === null ? at.radii[u.id]! : at.points[u.id]![u.axis]);

function shifted(at: Placement, unknowns: readonly Unknown[], step: readonly number[]): Placement {
  const points: Record<string, Vec> = { ...at.points };
  const radii: Record<string, number> = { ...at.radii };
  unknowns.forEach((u, j) => {
    if (u.axis === null) radii[u.id]! += step[j]!;
    else {
      const [x, y] = points[u.id]!;
      points[u.id] = u.axis === 0 ? [x + step[j]!, y] : [x, y + step[j]!];
    }
  });
  return { points, radii };
}

function dotOf(a: Float64Array, b: readonly number[]): number {
  let s = 0;
  for (let j = 0; j < a.length; j++) s += a[j]! * b[j]!;
  return s;
}

/** Solve A x = b for symmetric A (Cholesky). Equations that repeat others get no pull of their own. */
function solveSymmetric(A: Float64Array[], b: number[]): number[] | null {
  const n = b.length;
  const y = b.slice();
  const skip = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const scale = A[i]![i]!;
    for (let j = 0; j <= i; j++) {
      if (skip[j]) continue;
      let s = A[i]![j]!;
      for (let k = 0; k < j; k++) if (!skip[k]) s -= A[i]![k]! * A[j]![k]!;
      if (i !== j) A[i]![j] = s / A[j]![j]!;
      else if (s <= scale * 1e-10) skip[i] = 1;
      else A[i]![i] = Math.sqrt(s);
    }
  }
  for (let i = 0; i < n; i++) {
    if (skip[i]) {
      y[i] = 0;
      continue;
    }
    for (let k = 0; k < i; k++) if (!skip[k]) y[i]! -= A[i]![k]! * y[k]!;
    y[i]! /= A[i]![i]!;
  }
  for (let i = n - 1; i >= 0; i--) {
    if (skip[i]) continue;
    for (let k = i + 1; k < n; k++) if (!skip[k]) y[i]! -= A[k]![i]! * y[k]!;
    y[i]! /= A[i]![i]!;
  }
  return y.every(Number.isFinite) ? y : null;
}
